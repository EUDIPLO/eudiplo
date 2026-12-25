import type { ConfigService } from "@nestjs/config";
import { DataSource, type Repository } from "typeorm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { auditLogServiceContract } from "../../test/persistence/audit-log-service.contract.js";
import { PRUNING_GROUPS } from "./audit-action-types.js";
import { AuditLogService } from "./audit-log.service.js";
import { AuditLogEntity } from "./entities/audit-log.entity.js";

describe("AuditLogService on SQLite", () => {
    let db: DataSource;
    beforeAll(async () => {
        db = await new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: [AuditLogEntity],
            synchronize: true,
        }).initialize();
    });
    afterAll(async () => {
        await db?.destroy();
    });
    auditLogServiceContract(() => db);
});

describe("AuditLogService retention", () => {
    test("reports the operator's limits, 0 where none is set", () => {
        const settings: Record<string, number> = {
            AUDIT_LOG_RETENTION_DAYS: 365,
        };
        const config = {
            get: (key: string, fallback: number) => settings[key] ?? fallback,
        } as unknown as ConfigService;
        const service = new AuditLogService(
            {} as Repository<AuditLogEntity>,
            config,
        );
        expect(service.retention()).toEqual({
            retentionDays: 365,
            maxEntriesPerTenant: 0,
        });
    });
});

describe("AuditLogService.recordSafely", () => {
    test("writes the failure to the application log instead of throwing", async () => {
        const service = new AuditLogService(
            {
                save: () => Promise.reject(new Error("database down")),
            } as unknown as Repository<AuditLogEntity>,
            {} as ConfigService,
        );
        await expect(
            service.recordSafely({
                tenantId: "t1",
                actionType: "client_updated",
                actor: { type: "client", id: "c1" },
            }),
        ).resolves.toBeUndefined();
    });
});

describe("AuditLogService pruning in batches", () => {
    const batch = [{ id: "a" }, { id: "b" }];

    /**
     * A repository with two entries over the limit: once, as when this
     * instance deletes them, or on every query, as when its delete removes
     * nothing. "always" ends after 50 queries, so that a run that does not
     * stop fails the test instead of hanging it.
     */
    const pruning = (
        affected: number | undefined,
        overLimit: "once" | "always",
    ) => {
        const find = vi.fn().mockResolvedValue([]);
        for (let i = 0; i < (overLimit === "once" ? 1 : 50); i++) {
            find.mockResolvedValueOnce(batch);
        }
        const repository = {
            createQueryBuilder: () => ({
                select() {
                    return this;
                },
                addSelect() {
                    return this;
                },
                distinct() {
                    return this;
                },
                getRawMany: () =>
                    Promise.resolve([{ tenantId: "t1", formerTenant: 0 }]),
            }),
            find,
            delete: vi.fn().mockResolvedValue({ affected }),
            save: vi.fn().mockResolvedValue(undefined),
        };
        const config = {
            get: (key: string, fallback: number) =>
                key === "AUDIT_LOG_MAX_ENTRIES_PER_TENANT" ? 5 : fallback,
        } as unknown as ConfigService;
        const service = new AuditLogService(
            repository as unknown as Repository<AuditLogEntity>,
            config,
        );
        return { repository, service };
    };

    test("stops and records nothing when the other instance deleted the batch", async () => {
        // The entries stay over the limit: without the stop, the run would
        // ask for the same batch again and again.
        const { repository, service } = pruning(0, "always");

        await service.pruneOldLogs();

        // One attempt for each group, for the changes and for the records.
        const budgets = PRUNING_GROUPS.length + 2;
        expect(repository.find).toHaveBeenCalledTimes(budgets);
        expect(repository.delete).toHaveBeenCalledTimes(budgets);
        expect(repository.save).not.toHaveBeenCalled();
    });

    test.for([
        [1, 1],
        // A driver that reports no count: the batch counts as deleted.
        [undefined, 2],
    ] as const)(
        "counts the entries it deleted itself: %s reported, %s recorded",
        async ([affected, deletedEntries]) => {
            const { repository, service } = pruning(affected, "once");

            await service.pruneOldLogs();

            expect(repository.save).toHaveBeenCalledTimes(1);
            expect(repository.save.mock.calls[0][0]).toMatchObject({
                tenantId: "t1",
                actionType: "audit_log_pruned",
                after: { deletedEntries, maxEntriesPerTenant: 5 },
            });
        },
    );
});
