import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    computeEventHash,
    EVENT_REGISTER_FORMAT,
    GENESIS_HASH,
    type RegisterEvent,
} from "@eudiplo/config-format/event-register.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runStatusListsReconcile } from "../src/commands/status-lists/action.js";
import type { CliConfig, CommandContext } from "../src/types.js";

const config: CliConfig = {
    defaultInstance: "test",
    instances: { test: { target: "external", url: "https://example.test" } },
};

/** An export with three status changes, two of them of the same entry. */
async function exportText(): Promise<{ text: string; head: string }> {
    const changes = [
        { index: 4, status: 2 },
        { index: 4, status: 1, reason: "fraud" },
        { index: 7, status: 1 },
    ];
    const events: RegisterEvent[] = [];
    let prevHash = GENESIS_HASH;
    for (const [i, change] of changes.entries()) {
        const sequence = i + 1;
        const event = {
            eventId: `00000000-0000-4000-8000-00000000000${sequence}`,
            tenantId: "t1",
            sequence,
            timestamp: `2026-12-01T10:00:0${sequence}.000Z`,
            sessionId: "s1",
            reference: null,
            type: "credential.status_changed",
            outcome: "success" as const,
            reason: null,
            details: { statusListId: "list-1", uri: "u", ...change },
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
        count: events.length,
        firstSequence: 1,
        lastSequence: events.length,
        firstPrevHash: GENESIS_HASH,
        headHash: prevHash,
    };
    return {
        text: `${[manifest, ...events].map((line) => JSON.stringify(line)).join("\n")}\n`,
        head: prevHash,
    };
}

const report = (extra: Record<string, unknown> = {}) => ({
    dryRun: false,
    registerBehind: [],
    lists: [
        {
            statusListId: "list-1",
            uri: "u",
            reapplied: [
                {
                    index: 4,
                    previousStatus: 0,
                    status: 1,
                    sequence: 2,
                    source: "register",
                },
            ],
            kept: [],
            reserved: 0,
            outOfRange: [],
            published: true,
        },
    ],
    missingLists: [],
    reapplied: 1,
    ...extra,
});

describe("eudiplo status-lists reconcile", () => {
    let cwd: string;
    let stdout: string;
    let stderr: string;
    let context: CommandContext;
    let response: Record<string, unknown>;

    const body = (call = 0) =>
        JSON.parse(
            String(vi.mocked(context.fetch).mock.calls[call][1]?.body),
        ) as Record<string, unknown>;

    beforeEach(async () => {
        cwd = await mkdtemp(join(tmpdir(), "status-lists-"));
        stdout = "";
        stderr = "";
        response = report();
        context = {
            cwd,
            installationMethod: "npm",
            env: { EUDIPLO_TOKEN: "test-token" },
            stdout: { write: (text: string) => ((stdout += text), true) },
            stderr: { write: (text: string) => ((stderr += text), true) },
            fetch: vi.fn(
                async () =>
                    new Response(JSON.stringify(response), { status: 200 }),
            ),
        };
    });
    afterEach(async () => {
        await rm(cwd, { recursive: true, force: true });
    });

    it("reconciles and prints what was re-applied", async () => {
        const code = await runStatusListsReconcile(
            config,
            { positionals: [], flags: {} },
            context,
        );
        expect(code).toBe(0);
        const [url, init] = vi.mocked(context.fetch).mock.calls[0];
        expect(String(url)).toBe(
            "https://example.test/api/status-lists/reconcile",
        );
        expect(init?.method).toBe("POST");
        expect(body()).toEqual({ dryRun: false });
        expect(stdout).toContain(
            "list-1: Re-applied 1 status change(s) at index 4=1, published",
        );
    });

    it("sends the head of an export and fails when the register is behind", async () => {
        const { text, head } = await exportText();
        await writeFile(join(cwd, "before.jsonl"), text);
        response = report({
            dryRun: true,
            lists: [],
            reapplied: 0,
            registerBehind: [
                { reason: "expected_head_missing", message: "restored too" },
            ],
        });
        const code = await runStatusListsReconcile(
            config,
            {
                positionals: [],
                flags: { "dry-run": true, "register-export": "before.jsonl" },
            },
            context,
        );
        expect(code).toBe(1);
        expect(body()).toEqual({
            dryRun: true,
            expectedHead: { sequence: 3, hash: head },
        });
        expect(stderr).toContain("expected_head_missing");
    });

    it("sends the latest status change per entry of the export with --apply-export", async () => {
        const { text } = await exportText();
        await writeFile(join(cwd, "before.jsonl"), text);
        response = report({
            registerBehind: [
                { reason: "expected_head_missing", message: "restored too" },
            ],
        });
        const code = await runStatusListsReconcile(
            config,
            {
                positionals: [],
                flags: {
                    "register-export": "before.jsonl",
                    "apply-export": true,
                },
            },
            context,
        );
        expect(code).toBe(0);
        expect(body()).toMatchObject({
            exportTenantId: "t1",
            exportedChanges: [
                {
                    statusListId: "list-1",
                    index: 4,
                    status: 1,
                    sequence: 2,
                    timestamp: "2026-12-01T10:00:02.000Z",
                    reason: "fraud",
                },
                {
                    statusListId: "list-1",
                    index: 7,
                    status: 1,
                    sequence: 3,
                    timestamp: "2026-12-01T10:00:03.000Z",
                },
            ],
        });
    });

    it("refuses an export that does not verify", async () => {
        const { text } = await exportText();
        await writeFile(
            join(cwd, "before.jsonl"),
            text.replace('"status":2', '"status":0'),
        );
        await expect(
            runStatusListsReconcile(
                config,
                {
                    positionals: [],
                    flags: { "register-export": "before.jsonl" },
                },
                context,
            ),
        ).rejects.toThrow("not a valid event register export");
        expect(context.fetch).not.toHaveBeenCalled();
    });

    it("sends issued indexes of the export and splits large exports into several requests", async () => {
        const { text } = await exportText();
        const lines = text.trimEnd().split("\n");
        // Rebuild an export with 20,001 status changes and one issuance.
        const { computeEventHash: hash } = await import(
            "@eudiplo/config-format/event-register.js"
        );
        const events: RegisterEvent[] = [];
        let prevHash = GENESIS_HASH;
        for (let sequence = 1; sequence <= 20_002; sequence++) {
            const prepared = sequence === 20_002;
            const event = {
                eventId: `e-${sequence}`,
                tenantId: "t1",
                sequence,
                timestamp: "2026-12-01T10:00:00.000Z",
                sessionId: null,
                reference: null,
                type: prepared
                    ? "credential.prepared"
                    : "credential.status_changed",
                outcome: "success" as const,
                reason: null,
                details: prepared
                    ? { statusList: { uri: "u/status-list/list-1", index: 5 } }
                    : { statusListId: "list-1", index: sequence, status: 1 },
                prevHash,
            };
            const h = await hash(event);
            events.push({ ...event, hash: h });
            prevHash = h;
        }
        const manifest = {
            ...JSON.parse(lines[0]),
            count: events.length,
            lastSequence: events.length,
            headHash: prevHash,
        };
        await writeFile(
            join(cwd, "big.jsonl"),
            `${[manifest, ...events].map((line) => JSON.stringify(line)).join("\n")}\n`,
        );

        const code = await runStatusListsReconcile(
            config,
            {
                positionals: [],
                flags: { "register-export": "big.jsonl", "apply-export": true },
            },
            context,
        );

        expect(code).toBe(0);
        expect(context.fetch).toHaveBeenCalledTimes(3);
        expect((body(0).exportedChanges as unknown[]).length).toBe(20_000);
        expect((body(1).exportedChanges as unknown[]).length).toBe(1);
        expect(body(2).exportedIssued).toEqual([
            {
                uri: "u/status-list/list-1",
                index: 5,
                timestamp: "2026-12-01T10:00:00.000Z",
            },
        ]);
        for (const call of [0, 1, 2]) {
            expect(body(call)).toMatchObject({
                exportTenantId: "t1",
                expectedHead: { sequence: 20_002, hash: prevHash },
            });
        }
    }, 60_000);

    it("reports an API error", async () => {
        vi.mocked(context.fetch).mockResolvedValue(
            new Response("forbidden", { status: 403 }),
        );
        await expect(
            runStatusListsReconcile(
                config,
                { positionals: [], flags: {} },
                context,
            ),
        ).rejects.toThrow("EUDIPLO API returned 403");
    });

    it("requires an access token", async () => {
        context.env = {};
        await expect(
            runStatusListsReconcile(
                config,
                { positionals: [], flags: {} },
                context,
            ),
        ).rejects.toThrow("An access token is required");
    });

    it("requires --register-export for --apply-export", async () => {
        await expect(
            runStatusListsReconcile(
                config,
                { positionals: [], flags: { "apply-export": true } },
                context,
            ),
        ).rejects.toThrow("--apply-export requires --register-export");
    });
});
