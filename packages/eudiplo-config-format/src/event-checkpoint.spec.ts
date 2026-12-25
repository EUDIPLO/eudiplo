import { describe, expect, test } from "vitest";
import {
    EVENT_CHECKPOINT_FORMAT,
    EVENT_CHECKPOINT_TYPE,
    type EventCheckpoint,
    eventCheckpointFileName,
    eventCheckpointThumbprint,
    isEventCheckpointFileName,
    verifyEventCheckpoint,
    verifyEventExportWithCheckpoints,
} from "./event-checkpoint.js";
import {
    computeEventHash,
    EVENT_REGISTER_FORMAT,
    GENESIS_HASH,
    type RegisterEvent,
    verifyEventExport,
} from "./event-register.js";

const base64url = (value: string | Uint8Array) =>
    Buffer.from(value).toString("base64url");

async function newKey() {
    const pair = (await crypto.subtle.generateKey("Ed25519", true, [
        "sign",
        "verify",
    ])) as CryptoKeyPair;
    const { x } = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const jwk = { kty: "OKP", crv: "Ed25519", x: x! };
    const kid = await eventCheckpointThumbprint(jwk);
    const sign = async (payload: unknown, header: object = {}) => {
        const input = `${base64url(
            JSON.stringify({
                alg: "Ed25519",
                typ: EVENT_CHECKPOINT_TYPE,
                kid,
                jwk,
                ...header,
            }),
        )}.${base64url(JSON.stringify(payload))}`;
        const signature = await crypto.subtle.sign(
            "Ed25519",
            pair.privateKey,
            Buffer.from(input),
        );
        return `${input}.${base64url(new Uint8Array(signature))}`;
    };
    return { kid, sign };
}

const START = Date.UTC(2026, 0, 1);
const seconds = (n: number) => START / 1000 + n;

