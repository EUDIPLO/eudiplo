import "reflect-metadata";
import { DataSource } from "typeorm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ClientEntity } from "../../auth/client/entities/client.entity.js";
import { TenantEntity } from "../../auth/tenant/entities/tenant.entity.js";
import { RegisterEventEntity } from "../../event-register/entities/register-event.entity.js";
import { EventRegisterService } from "../../event-register/event-register.service.js";
import { freeStatusIndexes } from "./domain/free-status-indexes.js";
import type { StatusChangeContext } from "./domain/status-change.js";
import { ActiveCredentialSlot } from "./entities/active-credential-slot.entity.js";
import { StatusListEntity } from "./entities/status-list.entity.js";
import { StatusMapping } from "./entities/status-mapping.entity.js";
import { StatusListService } from "./status-list.service.js";
import { StatusListReconcileService } from "./status-list-reconcile.service.js";

const TENANT = "tenant-1";
const REVOKE: StatusChangeContext = {
    cause: "api",
    actor: { type: "user", id: "alice" },
    reason: "fraud",
};
const SYSTEM = { type: "system" as const };
const uri = (list: string) =>
    `https://issuer.example/issuers/${TENANT}/status-management/status-list/${list}`;

describe("StatusListReconcileService", () => {
    let dataSource: DataSource;
    let statusLists: StatusListService;
    let register: EventRegisterService;
    let reconcile: StatusListReconcileService;
    const regenerateListTokens = vi.fn();
    let settings: {
        publicUrl: string;
        statusCapacity: number;
        statusBits: 2;
        statusChangeReasons: string[];
        reconcileOnStartup: boolean;
    };
    const sink = { changed: vi.fn() };
    const auditLog = { recordSafely: vi.fn() };

    const list = () =>
        dataSource
            .getRepository(StatusListEntity)
            .findOneByOrFail({ id: "list-1", tenantId: TENANT });

    /** What a restore of a backup taken before the revocation does. */
    const restore = (elements: number[], free: number[]) =>
        dataSource.getRepository(StatusListEntity).update(
            { id: "list-1", tenantId: TENANT },
            {
                elements,
                stack: [],
                allocationOrder: free,
                freeCount: free.length,
            },
        );

    const eventsOfType = async (type: string) =>
        (await register.list(TENANT, {}, 100)).filter((e) => e.type === type);

    beforeEach(async () => {
        regenerateListTokens.mockReset().mockResolvedValue(undefined);
        sink.changed.mockReset().mockResolvedValue(undefined);
        auditLog.recordSafely.mockReset().mockResolvedValue(undefined);
        dataSource = new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: [
                ClientEntity,
                TenantEntity,
                StatusListEntity,
                StatusMapping,
                ActiveCredentialSlot,
                RegisterEventEntity,
            ],
            synchronize: true,
        });
        await dataSource.initialize();
        register = new EventRegisterService(
            dataSource.getRepository(RegisterEventEntity),
        );
        settings = {
            publicUrl: "https://issuer.example",
            statusCapacity: 4,
            statusBits: 2 as const,
            statusChangeReasons: ["fraud", "other"],
            reconcileOnStartup: true,
        };
        statusLists = new StatusListService(
            settings,
            {} as never,
            {} as never,
            dataSource,
            dataSource.getRepository(StatusMapping),
            dataSource.getRepository(StatusListEntity),
            dataSource.getRepository(TenantEntity),
            {} as never,
            {
                getEffectiveConfig: vi.fn(async () => ({
                    immediateUpdate: false,
                })),
            } as never,
            { register: vi.fn() } as never,
            dataSource.getRepository(ActiveCredentialSlot),
            {} as never,
            {} as never,
            sink,
            register,
        );
        Object.assign(statusLists as object, { regenerateListTokens });
        reconcile = new StatusListReconcileService(
            statusLists,
            register,
            register,
            auditLog as never,
            dataSource.getRepository(TenantEntity),
            settings,
        );
        await dataSource.getRepository(TenantEntity).save({
            id: TENANT,
            name: "Tenant 1",
            status: "active",
        });
        await dataSource.getRepository(StatusListEntity).save({
            id: "list-1",
            tenantId: TENANT,
            credentialConfigurationId: null,
            elements: [0, 0, 0, 0],
            stack: [],
            allocationOrder: [3],
            freeCount: 1,
            bits: 2,
        });
        await dataSource.getRepository(StatusMapping).insert(
            [0, 1, 2].map((index) => ({
                tenantId: TENANT,
                sessionId: `s${index}`,
                statusListId: "list-1",
                index,
                list: uri("list-1"),
                credentialConfigurationId: "pid",
            })),
        );
    });

    afterEach(async () => {
        await dataSource.destroy();
    });

    test("revokes again what a restore undid, publishes and records it", async () => {
        await statusLists.updateStatus(
            { sessionId: "s0", status: 1 },
            TENANT,
            undefined,
            REVOKE,
        );
        await restore([0, 0, 0, 0], [3]);
        sink.changed.mockClear();

        const report = await reconcile.reconcile(TENANT, { actor: SYSTEM });

        expect((await list()).elements).toEqual([1, 0, 0, 0]);
        expect(regenerateListTokens).toHaveBeenCalledWith(
            TENANT,
            "list-1",
            "status_changed",
        );
        expect(report.reapplied).toBe(1);
        expect(report.lists[0]).toMatchObject({
            statusListId: "list-1",
            reapplied: [
                { index: 0, previousStatus: 0, status: 1, sequence: 1 },
            ],
            published: true,
        });
        expect(report.registerBehind).toEqual([]);
        // The status entry names the cause and keeps the original reason.
        const [status] = await statusLists.getSessionStatus(TENANT, "s0");
        expect(status).toMatchObject({
            status: 1,
            cause: "reconcile",
            reason: "fraud",
        });
        const [reconciled] = await eventsOfType("status_list.reconciled");
        expect(reconciled.details).toMatchObject({
            statusListId: "list-1",
            reapplied: [{ index: 0, status: 1, sequence: 1 }],
            published: true,
        });
        expect(auditLog.recordSafely).toHaveBeenCalledWith(
            expect.objectContaining({
                tenantId: TENANT,
                actionType: "status_list_reconciled",
                actor: SYSTEM,
            }),
        );
        expect(sink.changed).toHaveBeenCalledWith([
            expect.objectContaining({
                sessionId: "s0",
                status: 1,
                context: expect.objectContaining({ cause: "reconcile" }),
            }),
        ]);
    });

    test("a second run changes nothing and reports no missing register events", async () => {
        await statusLists.updateStatus(
            { sessionId: "s0", status: 1 },
            TENANT,
            undefined,
            REVOKE,
        );
        await restore([0, 0, 0, 0], [3]);
        await reconcile.reconcile(TENANT, { actor: SYSTEM });
        regenerateListTokens.mockClear();

        const report = await reconcile.reconcile(TENANT, { actor: SYSTEM });

        expect(report.lists).toEqual([]);
        expect(report.registerBehind).toEqual([]);
        expect(regenerateListTokens).not.toHaveBeenCalled();
        expect(await eventsOfType("status_list.reconciled")).toHaveLength(1);
    });

    test("dry run reports without changing the list", async () => {
        await statusLists.updateStatus(
            { sessionId: "s1", status: 2 },
            TENANT,
            undefined,
            REVOKE,
        );
        await restore([0, 0, 0, 0], [3]);

        const report = await reconcile.reconcile(TENANT, {
            actor: SYSTEM,
            dryRun: true,
        });

        expect(report.dryRun).toBe(true);
        expect(report.lists[0].reapplied).toEqual([
            {
                index: 1,
                previousStatus: 0,
                status: 2,
                sequence: 1,
                source: "register",
            },
        ]);
        expect((await list()).elements).toEqual([0, 0, 0, 0]);
        expect(await eventsOfType("status_list.reconciled")).toEqual([]);
        expect(auditLog.recordSafely).not.toHaveBeenCalled();
    });

    test("never reinstates: a suspension lifted after the backup stays", async () => {
        await statusLists.updateStatus(
            { sessionId: "s2", status: 2 },
            TENANT,
            undefined,
            REVOKE,
        );
        await statusLists.updateStatus(
            { sessionId: "s2", status: 0 },
            TENANT,
            undefined,
            REVOKE,
        );
        // Restored to the time between suspension and reinstatement.
        await restore([0, 0, 2, 0], [3]);

        const report = await reconcile.reconcile(TENANT, { actor: SYSTEM });

        expect((await list()).elements).toEqual([0, 0, 2, 0]);
        expect(report.lists[0]).toMatchObject({
            reapplied: [],
            kept: [{ index: 2, listStatus: 2, registerStatus: 0 }],
        });
        expect(regenerateListTokens).not.toHaveBeenCalled();
    });

    test("keeps handed-out indexes out of the free entries when it reserves one", async () => {
        // Index 3 is free in the backup; 1 was handed out and stays in the
        // stored order behind the free ones.
        await dataSource
            .getRepository(StatusListEntity)
            .update(
                { id: "list-1", tenantId: TENANT },
                { stack: [], allocationOrder: [2, 3, 1], freeCount: 2 },
            );
        await register.record({
            tenantId: TENANT,
            type: "credential.prepared",
            details: {
                credentialConfigurationId: "pid",
                statusList: {
                    uri: `https://issuer.example/issuers/${TENANT}/status-management/status-list/list-1`,
                    index: 3,
                },
            },
        });
        await register.record({
            tenantId: TENANT,
            type: "credential.prepared",
            details: {
                credentialConfigurationId: "pid",
                statusList: {
                    uri: `https://issuer.example/issuers/${TENANT}/status-management/status-list/list-1`,
                    index: 1,
                },
            },
        });

        const report = await reconcile.reconcile(TENANT, { actor: SYSTEM });

        // Only index 3 was free; 1 is not reported and not offered again.
        expect(report.lists[0]).toMatchObject({ reserved: 1 });
        const stored = await list();
        expect(freeStatusIndexes(stored)).toEqual([2]);
        expect(stored.allocationOrder).toEqual([2]);
        expect(stored.stack).toEqual([]);
    });

    test("takes over a list of an earlier release when it reserves one of its indexes", async () => {
        // That release keeps the free indexes in `stack`; left there, one
        // of its instances could hand out the index reserved here.
        await dataSource
            .getRepository(StatusListEntity)
            .update(
                { id: "list-1", tenantId: TENANT },
                { stack: [2, 3], allocationOrder: null, freeCount: null },
            );
        await register.record({
            tenantId: TENANT,
            type: "credential.prepared",
            details: {
                credentialConfigurationId: "pid",
                statusList: {
                    uri: `https://issuer.example/issuers/${TENANT}/status-management/status-list/list-1`,
                    index: 3,
                },
            },
        });

        const report = await reconcile.reconcile(TENANT, { actor: SYSTEM });

        expect(report.lists[0]).toMatchObject({ reserved: 1 });
        const stored = await list();
        expect(stored.stack).toEqual([]);
        expect(stored.allocationOrder).toEqual([2]);
        expect(stored.freeCount).toBe(1);
    });

    test("takes indexes of credentials issued after the backup off the free entries", async () => {
        await register.record({
            tenantId: TENANT,
            type: "credential.prepared",
            details: {
                credentialConfigurationId: "pid",
                // Another PUBLIC_URL than today's: matched by list ID.
                statusList: {
                    uri: `https://old.example/issuers/${TENANT}/status-management/status-list/list-1`,
                    index: 3,
                },
            },
        });

        const report = await reconcile.reconcile(TENANT, { actor: SYSTEM });

        expect(freeStatusIndexes(await list())).toEqual([]);
        expect(report.lists[0]).toMatchObject({
            reserved: 1,
            published: false,
        });
        expect(regenerateListTokens).not.toHaveBeenCalled();
        const [reconciled] = await eventsOfType("status_list.reconciled");
        expect(reconciled.details).toMatchObject({
            reapplied: [],
            reserved: 1,
        });
    });

    test("reports a register restored with the database", async () => {
        const head = await register.head(TENANT);
        expect(head).toBeUndefined();

        const report = await reconcile.reconcile(TENANT, {
            actor: SYSTEM,
            dryRun: true,
            expectedHead: { sequence: 5, hash: "a".repeat(64) },
        });

        expect(report.registerBehind.map((f) => f.reason)).toEqual([
            "expected_head_missing",
        ]);
    });

    test("reports an expected head with another hash", async () => {
        await statusLists.updateStatus(
            { sessionId: "s0", status: 1 },
            TENANT,
            undefined,
            REVOKE,
        );

        const report = await reconcile.reconcile(TENANT, {
            actor: SYSTEM,
            dryRun: true,
            expectedHead: { sequence: 1, hash: "b".repeat(64) },
        });

        expect(report.registerBehind.map((f) => f.reason)).toEqual([
            "expected_head_mismatch",
        ]);
    });

    test("reports status changes newer than the register", async () => {
        await register.record({ tenantId: TENANT, type: "offer.created" });
        await dataSource
            .getRepository(StatusMapping)
            .update(
                { tenantId: TENANT, index: 0 },
                { statusUpdatedAt: new Date(Date.now() + 1000) },
            );

        const report = await reconcile.reconcile(TENANT, {
            actor: SYSTEM,
            dryRun: true,
        });

        expect(report.registerBehind.map((f) => f.reason)).toEqual([
            "status_changes_not_in_register",
        ]);
    });

    test("does not report status changes made before the register's first event", async () => {
        await dataSource
            .getRepository(StatusMapping)
            .update(
                { tenantId: TENANT, index: 0 },
                { statusUpdatedAt: new Date("2026-01-01T00:00:00Z") },
            );
        await register.record({ tenantId: TENANT, type: "offer.created" });

        const report = await reconcile.reconcile(TENANT, {
            actor: SYSTEM,
            dryRun: true,
        });

        expect(report.registerBehind).toEqual([]);
    });

    test("ignores events of an earlier list with the same ID", async () => {
        await statusLists.updateStatus(
            { sessionId: "s0", status: 1 },
            TENANT,
            undefined,
            REVOKE,
        );
        await register.record({
            tenantId: TENANT,
            type: "credential.prepared",
            details: { statusList: { uri: uri("list-1"), index: 3 } },
        });
        // Deleted and created again from configuration, later.
        await restore([0, 0, 0, 0], [3]);
        await dataSource
            .getRepository(StatusListEntity)
            .update(
                { id: "list-1", tenantId: TENANT },
                { createdAt: new Date(Date.now() + 5000) },
            );

        const report = await reconcile.reconcile(TENANT, { actor: SYSTEM });

        expect(report.lists).toEqual([]);
        expect((await list()).elements).toEqual([0, 0, 0, 0]);
    });

    test("does not apply a stale plan: a revoked entry is not suspended", async () => {
        await restore([1, 0, 0, 0], [3]);

        const result = await statusLists.reconcileListEntries(
            TENANT,
            "list-1",
            {
                reapply: [
                    {
                        index: 0,
                        listStatus: 0,
                        status: 2,
                        sequence: 1,
                        source: "register",
                    },
                ],
                reserve: [],
            },
            SYSTEM,
        );

        expect(result).toEqual({ applied: [], reserved: [], published: false });
        expect((await list()).elements).toEqual([1, 0, 0, 0]);
        expect(regenerateListTokens).not.toHaveBeenCalled();
        expect(sink.changed).not.toHaveBeenCalled();
    });

    test("reserves indexes of credentials issued according to an export", async () => {
        const report = await reconcile.reconcile(TENANT, {
            actor: SYSTEM,
            exportedIssued: [
                {
                    uri: uri("list-1"),
                    index: 3,
                    timestamp: new Date(Date.now() + 1000).toISOString(),
                },
                // Of another tenant: ignored.
                {
                    uri: "https://issuer.example/issuers/other/status-management/status-list/list-1",
                    index: 2,
                    timestamp: new Date().toISOString(),
                },
            ],
        });

        expect(report.lists[0]).toMatchObject({ reserved: 1 });
        expect(freeStatusIndexes(await list())).toEqual([]);
    });

    test("drops an exported reason the instance does not accept", async () => {
        await reconcile.reconcile(TENANT, {
            actor: SYSTEM,
            exportedChanges: [
                {
                    statusListId: "list-1",
                    index: 0,
                    status: 1,
                    sequence: 9,
                    timestamp: new Date(Date.now() + 1000).toISOString(),
                    reason: "made_up",
                },
            ],
        });

        const [status] = await statusLists.getSessionStatus(TENANT, "s0");
        expect(status).toMatchObject({ status: 1, cause: "reconcile" });
        expect(status).not.toHaveProperty("reason");
    });

    test("re-applies a revocation from an export when the register was restored too", async () => {
        const report = await reconcile.reconcile(TENANT, {
            actor: SYSTEM,
            exportedChanges: [
                {
                    statusListId: "list-1",
                    index: 1,
                    status: 1,
                    sequence: 42,
                    timestamp: new Date(Date.now() + 1000).toISOString(),
                    reason: "fraud",
                },
            ],
        });

        expect((await list()).elements).toEqual([0, 1, 0, 0]);
        expect(report.lists[0].reapplied).toEqual([
            {
                index: 1,
                previousStatus: 0,
                status: 1,
                sequence: 42,
                source: "export",
            },
        ]);
        const [status] = await statusLists.getSessionStatus(TENANT, "s1");
        expect(status).toMatchObject({ cause: "reconcile", reason: "fraud" });
    });

    test("an exported change older than the register's event of the entry is ignored", async () => {
        await statusLists.updateStatus(
            { sessionId: "s2", status: 2 },
            TENANT,
            undefined,
            REVOKE,
        );
        await statusLists.updateStatus(
            { sessionId: "s2", status: 0 },
            TENANT,
            undefined,
            REVOKE,
        );

        const report = await reconcile.reconcile(TENANT, {
            actor: SYSTEM,
            dryRun: true,
            exportedChanges: [
                {
                    statusListId: "list-1",
                    index: 2,
                    status: 2,
                    sequence: 1,
                    timestamp: "2020-01-01T00:00:00.000Z",
                },
            ],
        });

        expect(report.lists).toEqual([]);
    });

    test("a change re-applied from an export survives a second restore", async () => {
        await reconcile.reconcile(TENANT, {
            actor: SYSTEM,
            exportedChanges: [
                {
                    statusListId: "list-1",
                    index: 1,
                    status: 1,
                    sequence: 42,
                    timestamp: new Date(Date.now() + 1000).toISOString(),
                },
            ],
        });
        const [recorded] = await eventsOfType("credential.status_changed");
        expect(recorded.details).toMatchObject({
            index: 1,
            status: 1,
            cause: "reconcile",
        });

        await restore([0, 0, 0, 0], [3]);
        await reconcile.reconcile(TENANT, { actor: SYSTEM });

        expect((await list()).elements[1]).toBe(1);
    });

    test("keeps each re-applied change's reason", async () => {
        await statusLists.updateStatus(
            { sessionId: "s0", status: 1 },
            TENANT,
            undefined,
            REVOKE,
        );
        await statusLists.updateStatus(
            { sessionId: "s1", status: 2 },
            TENANT,
            undefined,
            { ...REVOKE, reason: "other" },
        );
        await restore([0, 0, 0, 0], [3]);
        sink.changed.mockClear();

        await reconcile.reconcile(TENANT, { actor: SYSTEM });

        expect(sink.changed).toHaveBeenCalledTimes(2);
        const [s0] = await statusLists.getSessionStatus(TENANT, "s0");
        const [s1] = await statusLists.getSessionStatus(TENANT, "s1");
        expect(s0).toMatchObject({ status: 1, reason: "fraud" });
        expect(s1).toMatchObject({ status: 2, reason: "other" });
    });

    test("a newer exported change replaces the register's event of the entry", async () => {
        await statusLists.updateStatus(
            { sessionId: "s2", status: 2 },
            TENANT,
            undefined,
            REVOKE,
        );
        await restore([0, 0, 0, 0], [3]);

        const report = await reconcile.reconcile(TENANT, {
            actor: SYSTEM,
            dryRun: true,
            exportedChanges: [
                {
                    statusListId: "list-1",
                    index: 2,
                    status: 1,
                    sequence: 50,
                    timestamp: new Date(Date.now() + 1000).toISOString(),
                },
            ],
        });

        expect(report.lists[0].reapplied).toEqual([
            expect.objectContaining({ index: 2, status: 1, source: "export" }),
        ]);
    });

    test("ignores failed and malformed status change events", async () => {
        await register.record({
            tenantId: TENANT,
            type: "credential.status_changed",
            outcome: "failure",
            sessionId: "s0",
            details: { statusListId: "list-1", index: 0, status: 1 },
        });
        await register.record({
            tenantId: TENANT,
            type: "credential.status_changed",
            details: { statusListId: "list-1", index: "1", status: 1 },
        });

        const report = await reconcile.reconcile(TENANT, {
            actor: SYSTEM,
            dryRun: true,
        });

        expect(report.lists).toEqual([]);
    });

    test("reports a stored token newer than the register's last publication of it", async () => {
        const jwtWithIat = (iat: number) =>
            `e30.${Buffer.from(JSON.stringify({ iat })).toString("base64url")}.sig`;
        await register.record({
            tenantId: TENANT,
            type: "status_list.published",
            details: { statusListId: "list-1", iat: 1000 },
        });
        await dataSource
            .getRepository(StatusListEntity)
            .update(
                { id: "list-1", tenantId: TENANT },
                { jwt: jwtWithIat(1000) },
            );

        const recorded = await reconcile.reconcile(TENANT, {
            actor: SYSTEM,
            dryRun: true,
        });
        expect(recorded.registerBehind).toEqual([]);

        await dataSource
            .getRepository(StatusListEntity)
            .update(
                { id: "list-1", tenantId: TENANT },
                { jwt: jwtWithIat(2000) },
            );
        const behind = await reconcile.reconcile(TENANT, {
            actor: SYSTEM,
            dryRun: true,
        });
        expect(behind.registerBehind.map((f) => f.reason)).toEqual([
            "published_token_not_in_register",
        ]);
    });

    test("reports lists the register names that are not stored", async () => {
        await register.record({
            tenantId: TENANT,
            type: "credential.status_changed",
            details: { statusListId: "gone", index: 0, status: 1 },
        });

        const report = await reconcile.reconcile(TENANT, {
            actor: SYSTEM,
            dryRun: true,
        });

        expect(report.missingLists).toEqual(["gone"]);
    });

    test("runs for every tenant at startup and goes on after a failure", async () => {
        await dataSource.getRepository(TenantEntity).save({
            id: "tenant-0",
            name: "Tenant 0",
            status: "active",
        });
        await statusLists.updateStatus(
            { sessionId: "s0", status: 1 },
            TENANT,
            undefined,
            REVOKE,
        );
        await restore([0, 0, 0, 0], [3]);
        const original = reconcile.reconcile.bind(reconcile);
        const spy = vi
            .spyOn(reconcile, "reconcile")
            .mockImplementation((tenantId, options) =>
                tenantId === "tenant-0"
                    ? Promise.reject(new Error("boom"))
                    : original(tenantId, options),
            );

        await expect(reconcile.onApplicationBootstrap()).resolves.toBe(
            undefined,
        );

        expect(spy.mock.calls.map(([tenantId]) => tenantId).sort()).toEqual([
            "tenant-0",
            TENANT,
        ]);
        expect((await list()).elements).toEqual([1, 0, 0, 0]);
    });

    test("does nothing at startup with STATUS_LIST_RECONCILE_ON_STARTUP=false", async () => {
        settings.reconcileOnStartup = false;
        await statusLists.updateStatus(
            { sessionId: "s0", status: 1 },
            TENANT,
            undefined,
            REVOKE,
        );
        await restore([0, 0, 0, 0], [3]);

        await reconcile.onApplicationBootstrap();

        expect((await list()).elements).toEqual([0, 0, 0, 0]);
    });
});
