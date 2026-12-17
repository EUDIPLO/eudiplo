import "reflect-metadata";
import { DataSource } from "typeorm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ClientEntity } from "../../auth/client/entities/client.entity.js";
import { TenantEntity } from "../../auth/tenant/entities/tenant.entity.js";
import { BulkRevocationJob } from "./adapters/bulk-revocation.job.js";
import { BulkRevocationService } from "./bulk-revocation.service.js";
import type { CredentialStatusChangedEvent } from "./domain/status-change.js";
import { ActiveCredentialSlot } from "./entities/active-credential-slot.entity.js";
import { BulkRevocationEntity } from "./entities/bulk-revocation.entity.js";
import { StatusListEntity } from "./entities/status-list.entity.js";
import { StatusMapping } from "./entities/status-mapping.entity.js";
import { StatusListService } from "./status-list.service.js";

const ACTOR = { type: "client" as const, id: "ops", display: "ops" };
const ISSUED = new Date("2026-11-01T00:00:00Z");

describe("BulkRevocationService", () => {
    let dataSource: DataSource;
    let statusLists: StatusListService;
    let service: BulkRevocationService;
    let worker: BulkRevocationJob;
    const sink = { changed: vi.fn() };
    const auditLog = { record: vi.fn() };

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
        list: `https://issuer.example/issuers/tenant-1/status-management/status-list/${statusListId}`,
        credentialConfigurationId: "pid",
        keyChainId: "compromised",
        issuedAt: ISSUED,
        ...extra,
    });

    const elementsOf = async (id: string) =>
        (
            await dataSource
                .getRepository(StatusListEntity)
                .findOneByOrFail({ id, tenantId: "tenant-1" })
        ).elements;

    const jobOf = (id: string) =>
        dataSource.getRepository(BulkRevocationEntity).findOneByOrFail({ id });

    /** Create a job without starting it, as if the process stopped right after. */
    const createIdle = async (
        ...args: Parameters<BulkRevocationService["create"]>
    ) => {
        const run = vi.spyOn(worker, "run").mockResolvedValueOnce();
        const job = await service.create(...args);
        run.mockRestore();
        return job;
    };

    beforeEach(async () => {
        sink.changed.mockReset().mockResolvedValue(undefined);
        auditLog.record.mockReset().mockResolvedValue(undefined);
        dataSource = new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: [
                ClientEntity,
                TenantEntity,
                StatusListEntity,
                StatusMapping,
                ActiveCredentialSlot,
                BulkRevocationEntity,
            ],
            synchronize: true,
        });
        await dataSource.initialize();
        statusLists = new StatusListService(
            {
                publicUrl: "https://issuer.example",
                statusCapacity: 4,
                statusBits: 1,
                statusChangeReasons: ["security_compromise", "other"],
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
                getEffectiveConfig: vi
                    .fn()
                    .mockResolvedValue({ immediateUpdate: true }),
            } as never,
            { register: vi.fn() } as never,
            dataSource.getRepository(ActiveCredentialSlot),
            {} as never,
            {} as never,
            sink,
        );
        Object.assign(statusLists as object, {
            regenerateListTokens: vi.fn().mockResolvedValue(undefined),
        });
        worker = new BulkRevocationJob(
            dataSource.getRepository(BulkRevocationEntity),
            dataSource.getRepository(StatusMapping),
            statusLists,
        );
        service = new BulkRevocationService(
            dataSource.getRepository(BulkRevocationEntity),
            dataSource.getRepository(StatusMapping),
            statusLists,
            auditLog as never,
            worker,
        );
        await dataSource.getRepository(TenantEntity).save({
            id: "tenant-1",
            name: "Tenant 1",
            status: "active",
        });
        await dataSource.getRepository(StatusListEntity).save(
            ["list-a", "list-b", "list-c"].map((id) => ({
                id,
                tenantId: "tenant-1",
                credentialConfigurationId: null,
                elements: [0, 0, 0, 0],
                stack: [],
                allocationOrder: [],
                freeCount: 0,
                bits: 1,
            })),
        );
        await dataSource.getRepository(StatusMapping).insert([
            mapping("s1", "list-a", 0),
            mapping("s2", "list-a", 1, { keyChainId: "other" }),
            mapping("s3", "list-b", 0),
            mapping("s4", "list-b", 1),
            mapping("s5", "list-c", 0, { credentialConfigurationId: "mdl" }),
            // Issued before the key chain was recorded.
            mapping("s6", "list-c", 1, { keyChainId: null, issuedAt: null }),
        ]);
    });

    afterEach(async () => {
        vi.useRealTimers();
        await dataSource.destroy();
    });

    test("revokes only the credentials of the key chain and reports consistent counts", async () => {
        // One of them was revoked before.
        await dataSource
            .getRepository(StatusListEntity)
            .update(
                { id: "list-b", tenantId: "tenant-1" },
                { elements: [0, 1, 0, 0] },
            );

        const created = await createIdle(
            "tenant-1",
            { keyChainId: "compromised", reason: "security_compromise" },
            undefined,
            ACTOR,
            { requestId: "req-1" },
        );
        expect(created).toMatchObject({ state: "pending", requested: 4 });
        await worker.run(created.id);

        expect(await elementsOf("list-a")).toEqual([1, 0, 0, 0]);
        expect(await elementsOf("list-b")).toEqual([1, 1, 0, 0]);
        expect(await elementsOf("list-c")).toEqual([1, 0, 0, 0]);
        expect(await service.get("tenant-1", created.id)).toMatchObject({
            state: "completed",
            requested: 4,
            processed: 4,
            revoked: 3,
            published: 4,
            createdByType: "client",
            createdById: "ops",
        });
        const changed: CredentialStatusChangedEvent[] =
            sink.changed.mock.calls.flatMap(([batch]) => batch);
        expect(changed.map((e) => e.sessionId).sort()).toEqual([
            "s1",
            "s3",
            "s5",
        ]);
        expect(changed[0]?.context).toMatchObject({
            cause: "bulk_revocation",
            reason: "security_compromise",
            bulkRevocationId: created.id,
            actor: ACTOR,
        });
        expect(auditLog.record).toHaveBeenCalledWith(
            expect.objectContaining({
                actionType: "bulk_revocation_created",
                tenantId: "tenant-1",
                requestMeta: { requestId: "req-1" },
            }),
        );
    });

    test("leaves out credentials issued after the job was created", async () => {
        const created = await createIdle(
            "tenant-1",
            { credentialConfigurationId: "pid", reason: "other" },
            undefined,
            ACTOR,
        );
        await dataSource.getRepository(StatusMapping).insert(
            mapping("late", "list-a", 2, {
                issuedAt: new Date(Date.now() + 60_000),
            }),
        );

        await worker.run(created.id);

        expect(await elementsOf("list-a")).toEqual([1, 1, 0, 0]);
        expect(await jobOf(created.id)).toMatchObject({
            requested: 5,
            processed: 5,
        });
    });

    test("matches the issuance time range and references", async () => {
        await dataSource.getRepository(StatusMapping).update(
            { tenantId: "tenant-1", sessionId: "s3" },
            {
                reference: "order-1",
                issuedAt: new Date("2026-11-10T00:00:00Z"),
            },
        );
        const created = await createIdle(
            "tenant-1",
            {
                issuedFrom: "2026-11-05T00:00:00Z",
                references: ["order-1", "order-2"],
                reason: "other",
            },
            undefined,
            ACTOR,
        );
        await worker.run(created.id);

        expect(await elementsOf("list-a")).toEqual([0, 0, 0, 0]);
        expect(await elementsOf("list-b")).toEqual([1, 0, 0, 0]);
        expect(await jobOf(created.id)).toMatchObject({
            requested: 1,
            revoked: 1,
        });
    });

    test("revokes only configurations of a limited client", async () => {
        const created = await createIdle(
            "tenant-1",
            { keyChainId: "compromised", reason: "other" },
            ["mdl"],
            ACTOR,
        );
        await worker.run(created.id);

        expect(await elementsOf("list-a")).toEqual([0, 0, 0, 0]);
        expect(await elementsOf("list-c")).toEqual([1, 0, 0, 0]);
        // A limited client sees only its own jobs.
        expect(await service.list("tenant-1", "someone-else")).toEqual([]);
        expect(await service.list("tenant-1", "ops")).toHaveLength(1);
    });

    test("continues a job whose worker stopped, without counting twice", async () => {
        const created = await createIdle(
            "tenant-1",
            { keyChainId: "compromised", reason: "other" },
            undefined,
            ACTOR,
        );
        // The worker revoked list-a and list-b, stored the cursor only for
        // list-a, and stopped ten minutes ago.
        await statusLists.revokeListEntries("tenant-1", "list-a", [0], {
            cause: "bulk_revocation",
            actor: ACTOR,
            bulkRevocationId: created.id,
        });
        await statusLists.revokeListEntries("tenant-1", "list-b", [0, 1], {
            cause: "bulk_revocation",
            actor: ACTOR,
            bulkRevocationId: created.id,
        });
        const stalled = new Date(Date.now() - 10 * 60 * 1000);
        await dataSource.getRepository(BulkRevocationEntity).update(
            { id: created.id },
            {
                state: "running",
                lastStatusListId: "list-a",
                processed: 1,
                revoked: 1,
                updatedAt: stalled,
            },
        );
        // A running job with recent progress is left to its worker.
        await dataSource
            .getRepository(BulkRevocationEntity)
            .update({ id: created.id }, { updatedAt: new Date() });
        await worker.sweep();
        expect(await jobOf(created.id)).toMatchObject({ state: "running" });

        await dataSource
            .getRepository(BulkRevocationEntity)
            .update({ id: created.id }, { updatedAt: stalled });
        await worker.sweep();

        expect(await elementsOf("list-c")).toEqual([1, 0, 0, 0]);
        expect(await jobOf(created.id)).toMatchObject({
            state: "completed",
            requested: 4,
            processed: 4,
            revoked: 4,
        });
    });

    test("records why a job failed", async () => {
        const created = await createIdle(
            "tenant-1",
            { keyChainId: "compromised", reason: "other" },
            undefined,
            ACTOR,
        );
        vi.spyOn(statusLists, "revokeListEntries").mockRejectedValueOnce(
            new Error("database gone"),
        );

        await worker.run(created.id);

        expect(await jobOf(created.id)).toMatchObject({
            state: "failed",
            error: "database gone",
        });
    });

    test("revokes nothing for a client limited to no configuration", async () => {
        const created = await createIdle(
            "tenant-1",
            { keyChainId: "compromised", reason: "other" },
            [],
            ACTOR,
        );
        await worker.run(created.id);

        expect(await jobOf(created.id)).toMatchObject({
            state: "completed",
            requested: 0,
            processed: 0,
            revoked: 0,
        });
        expect(await elementsOf("list-a")).toEqual([0, 0, 0, 0]);
    });

    test("refuses a reason that is not configured and creates no job", async () => {
        await expect(
            service.create(
                "tenant-1",
                { keyChainId: "compromised", reason: "bored" },
                undefined,
                ACTOR,
            ),
        ).rejects.toThrow(/Unknown reason/);
        expect(
            await dataSource.getRepository(BulkRevocationEntity).count(),
        ).toBe(0);
    });

    test("stops a stalled worker once another one took the job over", async () => {
        const created = await createIdle(
            "tenant-1",
            { keyChainId: "compromised", reason: "other" },
            undefined,
            ACTOR,
        );
        // While the first worker revokes list-a, a sweep elsewhere takes the
        // job over (its progress looked stale).
        const revoke = statusLists.revokeListEntries.bind(statusLists);
        vi.spyOn(statusLists, "revokeListEntries").mockImplementationOnce(
            async (...args) => {
                const result = await revoke(...args);
                await dataSource
                    .getRepository(BulkRevocationEntity)
                    .update({ id: created.id }, { updatedAt: new Date(0) });
                return result;
            },
        );

        await worker.run(created.id);

        // The first worker stopped after list-a and left the job running.
        expect(await elementsOf("list-b")).toEqual([0, 0, 0, 0]);
        expect(await jobOf(created.id)).toMatchObject({
            state: "running",
            lastStatusListId: null,
        });
    });

    test("runs one job per tenant at a time", async () => {
        await createIdle(
            "tenant-1",
            { keyChainId: "compromised", reason: "other" },
            undefined,
            ACTOR,
        );

        await expect(
            service.create(
                "tenant-1",
                { credentialConfigurationId: "pid", reason: "other" },
                undefined,
                ACTOR,
            ),
        ).rejects.toThrow(/not finished yet/);
    });

    test("counts nothing as published when the tenant publishes on the next fetch", async () => {
        Object.assign(statusLists as object, {
            statusListConfigService: {
                getEffectiveConfig: vi
                    .fn()
                    .mockResolvedValue({ immediateUpdate: false }),
            },
        });
        const created = await createIdle(
            "tenant-1",
            { keyChainId: "compromised", reason: "other" },
            undefined,
            ACTOR,
        );

        await worker.run(created.id);

        expect(await jobOf(created.id)).toMatchObject({
            state: "completed",
            processed: 4,
            revoked: 4,
            published: 0,
        });
    });

    test("hides jobs of other tenants", async () => {
        const created = await createIdle(
            "tenant-1",
            { keyChainId: "compromised", reason: "other" },
            undefined,
            ACTOR,
        );
        await expect(service.get("tenant-2", created.id)).rejects.toThrow(
            "not found",
        );
    });
});
