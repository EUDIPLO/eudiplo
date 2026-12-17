import "reflect-metadata";
import { DataSource } from "typeorm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ClientEntity } from "../../auth/client/entities/client.entity.js";
import { TenantEntity } from "../../auth/tenant/entities/tenant.entity.js";
import type { SessionData } from "../../session/domain/session-data.js";
import {
    type CredentialStatusChangedEvent,
    MAX_ENTRIES_PER_REQUEST,
    type StatusChangeContext,
} from "./domain/status-change.js";
import { ActiveCredentialSlot } from "./entities/active-credential-slot.entity.js";
import { StatusListEntity } from "./entities/status-list.entity.js";
import { StatusMapping } from "./entities/status-mapping.entity.js";
import { StatusListService } from "./status-list.service.js";

const API_CHANGE: StatusChangeContext = {
    cause: "api",
    actor: { type: "user", id: "alice", display: "web-client" },
    reason: "fraud",
    comment: "Reported by the bank",
    requestId: "req-1",
};

const uri = (list: string) =>
    `https://issuer.example/issuers/tenant-1/status-management/status-list/${list}`;

describe("StatusListService status change recording", () => {
    let dataSource: DataSource;
    let service: StatusListService;
    const sink = { changed: vi.fn() };
    const register = { recordQuietly: vi.fn() };
    const regenerateListTokens = vi.fn();
    let immediateUpdate: boolean;

    const mapping = (
        sessionId: string,
        statusListId: string,
        index: number,
        extra: Partial<StatusMapping> = {},
    ) => ({
        tenantId: "tenant-1",
        sessionId,
        statusListId,
        index,
        list: uri(statusListId),
        credentialConfigurationId: "pid",
        ...extra,
    });

    const elementsOf = async (id: string) =>
        (
            await dataSource
                .getRepository(StatusListEntity)
                .findOneByOrFail({ id, tenantId: "tenant-1" })
        ).elements;

    const events = (): CredentialStatusChangedEvent[] =>
        sink.changed.mock.calls.flatMap(([batch]) => batch);

    beforeEach(async () => {
        sink.changed.mockReset().mockResolvedValue(undefined);
        register.recordQuietly.mockReset().mockResolvedValue(undefined);
        regenerateListTokens.mockReset().mockResolvedValue(undefined);
        immediateUpdate = false;
        dataSource = new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: [
                ClientEntity,
                TenantEntity,
                StatusListEntity,
                StatusMapping,
                ActiveCredentialSlot,
            ],
            synchronize: true,
        });
        await dataSource.initialize();
        service = new StatusListService(
            {
                publicUrl: "https://issuer.example",
                statusCapacity: 4,
                statusBits: 2,
                statusChangeReasons: ["fraud", "other"],
                reconcileOnStartup: false,
            },
            {} as never,
            {} as never,
            dataSource,
            dataSource.getRepository(StatusMapping),
            dataSource.getRepository(StatusListEntity),
            dataSource.getRepository(TenantEntity),
            {} as never,
            {
                getEffectiveConfig: vi.fn(async () => ({ immediateUpdate })),
            } as never,
            { register: vi.fn() } as never,
            dataSource.getRepository(ActiveCredentialSlot),
            {} as never,
            {} as never,
            sink,
            register as never,
        );
        Object.assign(service as object, { regenerateListTokens });
        await dataSource.getRepository(TenantEntity).save({
            id: "tenant-1",
            name: "Tenant 1",
            status: "active",
        });
        await dataSource.getRepository(StatusListEntity).save([
            {
                id: "list-1",
                tenantId: "tenant-1",
                credentialConfigurationId: null,
                elements: [0, 0, 0, 0],
                stack: [],
                allocationOrder: [3],
                freeCount: 1,
                bits: 2,
            },
            {
                id: "list-2",
                tenantId: "tenant-1",
                credentialConfigurationId: null,
                elements: [0, 0],
                stack: [],
                allocationOrder: [],
                freeCount: 0,
                bits: 2,
            },
        ]);
    });

    afterEach(async () => {
        await dataSource.destroy();
    });

    test("stores reason, comment, cause and requester and returns them with the status", async () => {
        await dataSource
            .getRepository(StatusMapping)
            .insert([mapping("x", "list-1", 0), mapping("y", "list-1", 1)]);

        await service.updateStatus(
            { sessionId: "x", status: 1 },
            "tenant-1",
            undefined,
            API_CHANGE,
        );

        const [status] = await service.getSessionStatus("tenant-1", "x");
        expect(status).toMatchObject({
            status: 1,
            cause: "api",
            reason: "fraud",
            comment: "Reported by the bank",
            changedBy: { type: "user", id: "alice", display: "web-client" },
        });
        // The other session's entry is untouched.
        const [other] = await service.getSessionStatus("tenant-1", "y");
        expect(other).not.toHaveProperty("cause");
        expect(other).not.toHaveProperty("reason");
    });

    test("reports one event per session and configuration with the previous status", async () => {
        await dataSource.getRepository(StatusMapping).insert([
            mapping("x", "list-1", 0, { reference: "order-1" }),
            mapping("x", "list-1", 1, { reference: "order-1" }),
            mapping("x", "list-2", 0, {
                reference: "order-1",
                credentialConfigurationId: "mdl",
            }),
        ]);
        await dataSource
            .getRepository(StatusListEntity)
            .update(
                { id: "list-1", tenantId: "tenant-1" },
                { elements: [2, 0, 0, 0] },
            );

        await service.updateStatus(
            { sessionId: "x", status: 1 },
            "tenant-1",
            undefined,
            API_CHANGE,
        );

        expect(events()).toHaveLength(2);
        const pid = events().find((e) => e.credentialConfigurationId === "pid");
        expect(pid).toMatchObject({
            tenantId: "tenant-1",
            sessionId: "x",
            reference: "order-1",
            status: 1,
            context: API_CHANGE,
            entries: [
                {
                    statusListId: "list-1",
                    index: 0,
                    uri: uri("list-1"),
                    previousStatus: 2,
                },
                {
                    statusListId: "list-1",
                    index: 1,
                    uri: uri("list-1"),
                    previousStatus: 0,
                },
            ],
        });
        // The tenant publishes on the next fetch, not on the update.
        expect(pid?.publishedAt).toBeUndefined();
        expect(pid?.changedAt).toBeInstanceOf(Date);
    });

    test("states when the change was published on a tenant that publishes every update", async () => {
        immediateUpdate = true;
        await dataSource
            .getRepository(StatusMapping)
            .insert([mapping("x", "list-1", 0)]);

        await service.updateStatus(
            { sessionId: "x", status: 1 },
            "tenant-1",
            undefined,
            API_CHANGE,
        );

        expect(regenerateListTokens).toHaveBeenCalledWith(
            "tenant-1",
            "list-1",
            "status_changed",
        );
        expect(events()[0]?.publishedAt).toBeInstanceOf(Date);
    });

    test("records every changed entry once in the event register, with cause and reason", async () => {
        await dataSource
            .getRepository(StatusMapping)
            .insert([
                mapping("x", "list-1", 0, { reference: "order-1" }),
                mapping("x", "list-1", 1, { reference: "order-1" }),
            ]);

        await service.updateStatus(
            { sessionId: "x", status: 1 },
            "tenant-1",
            undefined,
            API_CHANGE,
        );

        expect(register.recordQuietly).toHaveBeenCalledTimes(2);
        expect(register.recordQuietly).toHaveBeenCalledWith({
            tenantId: "tenant-1",
            sessionId: "x",
            reference: "order-1",
            type: "credential.status_changed",
            details: expect.objectContaining({
                statusListId: "list-1",
                listVersion: 2,
                index: 0,
                previousStatus: 0,
                status: 1,
                cause: "api",
                reason: "fraud",
            }),
        });
        // The comment and the requester stay in the audit log.
        expect(JSON.stringify(register.recordQuietly.mock.calls)).not.toContain(
            "Reported by the bank",
        );
    });

    test("records the list version a bulk revocation produced on each change", async () => {
        await dataSource
            .getRepository(StatusMapping)
            .insert([mapping("x", "list-1", 0), mapping("y", "list-1", 2)]);
        const before = await dataSource
            .getRepository(StatusListEntity)
            .findOneByOrFail({ id: "list-1", tenantId: "tenant-1" });

        await service.revokeListEntries(
            "tenant-1",
            "list-1",
            [0, 2],
            API_CHANGE,
        );

        const recorded = register.recordQuietly.mock.calls.map(
            ([event]) => event.details,
        );
        expect(recorded).toEqual([
            expect.objectContaining({
                index: 0,
                listVersion: before.version + 1,
            }),
            expect.objectContaining({
                index: 2,
                listVersion: before.version + 1,
            }),
        ]);
        const after = await dataSource
            .getRepository(StatusListEntity)
            .findOneByOrFail({ id: "list-1", tenantId: "tenant-1" });
        expect(after.version).toBe(before.version + 1);
    });

    test("reports nothing for entries that had the requested status already", async () => {
        await dataSource
            .getRepository(StatusMapping)
            .insert([mapping("x", "list-1", 0)]);
        await dataSource
            .getRepository(StatusListEntity)
            .update(
                { id: "list-1", tenantId: "tenant-1" },
                { elements: [1, 0, 0, 0] },
            );

        const result = await service.updateStatus(
            { sessionId: "x", status: 1 },
            "tenant-1",
            undefined,
            API_CHANGE,
        );

        expect(result).toEqual({ entries: 1, changed: 0, sessionIds: ["x"] });
        expect(sink.changed).not.toHaveBeenCalled();
    });

    test("keeps the change when its report fails", async () => {
        sink.changed.mockRejectedValue(new Error("audit log down"));
        await dataSource
            .getRepository(StatusMapping)
            .insert([mapping("x", "list-1", 0)]);

        await service.updateStatus(
            { sessionId: "x", status: 1 },
            "tenant-1",
            undefined,
            API_CHANGE,
        );

        expect(await elementsOf("list-1")).toEqual([1, 0, 0, 0]);
    });

    test("records automatic changes as system changes with their cause", async () => {
        await dataSource
            .getRepository(StatusMapping)
            .insert([mapping("x", "list-1", 0), mapping("y", "list-1", 1)]);

        await service.revokeEntries("tenant-1", [
            { statusListId: "list-1", index: 0 },
        ]);
        await service.revokeCredentialConfigurationEntries("tenant-1", "pid");

        expect(
            events().map((e) => [
                e.sessionId,
                e.context.cause,
                e.context.reason,
            ]),
        ).toEqual([
            ["x", "wallet_unit_revoked", "wallet_revoked"],
            ["y", "disclosure_policy_changed", "policy_non_compliance"],
        ]);
        expect(events()[0]?.context.actor).toEqual({ type: "system" });
        const [status] = await service.getSessionStatus("tenant-1", "y");
        expect(status).toMatchObject({
            cause: "disclosure_policy_changed",
            changedBy: { type: "system" },
        });
    });

    test("reports the entries written before a later entry failed", async () => {
        await dataSource
            .getRepository(StatusMapping)
            .insert([mapping("x", "list-1", 0), mapping("x", "list-2", 0)]);
        const write = (
            service as unknown as { setEntry: (...a: unknown[]) => unknown }
        ).setEntry.bind(service);
        let calls = 0;
        Object.assign(service as object, {
            setEntry: (...args: unknown[]) => {
                calls++;
                if (calls === 2) throw new Error("database gone");
                return write(...args);
            },
        });

        await expect(
            service.updateStatus(
                { sessionId: "x", status: 1 },
                "tenant-1",
                undefined,
                API_CHANGE,
            ),
        ).rejects.toThrow("database gone");

        expect(events()).toHaveLength(1);
        expect(events()[0]?.entries).toEqual([
            expect.objectContaining({ statusListId: "list-1", index: 0 }),
        ]);
    });

    test("records a credential replaced by a newer one as an active_credentials change", async () => {
        await dataSource
            .getRepository(StatusMapping)
            .insert([mapping("old", "list-1", 0, { issuanceSetId: "set-1" })]);

        await (
            service as unknown as {
                revokeIssuanceSet: (
                    tenantId: string,
                    configurationId: string,
                    setId: string,
                ) => Promise<void>;
            }
        ).revokeIssuanceSet("tenant-1", "pid", "set-1");

        const [status] = await service.getSessionStatus("tenant-1", "old");
        expect(status).toMatchObject({
            status: 1,
            cause: "active_credentials",
            reason: "other",
            changedBy: { type: "system" },
        });
    });

    test("refuses a reason that is not configured", () => {
        expect(() => service.assertStatusChangeReason("fraud")).not.toThrow();
        expect(() => service.assertStatusChangeReason(undefined)).not.toThrow();
        expect(() => service.assertStatusChangeReason("bored")).toThrow(
            /Unknown reason "bored"/,
        );
    });

    describe("by reference", () => {
        test("finds entries by their recorded reference and by the sessions that still exist", async () => {
            await dataSource.getRepository(StatusMapping).insert([
                // Session deleted, reference recorded at issuance.
                mapping("deleted", "list-1", 0, { reference: "order-1" }),
                // Issued before the reference was recorded.
                mapping("legacy", "list-1", 1),
                mapping("other", "list-1", 2, { reference: "order-2" }),
            ]);

            const result = await service.updateStatusByReference(
                { reference: "order-1", status: 1 },
                ["legacy"],
                "tenant-1",
                undefined,
                API_CHANGE,
            );

            expect(result).toEqual({
                entries: 2,
                changed: 2,
                sessionIds: ["deleted", "legacy"],
            });
            expect(await elementsOf("list-1")).toEqual([1, 1, 0, 0]);
        });

        test("changes nothing when an entry is outside the client's limit", async () => {
            await dataSource.getRepository(StatusMapping).insert([
                mapping("a", "list-1", 0, { reference: "order-1" }),
                mapping("b", "list-1", 1, {
                    reference: "order-1",
                    credentialConfigurationId: "mdl",
                }),
            ]);

            await expect(
                service.updateStatusByReference(
                    { reference: "order-1", status: 1 },
                    [],
                    "tenant-1",
                    ["pid"],
                    API_CHANGE,
                ),
            ).rejects.toThrow("No status mapping found");
            expect(await elementsOf("list-1")).toEqual([0, 0, 0, 0]);
        });

        test("refuses more sessions than one request changes, changing nothing", async () => {
            await dataSource
                .getRepository(StatusMapping)
                .insert([mapping("legacy-0", "list-1", 0)]);
            const sessions = Array.from(
                { length: MAX_ENTRIES_PER_REQUEST + 1 },
                (_, i) => `legacy-${i}`,
            );

            await expect(
                service.updateStatusByReference(
                    { reference: "big", status: 1 },
                    sessions,
                    "tenant-1",
                    undefined,
                    API_CHANGE,
                ),
            ).rejects.toThrow(/bulk revocation/);
            expect(await elementsOf("list-1")).toEqual([0, 0, 0, 0]);
        });

        test("refuses more entries than one request changes", async () => {
            const lists = dataSource.getRepository(StatusListEntity);
            await lists.update(
                { id: "list-1", tenantId: "tenant-1" },
                {
                    elements: new Array(MAX_ENTRIES_PER_REQUEST + 1).fill(0),
                    stack: [],
                    allocationOrder: [],
                    freeCount: 0,
                },
            );
            await dataSource.getRepository(StatusMapping).insert(
                Array.from({ length: MAX_ENTRIES_PER_REQUEST + 1 }, (_, i) =>
                    mapping(`s-${i}`, "list-1", i, {
                        reference: "big",
                    }),
                ),
            );

            await expect(
                service.updateStatusByReference(
                    { reference: "big", status: 1 },
                    [],
                    "tenant-1",
                    undefined,
                    API_CHANGE,
                ),
            ).rejects.toThrow(/bulk revocation/);
        });
    });

    test("records the reference, the signing key chain and the issuance time of a new entry", async () => {
        const before = Date.now();
        await service.createEntry(
            {
                id: "session-1",
                tenantId: "tenant-1",
                reference: "order-1",
            } as SessionData,
            "pid",
            undefined,
            undefined,
            undefined,
            undefined,
            "key-chain-1",
        );

        const entry = await dataSource
            .getRepository(StatusMapping)
            .findOneByOrFail({ tenantId: "tenant-1", sessionId: "session-1" });
        expect(entry).toMatchObject({
            reference: "order-1",
            keyChainId: "key-chain-1",
        });
        expect(entry.issuedAt?.getTime()).toBeGreaterThanOrEqual(before);
    });
});
