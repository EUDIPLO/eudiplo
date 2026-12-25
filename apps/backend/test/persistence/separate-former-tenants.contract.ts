import type { DataSource } from "typeorm";
import { afterEach, describe, expect, test } from "vitest";
import { AuditLogEntity } from "../../src/audit-log/entities/audit-log.entity.js";
import { ClientEntity } from "../../src/auth/client/entities/client.entity.js";
import { TenantEntity } from "../../src/auth/tenant/entities/tenant.entity.js";
import { SeparateFormerTenants1790420000000 } from "../../src/database/migrations/1790420000000-SeparateFormerTenants.js";

export const separateFormerTenantsEntities = [
    AuditLogEntity,
    TenantEntity,
    ClientEntity,
];

/**
 * SeparateFormerTenants1790420000000 against a database that `createDb`
 * creates empty, with the schema of `separateFormerTenantsEntities`.
 */
export function separateFormerTenantsContract(
    createDb: () => Promise<DataSource>,
) {
    describe("SeparateFormerTenants1790420000000", () => {
        let db: DataSource;

        afterEach(async () => {
            if (db?.isInitialized) await db.destroy();
        });

        async function run(step: "up" | "down") {
            const queryRunner = db.createQueryRunner();
            await new SeparateFormerTenants1790420000000()[step](queryRunner);
            await queryRunner.release();
        }

        test("marks the entries up to the last delete of their tenant, idempotently", async () => {
            db = await createDb();
            await run("down");
            const entries: [string, string, string][] = [
                ["again", "tenant_created", "2026-01-01 10:00:00"],
                ["again", "tenant_deleted", "2026-01-02 10:00:00"],
                ["again", "client_created", "2026-01-03 10:00:00"],
                ["kept", "tenant_created", "2026-01-01 10:00:00"],
            ];
            for (const [i, [tenantId, action, time]] of entries.entries())
                await db.query(
                    `INSERT INTO "tenant_action_log" ("id", "tenantId", "actionType", "actorType", "timestamp") VALUES ('00000000-0000-4000-8000-00000000000${i}', '${tenantId}', '${action}', 'client', '${time}')`,
                );
            await db.query(
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('again', 'again')`,
            );

            await run("up");
            await run("up");

            const pending = await db.driver.createSchemaBuilder().log();
            expect(pending.upQueries.map((query) => query.query)).toEqual([]);
            const current = await db.getRepository(AuditLogEntity).find({
                where: { formerTenant: false },
                order: { id: "ASC" },
            });
            expect(
                current.map(({ tenantId, actionType }) => [
                    tenantId,
                    actionType,
                ]),
            ).toEqual([
                ["again", "client_created"],
                ["kept", "tenant_created"],
            ]);
            expect(await db.getRepository(AuditLogEntity).count()).toBe(4);
        });

        test("down removes both columns", async () => {
            db = await createDb();

            await run("down");
            await run("down");

            const queryRunner = db.createQueryRunner();
            const auditLog = await queryRunner.getTable("tenant_action_log");
            const tenant = await queryRunner.getTable("tenant_entity");
            expect(auditLog?.findColumnByName("formerTenant")).toBeUndefined();
            expect(
                tenant?.findColumnByName("tokensValidAfter"),
            ).toBeUndefined();
            await queryRunner.release();
        });
    });
}
