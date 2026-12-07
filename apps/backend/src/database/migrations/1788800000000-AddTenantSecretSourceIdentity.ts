import { secretSourceIdentity } from "@eudiplo/config-format/secret-policy.js";
import {
    type MigrationInterface,
    type QueryRunner,
    TableColumn,
    TableIndex,
} from "typeorm";

const TABLE = "tenant_secret_entity";
const COLUMN = "sourceIdentity";
const INDEX = "IDX_tenant_secret_entity_tenant_source";

/**
 * Adds `sourceIdentity` to the secrets of tenants: what names the source an
 * `env` or `vault` secret reads (`secretSourceIdentity`), indexed with the
 * tenant. Every check of a secret reference of a tenant asks which secret
 * reads its source; the index answers that without listing the tenant's
 * secrets. Existing rows get the identity of their source.
 */
export class AddTenantSecretSourceIdentity1788800000000
    implements MigrationInterface
{
    name = "AddTenantSecretSourceIdentity1788800000000";

    async up(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable(TABLE);
        // Fresh install: the baseline creates the schema from the entities.
        if (!table) return;
        if (!table.findColumnByName(COLUMN)) {
            await queryRunner.addColumn(
                TABLE,
                new TableColumn({
                    name: COLUMN,
                    type: "varchar",
                    isNullable: true,
                }),
            );
            const rows: Array<{
                id: string;
                tenantId: string;
                source: unknown;
            }> = await queryRunner.query(
                `SELECT "id", "tenantId", "source" FROM "${TABLE}"`,
            );
            const isPostgres =
                queryRunner.connection.options.type === "postgres";
            const update = isPostgres
                ? `UPDATE "${TABLE}" SET "${COLUMN}" = $1 WHERE "id" = $2 AND "tenantId" = $3`
                : `UPDATE "${TABLE}" SET "${COLUMN}" = ? WHERE "id" = ? AND "tenantId" = ?`;
            for (const row of rows) {
                // SQLite returns the JSON column as text.
                const source =
                    typeof row.source === "string"
                        ? JSON.parse(row.source)
                        : row.source;
                const identity = secretSourceIdentity(source);
                if (identity !== undefined)
                    await queryRunner.query(update, [
                        identity,
                        row.id,
                        row.tenantId,
                    ]);
            }
        }
        const current = await queryRunner.getTable(TABLE);
        if (!current?.indices.some((index) => index.name === INDEX))
            await queryRunner.createIndex(
                TABLE,
                new TableIndex({
                    name: INDEX,
                    columnNames: ["tenantId", COLUMN],
                }),
            );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable(TABLE);
        if (!table) return;
        if (table.indices.some((index) => index.name === INDEX))
            await queryRunner.dropIndex(TABLE, INDEX);
        if (table.findColumnByName(COLUMN))
            await queryRunner.dropColumn(TABLE, COLUMN);
    }
}
