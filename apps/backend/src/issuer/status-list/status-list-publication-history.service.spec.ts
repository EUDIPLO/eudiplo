import { createHash } from "node:crypto";
import { Logger } from "@nestjs/common";
import { DataSource } from "typeorm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { RegisterEventEntity } from "../../event-register/entities/register-event.entity.js";
import { EventRegisterService } from "../../event-register/event-register.service.js";
import type { StatusListPublication } from "./domain/status-list-publication-record.js";
import { StatusListPublicationHistoryService } from "./status-list-publication-history.service.js";

const sha256 = (value: string | Uint8Array) =>
    `sha-256:${createHash("sha256").update(value).digest("hex")}`;

describe("StatusListPublicationHistoryService", () => {
    let db: DataSource;
    let register: EventRegisterService;
    let history: StatusListPublicationHistoryService;

    const publication = (
        listVersion: number,
        overrides: Partial<StatusListPublication> = {},
    ): StatusListPublication => ({
        tenantId: "t1",
        statusListId: "list-1",
        uri: "https://issuer.example/issuers/t1/status-management/status-list/list-1",
        trigger: "status_changed",
        listVersion,
        iat: 1_700_000_000,
        exp: 1_700_000_300,
        ttl: 300,
        jwt: `header.payload-${listVersion}.signature`,
        cwt: Uint8Array.of(1, 2, listVersion),
        ...overrides,
    });

    const statusChanged = (
        listVersion: number | undefined,
        statusListId = "list-1",
    ) =>
        register.append({
            tenantId: "t1",
            type: "credential.status_changed",
            details: {
                statusListId,
                index: 3,
                ...(listVersion !== undefined && { listVersion }),
            },
        });

    beforeEach(async () => {
        db = await new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: [RegisterEventEntity],
            synchronize: true,
        }).initialize();
        register = new EventRegisterService(
            db.getRepository(RegisterEventEntity),
        );
        history = new StatusListPublicationHistoryService(register, register);
    });

    afterEach(async () => {
        await db.destroy();
    });

    test("records the digests of the tokens as served", async () => {
        const published = publication(2, { trigger: "created" });
        await history.record(published);

        const [event] = await register.list(
            "t1",
            { type: ["status_list.published"] },
            10,
        );
        expect(event.details).toEqual({
            statusListId: "list-1",
            uri: published.uri,
            trigger: "created",
            listVersion: 2,
            previousListVersion: null,
            iat: 1_700_000_000,
            exp: 1_700_000_300,
            ttl: 300,
            jwtDigest: sha256(published.jwt),
            cwtDigest: sha256(published.cwt),
            changes: {
                count: 0,
                firstSequence: null,
                lastSequence: null,
                eventIds: [],
            },
        });
    });

    test("lists the changes the tokens include and the previous ones did not", async () => {
        const before = await statusChanged(2);
        await history.record(publication(2));
        const first = await statusChanged(4);
        await statusChanged(5, "list-2");
        // Recorded late: the change produced version 6, after the token below.
        const second = await statusChanged(6);
        const third = await statusChanged(5);
        await statusChanged(undefined);
        await history.record(publication(5));

        const [latest, earlier] = await history.history("t1", "list-1", {
            limit: 10,
        });
        expect(earlier.changes).toEqual({
            count: 1,
            firstSequence: before.sequence,
            lastSequence: before.sequence,
            eventIds: [before.eventId],
        });
        expect(latest.previousListVersion).toBe(2);
        expect(latest.listVersion).toBe(5);
        expect(latest.changes).toEqual({
            count: 2,
            firstSequence: first.sequence,
            lastSequence: third.sequence,
            eventIds: [first.eventId, third.eventId],
        });
        expect(latest.changes.eventIds).not.toContain(second.eventId);
    });

    test("leaves out an event that lacks what a publication records", async () => {
        await history.record(publication(1));
        await register.append({
            tenantId: "t1",
            type: "status_list.published",
            details: { statusListId: "list-1", trigger: "created" },
        });
        const entries = await history.history("t1", "list-1", { limit: 10 });
        expect(entries.map((entry) => entry.listVersion)).toEqual([1]);
        // A full page is filled from older events past the one left out.
        await history.record(publication(3));
        const page = await history.history("t1", "list-1", { limit: 2 });
        expect(page.map((entry) => entry.listVersion)).toEqual([3, 1]);
    });

    test("counts the changes of a publication beyond one batch", async () => {
        const changes = [];
        for (let i = 0; i < 501; i++) changes.push(await statusChanged(2));
        await history.record(publication(2));

        const [entry] = await history.history("t1", "list-1", { limit: 1 });
        expect(entry.changes).toEqual({
            count: 501,
            firstSequence: changes[0].sequence,
            lastSequence: changes[500].sequence,
        });
    });

    test("reads a list's history newest first and pages it", async () => {
        await history.record(publication(1, { trigger: "created" }));
        await history.record(publication(1, { statusListId: "list-2" }));
        await history.record(publication(3));
        await history.record(publication(5, { trigger: "refreshed" }));

        const page = await history.history("t1", "list-1", { limit: 2 });
        expect(page.map((entry) => entry.listVersion)).toEqual([5, 3]);
        expect(page[0]).toMatchObject({
            trigger: "refreshed",
            jwtDigest: sha256(publication(5).jwt),
            cwtDigest: sha256(publication(5).cwt),
            iat: 1_700_000_000,
            exp: 1_700_000_300,
            ttl: 300,
        });
        const next = await history.history("t1", "list-1", {
            limit: 2,
            beforeSequence: page[1].sequence,
        });
        expect(next.map((entry) => entry.trigger)).toEqual(["created"]);
        expect(await history.history("t2", "list-1", { limit: 10 })).toEqual(
            [],
        );
    });

    test("orders concurrent records of one list", async () => {
        await Promise.all([
            history.record(publication(2)),
            history.record(publication(4)),
        ]);
        const [latest] = await history.history("t1", "list-1", { limit: 1 });
        expect(latest.previousListVersion).toBe(2);
    });

    test("reads nothing from the register for a new list", async () => {
        const listByDetail = vi.spyOn(register, "listByDetail");
        await history.record(publication(1, { trigger: "created" }));
        expect(listByDetail).not.toHaveBeenCalled();
    });

    test("searches for the previous publication only from the replaced token's iat on", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
            await history.record(publication(2));
            vi.setSystemTime(new Date("2026-06-01T00:00:00Z"));
            await history.record(
                publication(5, {
                    // The replaced token was signed long after the record
                    // above, so that record is not looked at.
                    previousIssuedAt: Date.parse("2026-05-31T00:00:00Z") / 1000,
                }),
            );
        } finally {
            vi.useRealTimers();
        }
        const [latest] = await history.history("t1", "list-1", { limit: 1 });
        expect(latest.previousListVersion).toBeNull();
    });

    test("logs instead of failing when the register cannot be read, and records the next one", async () => {
        const recordQuietly = vi.fn();
        const listByDetail = vi
            .fn()
            .mockRejectedValueOnce(new Error("database down"))
            .mockResolvedValue([]);
        const failing = new StatusListPublicationHistoryService(
            { listByDetail },
            { recordQuietly } as never,
        );
        const logged = vi
            .spyOn(Logger.prototype, "error")
            .mockImplementation(() => undefined);
        await expect(failing.record(publication(1))).resolves.toBeUndefined();
        expect(logged).toHaveBeenCalledWith(
            expect.stringContaining("database down"),
        );
        expect(recordQuietly).not.toHaveBeenCalled();
        // The next publication of the list is still recorded.
        await failing.record(publication(2));
        expect(recordQuietly).toHaveBeenCalledTimes(1);
    });
});
