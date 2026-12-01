import { describe, expect, test } from "vitest";
import {
    canonicalJson,
    computeEventHash,
    EVENT_REGISTER_FORMAT,
    EventChainVerifier,
    type EventExportManifest,
    GENESIS_HASH,
    type RegisterEvent,
    sha256Hex,
    verifyEventExport,
} from "./event-register.js";

async function chain(count: number, tenantId = "t1"): Promise<RegisterEvent[]> {
    const events: RegisterEvent[] = [];
    let prevHash = GENESIS_HASH;
    for (let sequence = 1; sequence <= count; sequence++) {
        const event = {
            eventId: `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
            tenantId,
            sequence,
            timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, sequence)).toISOString(),
            sessionId: "s1",
            reference: null,
            type: "offer.created",
            outcome: "success" as const,
            reason: null,
            details: { credentialConfigurationIds: ["pid"], n: sequence },
            prevHash,
        };
        const hash = await computeEventHash(event);
        events.push({ ...event, hash });
        prevHash = hash;
    }
    return events;
}

function manifestOf(events: RegisterEvent[]): EventExportManifest {
    return {
        format: EVENT_REGISTER_FORMAT,
        tenantId: "t1",
        from: null,
        to: null,
        generatedAt: "2026-01-02T00:00:00.000Z",
        hashAlgorithm: "sha-256",
        canonicalization: "RFC8785",
        count: events.length,
        firstSequence: events[0]?.sequence ?? null,
        lastSequence: events.at(-1)?.sequence ?? null,
        firstPrevHash: events[0]?.prevHash ?? null,
        headHash: events.at(-1)?.hash ?? null,
    };
}

describe("canonicalJson", () => {
    test("sorts members, drops undefined and keeps null", () => {
        expect(
            canonicalJson({ b: 1, a: [true, null, "x"], c: undefined, d: { z: 1, y: 2 } }),
        ).toBe('{"a":[true,null,"x"],"b":1,"d":{"y":2,"z":1}}');
    });

    test("sorts by UTF-16 code units (RFC 8785 3.2.3)", () => {
        // "€" (euro) sorts before "😀" (emoji) by code units.
        expect(canonicalJson({ "😀": 1, "€": 2, a: 3 })).toBe(
            '{"a":3,"€":2,"😀":1}',
        );
    });

    test("rejects values JSON cannot hold", () => {
        expect(() => canonicalJson(Number.NaN)).toThrow();
        expect(() => canonicalJson({ a: () => 1 })).toThrow();
    });
});

describe("sha256Hex", () => {
    test("matches the known digest of 'abc'", async () => {
        expect(await sha256Hex("abc")).toBe(
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        );
    });
});

describe("EventChainVerifier", () => {
    test("accepts an intact chain from the genesis", async () => {
        const events = await chain(5);
        const verifier = new EventChainVerifier({ tenantId: "t1" });
        for (const event of events) expect(await verifier.add(event)).toBe(true);
        expect(verifier.result()).toMatchObject({
            valid: true,
            count: 5,
            firstSequence: 1,
            lastSequence: 5,
            firstPrevHash: GENESIS_HASH,
            headHash: events[4].hash,
        });
    });

    test("detects a changed event", async () => {
        const events = await chain(3);
        events[1] = { ...events[1], details: { n: 99 } };
        const verifier = new EventChainVerifier();
        for (const event of events) await verifier.add(event);
        expect(verifier.result().error).toMatchObject({
            sequence: 2,
            problem: "hash_mismatch",
        });
    });

    test("detects a changed event whose hash was recomputed", async () => {
        const events = await chain(3);
        const changed = { ...events[1], reason: "edited" };
        events[1] = { ...changed, hash: await computeEventHash(changed) };
        const verifier = new EventChainVerifier();
        for (const event of events) await verifier.add(event);
        expect(verifier.result().error).toMatchObject({
            sequence: 3,
            problem: "prev_hash_mismatch",
        });
    });

    test("detects a removed event", async () => {
        const events = await chain(3);
        const verifier = new EventChainVerifier();
        await verifier.add(events[0]);
        await verifier.add(events[2]);
        expect(verifier.result().error).toMatchObject({
            sequence: 2,
            problem: "sequence_gap",
        });
    });

    test("anchors a later range at the given previous hash", async () => {
        const events = await chain(4);
        const ok = new EventChainVerifier({ expectedPrevHash: events[1].hash });
        await ok.add(events[2]);
        await ok.add(events[3]);
        expect(ok.result().valid).toBe(true);

        const wrong = new EventChainVerifier({ expectedPrevHash: events[0].hash });
        await wrong.add(events[2]);
        expect(wrong.result().error?.problem).toBe("prev_hash_mismatch");
    });

    test("rejects an event of another tenant", async () => {
        const [event] = await chain(1, "t2");
        const verifier = new EventChainVerifier({ tenantId: "t1" });
        expect(await verifier.add(event)).toBe(false);
        expect(verifier.result().error?.problem).toBe("tenant_mismatch");
    });
});

describe("verifyEventExport", () => {
    const lines = (manifest: unknown, events: unknown[]) =>
        [manifest, ...events].map((line) => JSON.stringify(line));

    test("accepts an export whose manifest matches its events", async () => {
        const events = await chain(3);
        const result = await verifyEventExport(lines(manifestOf(events), events));
        expect(result.valid).toBe(true);
        expect(result.manifestMismatches).toEqual([]);
    });

    test("accepts an empty export", async () => {
        const result = await verifyEventExport(lines(manifestOf([]), []));
        expect(result.valid).toBe(true);
    });

    test("reports a manifest that disagrees with the events", async () => {
        const events = await chain(3);
        const result = await verifyEventExport(
            lines({ ...manifestOf(events), count: 4, headHash: GENESIS_HASH }, events),
        );
        expect(result.valid).toBe(false);
        expect(result.manifestMismatches).toEqual(["count", "headHash"]);
    });

    test("reports a dropped line", async () => {
        const events = await chain(3);
        const result = await verifyEventExport(
            lines(manifestOf(events), [events[0], events[2]]),
        );
        expect(result.valid).toBe(false);
        expect(result.chain.error?.problem).toBe("sequence_gap");
    });

    test("rejects a file without manifest", async () => {
        const events = await chain(1);
        const result = await verifyEventExport(lines(events[0], []));
        expect(result.valid).toBe(false);
        expect(result.manifestMismatches).toEqual(["format"]);
    });
});
