import { generateKeyPairSync, sign } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    EVENT_CHECKPOINT_FORMAT,
    EVENT_CHECKPOINT_TYPE,
    eventCheckpointFileName,
    eventCheckpointThumbprint,
} from "@eudiplo/config-format/event-checkpoint.js";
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
import { runCli } from "../src/runtime.js";
import type { CliConfig, CommandContext } from "../src/types.js";

const config: CliConfig = {
    defaultInstance: "test",
    instances: { test: { target: "external", url: "https://example.test" } },
};

async function exportText(count: number, pid = "pid"): Promise<string> {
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
            details: { credentialConfigurationIds: [pid] },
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

    describe("verify --checkpoints", () => {
        const { publicKey, privateKey } = generateKeyPairSync("ed25519");
        const x = publicKey.export({ format: "jwk" }).x!;
        const encode = (value: unknown) =>
            Buffer.from(JSON.stringify(value)).toString("base64url");
        let thumbprint: string;

        /** Writes the checkpoint of an export's event to `folder`. */
        async function writeCheckpoint(
            folder: string,
            text: string,
            sequence: number,
            name?: string,
        ): Promise<string> {
            const checkpoint = {
                format: EVENT_CHECKPOINT_FORMAT,
                tenantId: "t1",
                sequence,
                headHash: JSON.parse(text.split("\n")[sequence]).hash as string,
                iat: Date.parse("2026-12-01T10:30:00.000Z") / 1000,
            };
            const input = `${encode({
                alg: "Ed25519",
                typ: EVENT_CHECKPOINT_TYPE,
                kid: thumbprint,
                jwk: { kty: "OKP", crv: "Ed25519", x },
            })}.${encode(checkpoint)}`;
            const signature = sign(null, Buffer.from(input), privateKey);
            const file = name ?? eventCheckpointFileName(checkpoint);
            await mkdir(join(cwd, folder), { recursive: true });
            await writeFile(
                join(cwd, folder, file),
                `${input}.${signature.toString("base64url")}`,
            );
            return `${folder}/${file}`;
        }

        const verify = (...args: string[]) =>
            runCli(["events", "verify", "events.jsonl", ...args], context);

        beforeEach(async () => {
            thumbprint = await eventCheckpointThumbprint({ x });
            await writeFile(join(cwd, "events.jsonl"), body);
        });

        it("accepts an export that holds the attested events", async () => {
            await writeCheckpoint("cp/t1", body, 2);
            const file = await writeCheckpoint("cp/t1", body, 3);
            await writeFile(join(cwd, "cp/README.txt"), "not a checkpoint");

            expect(
                await verify(
                    "--checkpoints",
                    "cp",
                    "--checkpoint-key",
                    "old-key",
                    "--checkpoint-key",
                    thumbprint,
                ),
            ).toBe(0);
            expect(stdout).toContain("Valid: 3 events of tenant t1");
            expect(stdout).toContain(
                "Checkpoints: 2 match, the last one at sequence 3, signed 2026-12-01T10:30:00.000Z",
            );
            expect(
                await verify(
                    "--checkpoints",
                    file,
                    "--checkpoint-key",
                    thumbprint,
                ),
            ).toBe(0);
        });

        it("finds a rewritten and rehashed register that passes without checkpoints", async () => {
            await writeCheckpoint("cp", body, 2);
            const rewritten = await exportText(3, "other");
            await writeFile(join(cwd, "events.jsonl"), rewritten);

            expect(await verify()).toBe(0);
            stdout = "";
            const flags = ["--checkpoints", "cp", "--checkpoint-key"];
            expect(await verify(...flags, thumbprint)).toBe(1);
            expect(stderr).toContain("Invalid: hash_mismatch at sequence 2");
            expect(stdout).toBe("");
        });

        it("finds deleted newest events", async () => {
            await writeCheckpoint("cp", body, 3);
            await writeFile(join(cwd, "events.jsonl"), await exportText(2));
            expect(
                await verify(
                    "--checkpoints",
                    "cp",
                    "--checkpoint-key",
                    thumbprint,
                ),
            ).toBe(1);
            expect(stderr).toContain("Invalid: missing_event at sequence 3");
        });

        /** The export of events 2 and 3 only, as for a time range. */
        async function writeRange(): Promise<void> {
            const [manifest, , second, third] = body.split("\n");
            await writeFile(
                join(cwd, "events.jsonl"),
                [
                    JSON.stringify({
                        ...JSON.parse(manifest),
                        from: "2026-12-01T09:59:59.000Z",
                        count: 2,
                        firstSequence: 2,
                        firstPrevHash: JSON.parse(second).prevHash,
                    }),
                    second,
                    third,
                ].join("\n"),
            );
        }

        it("still checks --prev-hash", async () => {
            await writeCheckpoint("cp", body, 3);
            await writeRange();
            const flags = [
                "--checkpoints",
                "cp",
                "--checkpoint-key",
                thumbprint,
                "--prev-hash",
            ];
            const first = JSON.parse(body.split("\n")[1]).hash;
            expect(await verify(...flags, first)).toBe(0);
            expect(await verify(...flags, "f".repeat(64))).toBe(1);
            expect(stderr).toContain("prev_hash_mismatch at sequence 2");
        });

        it("does not count a checkpoint of the event before the export", async () => {
            await writeCheckpoint("cp", body, 1);
            await writeRange();
            const flags = ["--checkpoints", "cp", "--checkpoint-key"];
            expect(await verify(...flags, thumbprint)).toBe(1);
            expect(stderr).toContain("Invalid: not_covered");

            await writeCheckpoint("cp", body, 2);
            expect(await verify(...flags, thumbprint)).toBe(0);
            expect(stdout).toContain("Checkpoints: 1 match");
            expect(stdout).toContain("1 checkpoints before its first event");
        });

        it("names the chain error of a changed event", async () => {
            await writeCheckpoint("cp", body, 3);
            await writeFile(
                join(cwd, "events.jsonl"),
                body.replace('"pid"', '"other"'),
            );
            expect(
                await verify(
                    "--checkpoints",
                    "cp",
                    "--checkpoint-key",
                    thumbprint,
                ),
            ).toBe(1);
            expect(stderr).toContain("Invalid: hash_mismatch at sequence 1");
            expect(stdout).toBe("");
        });

        it("counts the checkpoints outside the export", async () => {
            const longer = await exportText(5);
            await writeCheckpoint("cp", longer, 3);
            // Signed at 10:30, after this export was generated.
            await writeCheckpoint("cp", longer, 4);
            await writeCheckpoint("cp", longer, 5);
            await writeFile(
                join(cwd, "events.jsonl"),
                body.replace("T11:00:00", "T10:30:00"),
            );
            expect(
                await verify(
                    "--checkpoints",
                    "cp",
                    "--checkpoint-key",
                    thumbprint,
                ),
            ).toBe(0);
            expect(stdout).toContain(
                "Not covered by this export: 0 checkpoints before its first event, 2 after its last",
            );
        });

        it("prints at most 20 problems", async () => {
            for (let i = 0; i < 23; i++)
                await writeCheckpoint("cp", body, 3, `copy-${i}.jwt`);
            expect(
                await verify("--checkpoints", "cp", "--checkpoint-key", "x"),
            ).toBe(1);
            expect(stderr.match(/untrusted key/g)).toHaveLength(20);
            // The other three, and that nothing covers the export.
            expect(stderr).toContain("Invalid: 4 more problems");
        });

        it("refuses a checkpoint of another key, naming the file", async () => {
            const file = await writeCheckpoint("cp", body, 3);
            expect(
                await verify("--checkpoints", "cp", "--checkpoint-key", "x"),
            ).toBe(1);
            expect(stderr).toContain(file);
            expect(stderr).toContain(`untrusted key ${thumbprint}`);
        });

        it("refuses a checkpoint stored under the name of another one", async () => {
            const rewritten = await exportText(3, "other");
            await writeFile(join(cwd, "events.jsonl"), rewritten);
            await writeCheckpoint("cp", rewritten, 3);
            const hidden = eventCheckpointFileName({
                sequence: 2,
                headHash: JSON.parse(body.split("\n")[2]).hash,
            });
            await writeCheckpoint("cp", rewritten, 2, hidden);
            expect(
                await verify(
                    "--checkpoints",
                    "cp",
                    "--checkpoint-key",
                    thumbprint,
                ),
            ).toBe(1);
            expect(stderr).toContain(`${hidden}: it is the checkpoint 0`);
        });

        it("refuses a folder without checkpoints", async () => {
            await mkdir(join(cwd, "cp"));
            expect(
                await verify(
                    "--checkpoints",
                    "cp",
                    "--checkpoint-key",
                    thumbprint,
                ),
            ).toBe(1);
            expect(stderr).toContain("not_covered: No checkpoint attests");
        });

        it("needs the trusted key, and the checkpoints for a key", async () => {
            for (const flags of [
                ["--checkpoints", "cp"],
                ["--checkpoint-key", thumbprint],
            ])
                expect(await verify(...flags)).toBe(1);
            expect(stderr).toContain(
                "--checkpoints and --checkpoint-key go together",
            );
        });
    });
});
