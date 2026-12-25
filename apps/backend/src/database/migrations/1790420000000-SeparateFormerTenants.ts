import {
    type MigrationInterface,
    type QueryRunner,
    TableColumn,
} from "typeorm";

const AUDIT_LOG = "tenant_action_log";
const TENANT = "tenant_entity";

/**
 * Keeps a tenant apart from a deleted one that had its ID:
 * `tenant_action_log.formerTenant` marks the entries of the deleted one, and
 * `tenant_entity.tokensValidAfter` (milliseconds since the epoch) refuses
 * older tokens of the identity provider.
 *
 * Entries up to the last `tenant_deleted` of their tenant ID are marked, so
 * tenants created again before this migration stop showing them.
 */
export class SeparateFormerTenants1790420000000 implements MigrationInterface {
    name = "SeparateFormerTenants1790420000000";

    async up(queryRunner: QueryRunner): Promise<void> {
        const isPostgres = queryRunner.connection.options.type === "postgres";
        const auditLog = await queryRunner.getTable(AUDIT_LOG);
        if (auditLog && !auditLog.findColumnByName("formerTenant")) {
            await queryRunner.addColumn(
                AUDIT_LOG,
                new TableColumn({
                    name: "formerTenant",
                    type: "boolean",
                    isNullable: false,
                    default: isPostgres ? false : 0,
                }),
            );
            await queryRunner.query(
                `UPDATE "${AUDIT_LOG}" SET "formerTenant" = true
                 WHERE "timestamp" <= (
                     SELECT MAX("deleted"."timestamp")
                     FROM "${AUDIT_LOG}" "deleted"
                     WHERE "deleted"."tenantId" = "${AUDIT_LOG}"."tenantId"
                       AND "deleted"."actionType" = 'tenant_deleted'
                 )`,
            );
        }
        const tenant = await queryRunner.getTable(TENANT);
        if (tenant && !tenant.findColumnByName("tokensValidAfter")) {
            await queryRunner.addColumn(
                TENANT,
                new TableColumn({
                    name: "tokensValidAfter",
                    type: "bigint",
                    isNullable: true,
                }),
            );
        }
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        const tenant = await queryRunner.getTable(TENANT);
        if (tenant?.findColumnByName("tokensValidAfter"))
            await queryRunner.dropColumn(TENANT, "tokensValidAfter");
        const auditLog = await queryRunner.getTable(AUDIT_LOG);
        if (auditLog?.findColumnByName("formerTenant"))
            await queryRunner.dropColumn(AUDIT_LOG, "formerTenant");
    }
}
