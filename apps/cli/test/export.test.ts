import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EVENT_REGISTER_FORMAT } from "@eudiplo/config-format/event-register.js";
import {
    type TenantExportPartSource,
    verifyTenantExportFile,
    writeTenantExport,
} from "@eudiplo/config-format/tenant-export.js";
import { ZipStreamWriter } from "@eudiplo/config-format/zip64.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    runExportAll,
    runExportVerify,
} from "../src/commands/export/action.js";
import { printable } from "../src/commands/shared.js";
import type { CliConfig, CommandContext } from "../src/types.js";

const config: CliConfig = {
    defaultInstance: "test",
    instances: { test: { target: "external", url: "https://example.test" } },
};

async function* from(lines: string[]): AsyncGenerator<string> {
    yield* lines;
}

/** An audit export with two audit entries and an empty event register. */
async function archive(): Promise<Buffer> {
    const eventsManifest = {
        format: EVENT_REGISTER_FORMAT,
        tenantId: "t1",
        from: null,
        to: null,
        generatedAt: "2026-12-01T11:00:00.000Z",
        hashAlgorithm: "sha-256",
        canonicalization: "RFC8785",
        count: 0,
        firstSequence: null,
        lastSequence: null,
        firstPrevHash: null,
        headHash: null,
    };
    const parts: TenantExportPartSource[] = [
        { name: "legal-holds", file: "legal-holds.jsonl", content: from([]) },
        {
            name: "events",
            file: "events.jsonl",
            content: from([`${JSON.stringify(eventsManifest)}\n`]),
            count: () => 0,
        },
        {
            name: "audit-log",
            file: "audit-log.jsonl",
            content: from(['{"id":"a1"}\n', '{"id":"a2"}\n']),
        },
    ];
    const chunks: Uint8Array[] = [];
    for await (const chunk of writeTenantExport(parts, () => ({
        tenantId: "t1",
        variant: "audit",
        instanceVersion: "11.0.0",
        generatedAt: "2026-12-01T11:00:00.000Z",
        eventRegister: { lastSequence: null, headHash: null },
    })))
        chunks.push(chunk);
    return Buffer.concat(chunks);
}

