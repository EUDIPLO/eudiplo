import type { ConfigService } from "@nestjs/config";
import { DataSource, type Repository } from "typeorm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { auditLogServiceContract } from "../../test/persistence/audit-log-service.contract.js";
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

describe("AuditLogService pruning beside another instance", () => {
    /** A repository whose first batch over the limit holds two entries. */
    const pruning = (affected: number) => {
        const repository = {
            createQueryBuilder: () => ({
                select: () => ({
                    getRawMany: () => Promise.resolve([{ tenantId: "t1" }]),
                }),
            }),
            find: vi
                .fn()
                .mockResolvedValueOnce([{ id: "a" }, { id: "b" }])
                .mockResolvedValue([]),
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
        const { repository, service } = pruning(0);

        await service.pruneOldLogs();

        expect(repository.delete).toHaveBeenCalledTimes(1);
        expect(repository.save).not.toHaveBeenCalled();
    });

    test("counts only the entries it deleted itself", async () => {
        const { repository, service } = pruning(1);

        await service.pruneOldLogs();

        expect(repository.save).toHaveBeenCalledTimes(1);
        expect(repository.save.mock.calls[0][0]).toMatchObject({
            tenantId: "t1",
            actionType: "audit_log_pruned",
            after: { deletedEntries: 1, maxEntriesPerTenant: 5 },
        });
    });
});
