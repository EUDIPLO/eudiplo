import { verifyEventCheckpoint } from "@eudiplo/config-format/event-checkpoint.js";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { checkpointSigner } from "../domain/checkpoint-signature.js";
import type { CheckpointRegister } from "../ports/checkpoint-register.js";
import { PublishCheckpoints } from "./publish-checkpoints.js";

const hash = (char: string) => char.repeat(64);

/** Hashes per tenant; the event at index `i` has sequence `i + 1`. */
class FakeRegister implements CheckpointRegister {
    events: Record<string, string[]> = {};
    tenantIds = async () =>
        Object.keys(this.events).filter((id) => this.events[id].length > 0);
    head = async (tenantId: string) => {
        const events = this.events[tenantId] ?? [];
        return events.length > 0
            ? { sequence: events.length, hash: events.at(-1)! }
            : undefined;
    };
    hashAt = async (tenantId: string, sequence: number) =>
        this.events[tenantId]?.[sequence - 1];
}

describe("PublishCheckpoints", () => {
    let register: FakeRegister;
    let stored: Map<string, string>;
    let put: ReturnType<typeof vi.fn<(k: string, v: string) => Promise<void>>>;
    const loadSigner = () => checkpointSigner(Buffer.alloc(32, 7));
    const instance = () =>
        new PublishCheckpoints(register, { put }, loadSigner, "cp/");

    beforeEach(() => {
        register = new FakeRegister();
        stored = new Map();
        put = vi.fn(async (key, jws) => void stored.set(key, jws));
    });

    test("stores the signed head of every register", async () => {
        register.events = { acme: [hash("a"), hash("b")], other: [hash("c")] };
        const result = await instance().execute();

        expect(result).toMatchObject({ failed: [], rewritten: [] });
        const key = `cp/acme/0000000000000002-${"b".repeat(64)}.jwt`;
        expect([...stored.keys()]).toEqual([
            key,
            `cp/other/0000000000000001-${"c".repeat(64)}.jwt`,
        ]);
        const checkpoint = await verifyEventCheckpoint(stored.get(key)!, [
            result.thumbprint,
        ]);
        expect(checkpoint).toMatchObject({
            tenantId: "acme",
            sequence: 2,
            headHash: hash("b"),
        });
        expect(Math.abs(checkpoint.iat - Date.now() / 1000)).toBeLessThan(5);
    });

    test("writes nothing for a register without new events", async () => {
        register.events = { acme: [hash("a")] };
        const checkpoints = instance();
        await checkpoints.execute();
        await checkpoints.execute();
        expect(put).toHaveBeenCalledTimes(1);

        register.events.acme.push(hash("b"));
        expect((await checkpoints.execute()).rewritten).toEqual([]);
        expect(put).toHaveBeenCalledTimes(2);
    });

    test("escapes the tenant ID, so none writes into another's folder", async () => {
        register.events = { "a/b": [hash("a")] };
        await instance().execute();
        expect([...stored.keys()][0]).toMatch(/^cp\/a%2Fb\/0/);
    });

    test("uses the same object for the same head in two instances", async () => {
        register.events = { acme: [hash("a")] };
        await Promise.all([instance().execute(), instance().execute()]);
        expect(put).toHaveBeenCalledTimes(2);
        expect(stored.size).toBe(1);
    });

    test("retries a failed checkpoint and goes on with the other tenants", async () => {
        register.events = { acme: [hash("a")], other: [hash("c")] };
        const error = new Error("bucket down");
        put.mockRejectedValueOnce(error);
        const checkpoints = instance();
        expect(await checkpoints.execute()).toMatchObject({
            failed: [{ tenantId: "acme", error }],
        });
        expect(stored.size).toBe(1);
        expect((await checkpoints.execute()).failed).toEqual([]);
        expect(stored.size).toBe(2);
    });

    test("reports a rewritten register once and stores its head beside the old one", async () => {
        register.events = { acme: [hash("a"), hash("b")] };
        const checkpoints = instance();
        await checkpoints.execute();

        register.events.acme = [hash("a"), hash("d")];
        const expected = { tenantId: "acme", sequence: 2 };
        expect(await checkpoints.execute()).toMatchObject({
            rewritten: [expected],
        });
        expect(stored.size).toBe(2);
        expect((await checkpoints.execute()).rewritten).toEqual([]);

        // Cut below the attested event.
        register.events.acme = [hash("a")];
        expect((await checkpoints.execute()).rewritten).toEqual([expected]);
    });

    test("reports a rewritten register that has grown since", async () => {
        register.events = { acme: [hash("a"), hash("b")] };
        const checkpoints = instance();
        await checkpoints.execute();
        register.events.acme = [hash("a"), hash("d"), hash("e")];
        expect((await checkpoints.execute()).rewritten).toEqual([
            { tenantId: "acme", sequence: 2 },
        ]);
        expect([...stored.keys()].at(-1)).toBe(
            `cp/acme/0000000000000003-${hash("e")}.jwt`,
        );
    });

    test("reports a register that was emptied", async () => {
        register.events = { acme: [hash("a")] };
        const checkpoints = instance();
        await checkpoints.execute();
        register.events.acme = [];
        expect(await checkpoints.execute()).toMatchObject({
            rewritten: [{ tenantId: "acme", sequence: 1 }],
        });
        expect(put).toHaveBeenCalledTimes(1);
    });

    test("asks for the key again when it was not available", async () => {
        register.events = { acme: [hash("a")] };
        const load = vi
            .fn(loadSigner)
            .mockRejectedValueOnce(new Error("vault down"));
        const checkpoints = new PublishCheckpoints(register, { put }, load, "");
        await expect(checkpoints.execute()).rejects.toThrow("vault down");
        await checkpoints.execute();
        expect(stored.size).toBe(1);
        await checkpoints.execute();
        expect(load).toHaveBeenCalledTimes(2);
        expect([...stored.keys()][0]).toMatch(/^acme\//);
    });
});