describe("eudiplo export", () => {
    let cwd: string;
    let stdout: string;
    let stderr: string;
    let context: CommandContext;
    let body: Buffer;

    beforeEach(async () => {
        cwd = await mkdtemp(join(tmpdir(), "export-"));
        stdout = "";
        stderr = "";
        body = await archive();
        context = {
            cwd,
            installationMethod: "npm",
            env: { EUDIPLO_TOKEN: "test-token" },
            stdout: { write: (text: string) => ((stdout += text), true) },
            stderr: { write: (text: string) => ((stderr += text), true) },
            fetch: vi.fn(async () => new Response(body, { status: 200 })),
        };
    });
    afterEach(async () => {
        await rm(cwd, { recursive: true, force: true });
    });

    it("downloads the export to a file and verifies it", async () => {
        const code = await runExportAll(
            config,
            {
                positionals: [],
                flags: { all: true, variant: "audit", output: "out.zip" },
            },
            context,
        );

        expect(code).toBe(0);
        const [url, init] = vi.mocked(context.fetch).mock.calls[0];
        expect(String(url)).toBe(
            "https://example.test/api/export?variant=audit",
        );
        expect((init?.headers as Record<string, string>).authorization).toBe(
            "Bearer test-token",
        );
        expect(await readFile(join(cwd, "out.zip"))).toEqual(body);
        expect(stdout).toContain("Valid: audit export of tenant t1");
        expect(stdout).toMatch(/audit-log\.jsonl\s+2 records/);
        expect(stdout).toMatch(/Manifest sha256: [0-9a-f]{64}/);
    });

    it("returns 1 when the downloaded archive does not verify", async () => {
        // Cut off before the end of central directory.
        const broken = body.subarray(0, body.length - 30);
        context.fetch = vi.fn(
            async () => new Response(broken, { status: 200 }),
        );

        const code = await runExportAll(
            config,
            { positionals: [], flags: { all: true, output: "out.zip" } },
            context,
        );

        expect(code).toBe(1);
        expect(stderr).toContain("Invalid:");
    });

    it("needs --all and a known variant", async () => {
        await expect(
            runExportAll(config, { positionals: [], flags: {} }, context),
        ).rejects.toThrow("--all");
        await expect(
            runExportAll(
                config,
                { positionals: [], flags: { all: true, variant: "secrets" } },
                context,
            ),
        ).rejects.toThrow("--variant must be one of full, audit");
        expect(context.fetch).not.toHaveBeenCalled();
    });

    it("needs a token and writes no file on an API error", async () => {
        context.env = {};
        await expect(
            runExportAll(
                config,
                { positionals: [], flags: { all: true } },
                context,
            ),
        ).rejects.toThrow("access token is required");
        expect(context.fetch).not.toHaveBeenCalled();

        context.env = { EUDIPLO_TOKEN: "test-token" };
        context.fetch = vi.fn(
            async () => new Response("forbidden", { status: 403 }),
        );
        await expect(
            runExportAll(
                config,
                { positionals: [], flags: { all: true, output: "out.zip" } },
                context,
            ),
        ).rejects.toThrow("EUDIPLO API returned 403");
        await expect(stat(join(cwd, "out.zip"))).rejects.toThrow();
    });

    it("removes the partial file when the download breaks off", async () => {
        context.fetch = vi.fn(
            async () =>
                new Response(
                    new ReadableStream<Uint8Array>({
                        start(controller) {
                            controller.enqueue(body.subarray(0, 100));
                        },
                        pull(controller) {
                            controller.error(new Error("connection reset"));
                        },
                    }),
                    { status: 200 },
                ),
        );

        await expect(
            runExportAll(
                config,
                { positionals: [], flags: { all: true, output: "out.zip" } },
                context,
            ),
        ).rejects.toThrow("connection reset");
        await expect(stat(join(cwd, "out.zip"))).rejects.toThrow();
        await expect(stat(join(cwd, "out.zip.partial"))).rejects.toThrow();
    });

    it("verifies an export offline and checks a kept manifest digest", async () => {
        await writeFile(join(cwd, "export.zip"), body);
        expect(
            await runExportVerify(
                { positionals: ["export.zip"], flags: {} },
                context,
            ),
        ).toBe(0);
        const digest = /Manifest sha256: ([0-9a-f]{64})/.exec(stdout)![1];
        expect(
            await runExportVerify(
                {
                    positionals: ["export.zip"],
                    flags: { "manifest-sha256": digest },
                },
                context,
            ),
        ).toBe(0);
        expect(
            await runExportVerify(
                {
                    positionals: ["export.zip"],
                    flags: { "manifest-sha256": "0".repeat(64) },
                },
                context,
            ),
        ).toBe(1);
        expect(context.fetch).not.toHaveBeenCalled();
    });

    it("rejects an archive whose part was changed", async () => {
        // The original manifest, one audit entry less.
        await writeFile(join(cwd, "export.zip"), body);
        const original = await verifyTenantExportFile(join(cwd, "export.zip"));
        const zip = new ZipStreamWriter();
        const chunks: Uint8Array[] = [];
        const files: [string, string][] = [
            ["legal-holds.jsonl", ""],
            [
                "events.jsonl",
                `${JSON.stringify({
                    format: EVENT_REGISTER_FORMAT,
                    tenantId: "t1",
                    from: null,
                    to: null,
                    generatedAt: "2026-12-01T11:00:00.000Z",
                    hashAlgorithm: "sha-256",
                    canonicalization: "RFC8785",
                    count: 0,
                    firstSequence: null,
                    lastSequence: null,
                    firstPrevHash: null,
                    headHash: null,
                })}\n`,
            ],
            ["audit-log.jsonl", '{"id":"a1"}\n'],
            ["manifest.json", JSON.stringify(original.manifest)],
        ];
        for (const [name, content] of files) {
            const { header, writer } = zip.entry(name);
            chunks.push(
                header,
                ...writer.write(Buffer.from(content)),
                ...writer.end(),
            );
        }
        chunks.push(zip.finish());
        await writeFile(join(cwd, "tampered.zip"), Buffer.concat(chunks));

        const code = await runExportVerify(
            { positionals: ["tampered.zip"], flags: {} },
            context,
        );

        expect(code).toBe(1);
        expect(stderr).toContain(
            "Invalid: audit-log.jsonl: bytes, sha256, count",
        );
    });

    it("prints archive values without terminal control characters", () => {
        expect(printable("t1\u001b]0;pwned\u0007\u001b[2K")).toBe(
            "t1?]0;pwned??[2K",
        );
        expect(printable(3)).toBe("3");
    });
});
