import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    computeEventHash,
    EVENT_REGISTER_FORMAT,
    GENESIS_HASH,
    type RegisterEvent,
} from "@eudiplo/config-format/event-register.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    runEventsExport,
    runEventsVerify,
} from "../src/commands/events/action.js";
import type { CliConfig, CommandContext } from "../src/types.js";

const config: CliConfig = {
    defaultInstance: "test",
    instances: { test: { target: "external", url: "https://example.test" } },
};

async function exportText(count: number): Promise<string> {
    const events: RegisterEvent[] = [];
    let prevHash = GENESIS_HASH;
    for (let sequence = 1; sequence <= count; sequence++) {
        const event = {
            eventId: `00000000-0000-4000-8000-00000000000${sequence}`,
            tenantId: "t1",
            sequence,
            timestamp: "2026-12-01T10:00:00.000Z",
            sessionId: "s1",
            reference: null,
            type: "offer.created",
            outcome: "success" as const,
            reason: null,
            details: { credentialConfigurationIds: ["pid"] },
            prevHash,
        };
        const hash = await computeEventHash(event);
        events.push({ ...event, hash });
        prevHash = hash;
    }
    const manifest = {
        format: EVENT_REGISTER_FORMAT,
        tenantId: "t1",
        from: null,
        to: null,
        generatedAt: "2026-12-01T11:00:00.000Z",
        hashAlgorithm: "sha-256",
        canonicalization: "RFC8785",
        count,
        firstSequence: 1,
        lastSequence: count,
        firstPrevHash: GENESIS_HASH,
        headHash: prevHash,
    };
    return `${[manifest, ...events].map((line) => JSON.stringify(line)).join("\n")}\n`;
}

describe("eudiplo events", () => {
    let cwd: string;
    let stdout: string;
    let stderr: string;
    let context: CommandContext;
    let body: string;

    beforeEach(async () => {
        cwd = await mkdtemp(join(tmpdir(), "events-"));
        stdout = "";
        stderr = "";
        body = await exportText(3);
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

    it("exports a time range to a file and verifies the download", async () => {
        const code = await runEventsExport(
            config,
            {
                positionals: [],
                flags: {
                    from: "2026-12-01T00:00:00Z",
                    output: "events.jsonl",
                },
            },
            context,
        );
        expect(code).toBe(0);
        const [url, init] = vi.mocked(context.fetch).mock.calls[0];
        expect(String(url)).toBe(
            "https://example.test/api/events/export?from=2026-12-01T00%3A00%3A00Z",
        );
        expect((init?.headers as Record<string, string>).authorization).toBe(
            "Bearer test-token",
        );
        expect(await readFile(join(cwd, "events.jsonl"), "utf8")).toBe(body);
        expect(stdout).toContain("Valid: 3 events of tenant t1");
    });

    it("verifies an intact export file offline", async () => {
        await writeFile(join(cwd, "events.jsonl"), body);
        const code = await runEventsVerify(
            { positionals: ["events.jsonl"], flags: {} },
            context,
        );
        expect(code).toBe(0);
        expect(context.fetch).not.toHaveBeenCalled();
    });

    it("rejects a file with a changed event", async () => {
        await writeFile(
            join(cwd, "events.jsonl"),
            body.replace('"pid"', '"other"'),
        );
        const code = await runEventsVerify(
            { positionals: ["events.jsonl"], flags: {} },
            context,
        );
        expect(code).toBe(1);
        expect(stderr).toContain("hash_mismatch at sequence 1");
    });

    it("fails without a token and on an API error, writing no file", async () => {
        context.env = {};
        await expect(
            runEventsExport(config, { positionals: [], flags: {} }, context),
        ).rejects.toThrow("access token is required");
        context.env = { EUDIPLO_TOKEN: "test-token" };
        context.fetch = vi.fn(
            async () => new Response("forbidden", { status: 403 }),
        );
        await expect(
            runEventsExport(
                config,
                { positionals: [], flags: { output: "events.jsonl" } },
                context,
            ),
        ).rejects.toThrow("EUDIPLO API returned 403");
        await expect(
            readFile(join(cwd, "events.jsonl"), "utf8"),
        ).rejects.toThrow();
    });

    it("checks a range export against the previous head with --prev-hash", async () => {
        // Drop sequence 1: the remaining range links to event 1's hash.
        const [manifestLine, first, ...rest] = body.trim().split("\n");
        const manifest = JSON.parse(manifestLine);
        const events = rest.map((line) => JSON.parse(line));
        const range = [
            JSON.stringify({
                ...manifest,
                count: events.length,
                firstSequence: 2,
                firstPrevHash: events[0].prevHash,
            }),
            ...rest,
        ].join("\n");
        await writeFile(join(cwd, "range.jsonl"), range);
        const previousHead = JSON.parse(first).hash;
        expect(
            await runEventsVerify(
                {
                    positionals: ["range.jsonl"],
                    flags: { "prev-hash": previousHead },
                },
                context,
            ),
        ).toBe(0);
        expect(
            await runEventsVerify(
                {
                    positionals: ["range.jsonl"],
                    flags: { "prev-hash": "f".repeat(64) },
                },
                context,
            ),
        ).toBe(1);
        expect(stderr).toContain("prev_hash_mismatch at sequence 2");
    });
});