/** Event `n` is recorded `n` hours after `START`. */
async function chain(count: number, reason = "a"): Promise<RegisterEvent[]> {
    const events: RegisterEvent[] = [];
    let prevHash = GENESIS_HASH;
    for (let sequence = 1; sequence <= count; sequence++) {
        const event = {
            eventId: `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
            tenantId: "t1",
            sequence,
            timestamp: new Date(START + sequence * 3_600_000).toISOString(),
            sessionId: "s1",
            reference: null,
            type: "offer.created",
            outcome: "success" as const,
            reason,
            details: null,
            prevHash,
        };
        const hash = await computeEventHash(event);
        events.push({ ...event, hash });
        prevHash = hash;
    }
    return events;
}

/** The export of `events`, generated 100 hours after `START`. */
function exportOf(events: RegisterEvent[], manifest: object = {}): string[] {
    return [
        {
            format: EVENT_REGISTER_FORMAT,
            tenantId: "t1",
            from: null,
            to: null,
            generatedAt: new Date(START + 100 * 3_600_000).toISOString(),
            hashAlgorithm: "sha-256",
            canonicalization: "RFC8785",
            count: events.length,
            firstSequence: events[0]?.sequence ?? null,
            lastSequence: events.at(-1)?.sequence ?? null,
            firstPrevHash: events[0]?.prevHash ?? null,
            headHash: events.at(-1)?.hash ?? null,
            ...manifest,
        },
        ...events,
    ].map((line) => JSON.stringify(line));
}

/** A checkpoint of `event`, signed half an hour after it was recorded. */
const checkpointOf = (
    event: RegisterEvent,
    overrides: Partial<EventCheckpoint> = {},
): EventCheckpoint => ({
    format: EVENT_CHECKPOINT_FORMAT,
    tenantId: "t1",
    sequence: event.sequence,
    headHash: event.hash,
    iat: seconds(event.sequence * 3600 + 1800),
    ...overrides,
});

describe("verifyEventCheckpoint", () => {
    const payload: EventCheckpoint = {
        format: EVENT_CHECKPOINT_FORMAT,
        tenantId: "t1",
        sequence: 7,
        headHash: "ab".repeat(32),
        iat: 1798106400,
    };

    test("returns the payload of a checkpoint signed with a trusted key", async () => {
        const { kid, sign } = await newKey();
        const jws = await sign(payload);
        expect(await verifyEventCheckpoint(`${jws}\n`, ["other", kid])).toEqual(
            payload,
        );
    });

    test("computes the thumbprint of RFC 8037 A.3", async () => {
        expect(
            await eventCheckpointThumbprint({
                x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
            }),
        ).toBe("kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k");
    });

    test("refuses a key that is not trusted, whatever kid it claims", async () => {
        const trusted = await newKey();
        const attacker = await newKey();
        const jws = await attacker.sign(payload, { kid: trusted.kid });
        await expect(verifyEventCheckpoint(jws, [trusted.kid])).rejects.toThrow(
            `untrusted key ${attacker.kid}`,
        );
        await expect(verifyEventCheckpoint(jws, [])).rejects.toThrow(
            "untrusted key",
        );
    });

    test("refuses a changed payload", async () => {
        const { kid, sign } = await newKey();
        const [header, , signature] = (await sign(payload)).split(".");
        const changed = base64url(JSON.stringify({ ...payload, sequence: 8 }));
        await expect(
            verifyEventCheckpoint(`${header}.${changed}.${signature}`, [kid]),
        ).rejects.toThrow("signature is wrong");
    });

    test.each([
        ["another type", {}, { typ: "JWT" }, "not an event register checkpoint"],
        ["another algorithm", {}, { alg: "none" }, "not an event register"],
        ["a critical header", {}, { crit: ["exp"] }, "critical header"],
        ["no key", {}, { jwk: undefined }, "no Ed25519 key"],
        ["another key type", {}, { jwk: { kty: "EC", crv: "Ed25519", x: "AA" } }, "no Ed25519 key"],
        ["another curve", {}, { jwk: { kty: "OKP", crv: "X25519", x: "AA" } }, "no Ed25519 key"],
        ["another format", { format: "x/2" }, {}, "unknown checkpoint format"],
        ["a sequence below 1", { sequence: 0 }, {}, "payload is malformed"],
        ["a fractional sequence", { sequence: 1.5 }, {}, "payload is malformed"],
        ["a sequence as text", { sequence: "7" }, {}, "payload is malformed"],
        ["a tenant that is no text", { tenantId: 1 }, {}, "payload is malformed"],
        ["a short hash", { headHash: "ab" }, {}, "payload is malformed"],
        ["no time", { iat: undefined }, {}, "payload is malformed"],
    ])("refuses %s", async (_, change, header, message) => {
        const { kid, sign } = await newKey();
        await expect(
            verifyEventCheckpoint(await sign({ ...payload, ...change }, header), [
                kid,
            ]),
        ).rejects.toThrow(message);
    });

    test("refuses a trusted key that is not 32 bytes long", async () => {
        const { sign } = await newKey();
        const x = base64url(new Uint8Array(31));
        await expect(
            verifyEventCheckpoint(
                await sign(payload, { jwk: { kty: "OKP", crv: "Ed25519", x } }),
                [await eventCheckpointThumbprint({ x })],
            ),
        ).rejects.toThrow("the key is malformed");
    });

    test("refuses a signature that is not base64url", async () => {
        const { kid, sign } = await newKey();
        const [header, body] = (await sign(payload)).split(".");
        await expect(
            verifyEventCheckpoint(`${header}.${body}.a+b/`, [kid]),
        ).rejects.toThrow("the signature is not base64url");
    });

    test.each([
        ["", "not a compact JWS"],
        ["a.b", "not a compact JWS"],
        ["a.b.c.d", "not a compact JWS"],
        ["!.e30.e30", "the header is not base64url"],
        ["e.e30.e30", "the header is not base64url"],
        ["eA.e30.e30", "the header is not JSON"],
        ["W10.e30.e30", "the header is not a JSON object"],
        ["e30.e30.", "not an event register checkpoint"],
    ])("refuses %j", async (jws, message) => {
        await expect(verifyEventCheckpoint(jws, [])).rejects.toThrow(message);
    });
});

describe("eventCheckpointFileName", () => {
    const name = eventCheckpointFileName({
        sequence: 11014,
        headHash: "0123456789abcdef".repeat(4),
    });

    test("sorts by sequence and names the hash", () => {
        expect(name).toBe(
            `0000000000011014-${"0123456789abcdef".repeat(4)}.jwt`,
        );
    });

    test("is recognised, other names are not", () => {
        expect(isEventCheckpointFileName(name)).toBe(true);
        for (const other of [`x${name}`, `${name}.bak`, "latest.jwt"])
            expect(isEventCheckpointFileName(other)).toBe(false);
    });
});

describe("verifyEventExportWithCheckpoints", () => {
    const problemsOf = async (
        lines: string[],
        checkpoints: EventCheckpoint[],
    ) => {
        const result = await verifyEventExportWithCheckpoints(
            lines,
            checkpoints,
        );
        expect(result.export.valid).toBe(true);
        expect(result.valid).toBe(result.checkpoints!.problems.length === 0);
        return result.checkpoints!.problems.map(({ problem }) => problem);
    };

    test("accepts an export that holds the attested events", async () => {
        const events = await chain(5);
        const last = checkpointOf(events[4]);
        const result = await verifyEventExportWithCheckpoints(
            exportOf(events),
            [last, checkpointOf(events[1])],
        );
        expect(result).toMatchObject({
            valid: true,
            checkpoints: {
                matched: 2,
                lastMatched: last,
                beforeExport: 0,
                afterExport: 0,
            },
        });
    });

    test("finds a register rewritten with all its hashes, which the export alone hides", async () => {
        const original = await chain(5);
        const rewritten = await chain(5, "b");
        expect((await verifyEventExport(exportOf(rewritten))).valid).toBe(true);
        expect(
            await problemsOf(exportOf(rewritten), [checkpointOf(original[2])]),
        ).toEqual(["hash_mismatch"]);
    });

    test("finds two checkpoints of one event, also outside the export", async () => {
        const events = await chain(5);
        const rewritten = await chain(5, "b");
        expect(
            await problemsOf(
                exportOf(events.slice(3), {
                    from: "2026-01-01T03:30:00.000Z",
                }),
                [
                    checkpointOf(events[3]),
                    checkpointOf(events[0]),
                    checkpointOf(rewritten[0]),
                ],
            ),
        ).toEqual(["conflicting_checkpoints"]);
    });

    test("finds deleted newest events", async () => {
        const events = await chain(5);
        const checkpoints = [checkpointOf(events[1]), checkpointOf(events[4])];
        expect(
            await problemsOf(exportOf(events.slice(0, 3)), checkpoints),
        ).toEqual(["missing_event"]);
        // Also when the whole register is gone, when the range ends after the
        // checkpoint, and when the export does not say when it was made.
        expect(await problemsOf(exportOf([]), [checkpoints[1]])).toEqual([
            "missing_event",
        ]);
        expect(
            await problemsOf(
                exportOf(events.slice(0, 3), {
                    to: "2026-01-01T06:00:00.000Z",
                }),
                checkpoints,
            ),
        ).toEqual(["missing_event"]);
        expect(
            await problemsOf(
                exportOf(events.slice(0, 3), { generatedAt: "?" }),
                checkpoints,
            ),
        ).toEqual(["missing_event"]);
    });

    test("finds deleted oldest events", async () => {
        const events = await chain(5);
        expect(
            await problemsOf(exportOf(events.slice(2)), [
                checkpointOf(events[0]),
                checkpointOf(events[4]),
            ]),
        ).toEqual(["missing_event"]);
        // Also when no checkpoint was signed before the first one left.
        expect(
            await problemsOf(exportOf(events.slice(2)), [
                checkpointOf(events[4]),
            ]),
        ).toEqual(["missing_event"]);
    });

    test("finds deleted oldest events of a ranged export", async () => {
        const events = await chain(5);
        // Event 2 was signed at 02:30, so event 3 was recorded after that.
        const checkpoints = [checkpointOf(events[1]), checkpointOf(events[4])];
        const withFrom = (from: string) =>
            verifyEventExportWithCheckpoints(
                exportOf(events.slice(3), { from }),
                checkpoints,
            );
        const missing = [{ sequence: 3, problem: "missing_event" }];
        for (const from of [
            "2026-01-01T01:30:00.000Z",
            "2026-01-01T02:29:00.000Z",
        ])
            expect((await withFrom(from)).checkpoints).toMatchObject({
                valid: false,
                problems: missing,
            });
        // Less than the tolerated clock difference after `from`.
        expect(
            (await withFrom("2026-01-01T02:29:00.001Z")).checkpoints,
        ).toMatchObject({ valid: true, matched: 1, beforeExport: 1 });
        // An unreadable `from` counts as none.
        expect((await withFrom("?")).checkpoints).toMatchObject({
            valid: false,
            problems: [{ sequence: 1, problem: "missing_event" }],
        });
    });

    test("counts checkpoints outside a bounded range as not covered", async () => {
        const events = await chain(5);
        const result = await verifyEventExportWithCheckpoints(
            exportOf(events.slice(2, 4), {
                from: "2026-01-01T02:30:00.000Z",
                to: "2026-01-01T04:15:00.000Z",
            }),
            events.map((event) => checkpointOf(event)),
        );
        expect(result.checkpoints).toMatchObject({
            valid: true,
            matched: 2,
            beforeExport: 2,
            afterExport: 1,
        });
    });

    test("does not expect an event attested after the export was generated", async () => {
        const events = await chain(5);
        const lines = exportOf(events.slice(0, 3), {
            generatedAt: "2026-01-01T03:45:00.000Z",
        });
        const result = await verifyEventExportWithCheckpoints(lines, [
            checkpointOf(events[2]),
            // Within the tolerated clock difference of two instances.
            checkpointOf(events[3], { iat: seconds(3 * 3600 + 45 * 60 - 30) }),
            checkpointOf(events[4]),
        ]);
        expect(result.checkpoints).toMatchObject({
            valid: true,
            matched: 1,
            afterExport: 2,
        });
    });

    test("ends an export whose range goes on when it was generated", async () => {
        const events = await chain(5);
        const checkpoints = [checkpointOf(events[2]), checkpointOf(events[4])];
        const withTo = (to: string) =>
            verifyEventExportWithCheckpoints(
                exportOf(events.slice(0, 3), {
                    generatedAt: "2026-01-01T03:45:00.000Z",
                    to,
                }),
                checkpoints,
            );
        expect(
            (await withTo("2026-01-01T10:00:00.000Z")).checkpoints,
        ).toMatchObject({ valid: true, matched: 1, afterExport: 1 });
        // An unreadable `to` does not excuse the missing event.
        expect((await withTo("?")).checkpoints).toMatchObject({
            valid: false,
            problems: [{ sequence: 5, problem: "missing_event" }],
        });
    });

    test("compares the event before the range with firstPrevHash", async () => {
        const events = await chain(5);
        const rewritten = await chain(5, "b");
        expect(
            await problemsOf(
                exportOf(events.slice(2), { from: "2026-01-01T02:30:00.000Z" }),
                [checkpointOf(rewritten[1])],
            ),
        ).toEqual(["hash_mismatch"]);
    });

    test("does not take a match with firstPrevHash for a covered export", async () => {
        const events = await chain(5);
        // Events 3 and 4 are rewritten on top of the original event 2.
        const range: RegisterEvent[] = [];
        let prevHash = events[1].hash;
        for (const event of events.slice(2, 4)) {
            const changed = { ...event, reason: "b", prevHash };
            prevHash = await computeEventHash(changed);
            range.push({ ...changed, hash: prevHash });
        }
        expect(
            await problemsOf(
                exportOf(range, {
                    from: "2026-01-01T02:30:00.000Z",
                    to: "2026-01-01T04:15:00.000Z",
                }),
                [checkpointOf(events[1]), checkpointOf(events[4])],
            ),
        ).toEqual(["not_covered"]);
    });

    test("refuses a checkpoint of another tenant", async () => {
        const events = await chain(2);
        expect(
            await problemsOf(exportOf(events), [
                checkpointOf(events[1]),
                checkpointOf(events[1], { tenantId: "t2" }),
            ]),
        ).toEqual(["tenant_mismatch"]);
    });

    test("refuses an export that no checkpoint covers", async () => {
        const events = await chain(5);
        expect(await problemsOf(exportOf(events), [])).toEqual(["not_covered"]);
        expect(
            await problemsOf(
                exportOf(events.slice(3), { from: "2026-01-01T03:30:00.000Z" }),
                [checkpointOf(events[0])],
            ),
        ).toEqual(["not_covered"]);
    });

    test("does not take an empty range for missing events", async () => {
        const [event] = await chain(1);
        expect(
            await problemsOf(
                exportOf([], { from: "2026-01-01T03:30:00.000Z" }),
                [checkpointOf(event)],
            ),
        ).toEqual(["not_covered"]);
    });

    test("reports an export that does not verify without comparing it", async () => {
        const events = await chain(3);
        const result = await verifyEventExportWithCheckpoints(
            exportOf([events[0], { ...events[1], reason: "x" }, events[2]]),
            [checkpointOf(events[2])],
        );
        expect(result.valid).toBe(false);
        expect(result.export.chain.error?.problem).toBe("hash_mismatch");
        expect(result.checkpoints).toBeNull();
    });
});
