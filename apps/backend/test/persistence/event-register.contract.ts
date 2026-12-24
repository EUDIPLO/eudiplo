import {
    type EventExportManifest,
    GENESIS_HASH,
    type RegisterEvent,
    verifyEventExport,
} from "@eudiplo/config-format/event-register.js";
import type { DataSource, Repository } from "typeorm";
import { beforeEach, describe, expect, test } from "vitest";
import { RegisterEventEntity } from "../../src/event-register/entities/register-event.entity.js";
import {
    EventRegisterService,
    MAX_FAILURE_EVENTS_PER_SESSION,
} from "../../src/event-register/event-register.service.js";

async function collect(lines: AsyncIterable<string>): Promise<string[]> {
    const result: string[] = [];
    for await (const line of lines) result.push(line);
    return result;
}

/**
 * Appending, verifying and exporting the event register against a real
 * database. Runs on SQLite in the unit tests and on PostgreSQL in the E2E
 * tests: the sequence and the hashed columns must read back unchanged on
 * both, and concurrent appends must neither fork nor skip a sequence.
 */
export function eventRegisterContract(getDb: () => DataSource): void {
    let repository: Repository<RegisterEventEntity>;
    let service: EventRegisterService;

    beforeEach(async () => {
        repository = getDb().getRepository(RegisterEventEntity);
        await repository.clear();
        service = new EventRegisterService(repository, {
            name: "test",
            getKey: async () => Buffer.alloc(32, 7),
        });
    });

    const append = (tenantId: string, n: number, sessionId = "s1") =>
        Promise.all(
            Array.from({ length: n }, (_, i) =>
                service.append({
                    tenantId,
                    sessionId,
                    type: "offer.created",
                    details: { i, nested: { b: 1, a: [1, "x", null] } },
                }),
            ),
        );

    describe("append", () => {
        test("numbers each tenant's events 1, 2, 3 and links them", async () => {
            await append("t1", 3);
            await append("t2", 2);
            const t1 = await service.list("t1", {}, 100);
            expect(t1.map((event) => event.sequence)).toEqual([1, 2, 3]);
            expect(t1[0].prevHash).toBe(GENESIS_HASH);
            expect(t1[1].prevHash).toBe(t1[0].hash);
            expect(t1[2].prevHash).toBe(t1[1].hash);
            const t2 = await service.list("t2", {}, 100);
            expect(t2.map((event) => event.sequence)).toEqual([1, 2]);
            expect(t2[0].prevHash).toBe(GENESIS_HASH);
        });

        test("keeps the chain intact under concurrent appends of two instances", async () => {
            // A second service stands for another backend instance: its
            // in-process queue does not see the first one's appends.
            const other = new EventRegisterService(repository);
            await Promise.all([
                ...Array.from({ length: 15 }, () =>
                    service.append({ tenantId: "t1", type: "token.issued" }),
                ),
                ...Array.from({ length: 15 }, () =>
                    other.append({ tenantId: "t1", type: "token.issued" }),
                ),
            ]);
            const result = await service.verify("t1");
            expect(result).toMatchObject({
                valid: true,
                count: 30,
                firstSequence: 1,
                lastSequence: 30,
            });
        });

        test("stores details as hashed, without undefined members", async () => {
            const event = await service.append({
                tenantId: "t1",
                type: "credential.requested",
                details: { a: 1, skipped: undefined },
            });
            const [stored] = await service.list("t1", {}, 1);
            expect(stored).toEqual(event);
            expect(stored.details).toEqual({ a: 1 });
        });
    });

    describe("the reference of the session", () => {
        const withReference = (storeReference: boolean) =>
            new EventRegisterService(repository, undefined, undefined, {
                storeReference,
            });
        const created = {
            tenantId: "t1",
            sessionId: "s1",
            reference: "case-42",
            type: "offer.created" as const,
        };

        test("is stored by default and left out when switched off, in one valid chain", async () => {
            await service.append(created);
            await withReference(false).append(created);
            await withReference(true).append(created);

            const events = await service.list("t1", {}, 10);
            expect(events.map((event) => event.reference)).toEqual([
                "case-42",
                null,
                "case-42",
            ]);
            expect((await service.verify("t1")).valid).toBe(true);
            const lines = await collect(service.exportLines("t1", {}));
            expect((await verifyEventExport(lines)).valid).toBe(true);
        });
    });

    describe("verify", () => {
        test("accepts an intact register", async () => {
            await append("t1", 4);
            expect(await service.verify("t1")).toMatchObject({
                valid: true,
                count: 4,
            });
        });

        test("detects an event changed in the database", async () => {
            await append("t1", 4);
            await repository.update(
                { tenantId: "t1", sequence: 2 },
                { details: { i: 99 } },
            );
            expect((await service.verify("t1")).error).toMatchObject({
                sequence: 2,
                problem: "hash_mismatch",
            });
        });

        test("detects a deleted event", async () => {
            await append("t1", 4);
            await repository.delete({ tenantId: "t1", sequence: 3 });
            expect((await service.verify("t1")).error).toMatchObject({
                sequence: 3,
                problem: "sequence_gap",
            });
        });

        test("detects a rewritten event whose hash was recomputed", async () => {
            await append("t1", 3);
            await repository.update(
                { tenantId: "t1", sequence: 2 },
                { reason: "edited" },
            );
            const [, second] = await service.list("t1", {}, 3);
            const { computeEventHash } = await import(
                "@eudiplo/config-format/event-register.js"
            );
            await repository.update(
                { tenantId: "t1", sequence: 2 },
                { hash: await computeEventHash(second) },
            );
            expect((await service.verify("t1")).error).toMatchObject({
                sequence: 3,
                problem: "prev_hash_mismatch",
            });
        });

        test("detects deleted oldest events", async () => {
            await append("t1", 3);
            await repository.delete({ tenantId: "t1", sequence: 1 });
            expect(await service.verify("t1")).toMatchObject({
                valid: false,
                error: { sequence: 1, problem: "sequence_gap" },
            });
        });

        test("reports an empty register as valid", async () => {
            expect(await service.verify("t1")).toMatchObject({
                valid: true,
                count: 0,
                headHash: null,
            });
        });
    });

    describe("export", () => {
        test("writes a manifest and events that verify without the service", async () => {
            await append("t1", 3);
            const lines = await collect(service.exportLines("t1", {}));
            const manifest = JSON.parse(lines[0]) as EventExportManifest;
            expect(manifest).toMatchObject({
                format: "eudiplo-event-register/1",
                tenantId: "t1",
                count: 3,
                firstSequence: 1,
                lastSequence: 3,
                firstPrevHash: GENESIS_HASH,
            });
            const events = lines
                .slice(1)
                .map((line) => JSON.parse(line) as RegisterEvent);
            expect(manifest.headHash).toBe(events[2].hash);
            const check = await verifyEventExport(lines);
            expect(check.valid).toBe(true);
        });

        test("exports a time range that links to the event before it", async () => {
            await append("t1", 2);
            const [, second] = await service.list("t1", {}, 2);
            await new Promise((resolve) => setTimeout(resolve, 5));
            const from = new Date();
            await append("t1", 2);
            const lines = await collect(service.exportLines("t1", { from }));
            const manifest = JSON.parse(lines[0]) as EventExportManifest;
            expect(manifest).toMatchObject({
                count: 2,
                firstSequence: 3,
                lastSequence: 4,
                firstPrevHash: second.hash,
            });
            expect(
                (
                    await verifyEventExport(lines, {
                        expectedPrevHash: second.hash,
                    })
                ).valid,
            ).toBe(true);
            expect((await service.verify("t1", { from })).valid).toBe(true);
        });

        test("bounds a range by `to` alone and by `from` and `to`", async () => {
            await append("t1", 1);
            await new Promise((resolve) => setTimeout(resolve, 5));
            const middle = new Date();
            await new Promise((resolve) => setTimeout(resolve, 5));
            await append("t1", 1);
            await new Promise((resolve) => setTimeout(resolve, 5));
            const end = new Date();
            await new Promise((resolve) => setTimeout(resolve, 5));
            await append("t1", 1);
            const manifestOf = async (range: { from?: Date; to?: Date }) =>
                JSON.parse(
                    (await collect(service.exportLines("t1", range)))[0],
                ) as EventExportManifest;
            expect(await manifestOf({ to: middle })).toMatchObject({
                count: 1,
                firstSequence: 1,
                lastSequence: 1,
            });
            expect(await manifestOf({ from: middle, to: end })).toMatchObject({
                count: 1,
                firstSequence: 2,
                lastSequence: 2,
            });
        });

        test("exports only the tenant's own events", async () => {
            await append("t1", 1);
            await append("t2", 2);
            const lines = await collect(service.exportLines("t1", {}));
            expect(lines).toHaveLength(2);
            expect(JSON.parse(lines[1]).tenantId).toBe("t1");
        });

        test("writes only a manifest for an empty range", async () => {
            const lines = await collect(service.exportLines("t1", {}));
            expect(lines).toHaveLength(1);
            expect(JSON.parse(lines[0])).toMatchObject({
                count: 0,
                headHash: null,
            });
        });
    });

    describe("recordQuietly", () => {
        test("keeps at most the cap of failure events per session", async () => {
            for (let i = 0; i < MAX_FAILURE_EVENTS_PER_SESSION + 3; i++)
                await service.recordQuietly({
                    tenantId: "t1",
                    sessionId: "s1",
                    type: "issuance.rejected",
                    outcome: "failure",
                });
            await service.recordQuietly({
                tenantId: "t1",
                sessionId: "s1",
                type: "notification.received",
            });
            const events = await service.list("t1", {}, 100);
            expect(
                events.filter((event) => event.outcome === "failure"),
            ).toHaveLength(MAX_FAILURE_EVENTS_PER_SESSION);
            // Success events of the session are still recorded.
            expect(events.at(-1)?.type).toBe("notification.received");
            expect((await service.verify("t1")).valid).toBe(true);
        });
    });

    test("does not record a failure without a session", async () => {
        await service.recordQuietly({
            tenantId: "t1",
            type: "presentation.verified",
            outcome: "failure",
        });
        expect(await service.list("t1", {}, 10)).toEqual([]);
    });

    describe("keyedDigest", () => {
        test("is stable per tenant and value and differs between tenants", async () => {
            const a = await service.keyedDigest("t1", { b: 1, a: "x" });
            expect(a).toMatch(/^hmac-sha-256:[0-9a-f]{64}$/);
            expect(await service.keyedDigest("t1", { a: "x", b: 1 })).toBe(a);
            expect(await service.keyedDigest("t2", { a: "x", b: 1 })).not.toBe(
                a,
            );
            expect(await service.keyedDigest("t1", { a: "y", b: 1 })).not.toBe(
                a,
            );
        });
    });

    test("tenantIds names every tenant with events once", async () => {
        expect(await service.tenantIds()).toEqual([]);
        await append("t2", 2);
        await append("t1", 3);
        await append("a-b", 1);
        expect((await service.tenantIds()).toSorted()).toEqual([
            "a-b",
            "t1",
            "t2",
        ]);
    });

    describe("list", () => {
        test("filters by session and type and pages by sequence", async () => {
            await append("t1", 2, "s1");
            await append("t1", 2, "s2");
            await service.append({ tenantId: "t1", type: "token.issued" });
            expect(
                (await service.list("t1", { sessionId: "s2" }, 10)).map(
                    (event) => event.sequence,
                ),
            ).toEqual([3, 4]);
            expect(
                (await service.list("t1", { type: ["token.issued"] }, 10)).map(
                    (event) => event.sequence,
                ),
            ).toEqual([5]);
            expect(
                (await service.list("t1", { afterSequence: 3 }, 1)).map(
                    (event) => event.sequence,
                ),
            ).toEqual([4]);
        });
    });

    describe("listByDetail", () => {
        const publish = (tenantId: string, statusListId: string) =>
            service.append({
                tenantId,
                type: "status_list.published",
                details: { statusListId, listVersion: 1 },
            });

        test("finds events of one type by a member of their details", async () => {
            await publish("t1", "list-a");
            await publish("t1", "list-b");
            await service.append({
                tenantId: "t1",
                type: "credential.status_changed",
                details: { statusListId: "list-a" },
            });
            await publish("t1", "list-a");
            await publish("t2", "list-a");

            const ofListA = await service.listByDetail(
                "t1",
                {
                    type: "status_list.published",
                    key: "statusListId",
                    value: "list-a",
                },
                10,
            );
            expect(ofListA.map((event) => event.sequence)).toEqual([1, 4]);
            const newestFirst = await service.listByDetail(
                "t1",
                {
                    type: "status_list.published",
                    key: "statusListId",
                    value: "list-a",
                    order: "DESC",
                },
                1,
            );
            expect(newestFirst.map((event) => event.sequence)).toEqual([4]);
            const paged = await service.listByDetail(
                "t1",
                {
                    type: "status_list.published",
                    key: "statusListId",
                    value: "list-a",
                    order: "DESC",
                    beforeSequence: 4,
                },
                10,
            );
            expect(paged.map((event) => event.sequence)).toEqual([1]);
            const later = await service.listByDetail(
                "t1",
                {
                    type: "status_list.published",
                    key: "statusListId",
                    value: "list-a",
                    afterSequence: 1,
                    fromTimestamp: "2000-01-01T00:00:00.000Z",
                },
                10,
            );
            expect(later.map((event) => event.sequence)).toEqual([4]);
            const [fourth] = await service.list("t1", { afterSequence: 3 }, 1);
            const afterFourth = await service.listByDetail(
                "t1",
                {
                    type: "status_list.published",
                    key: "statusListId",
                    value: "list-a",
                    fromTimestamp: new Date(
                        Date.parse(fourth.timestamp) + 1,
                    ).toISOString(),
                },
                10,
            );
            expect(afterFourth).toEqual([]);
        });

        test("refuses a detail key that is not a plain name", async () => {
            await expect(
                service.listByDetail(
                    "t1",
                    {
                        type: "status_list.published",
                        key: "statusListId') OR 1=1 --",
                        value: "x",
                    },
                    10,
                ),
            ).rejects.toThrow("Invalid detail key");
        });
    });
}
