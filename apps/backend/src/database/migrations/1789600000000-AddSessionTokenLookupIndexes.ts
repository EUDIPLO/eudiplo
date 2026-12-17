import { type MigrationInterface, type QueryRunner, TableIndex } from "typeorm";

/**
 * The values the token endpoint and PAR find a session by. Without an index
 * each of these requests read every session of the tenant.
 */
const INDEXES = [
    [
        "IDX_session_tenant_authorization_code",
        ["tenantId", "authorization_code"],
    ],
    ["IDX_session_tenant_refresh_token", ["tenantId", "refresh_token"]],
    ["IDX_session_tenant_request_uri", ["tenantId", "request_uri"]],
] as const;

export class AddSessionTokenLookupIndexes1789600000000
    implements MigrationInterface
{
    name = "AddSessionTokenLookupIndexes1789600000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("session");
        if (!table) {
            console.log("[Migration] session table not found — skipping.");
            return;
        }
        for (const [name, columnNames] of INDEXES) {
            if (table.indices.some((index) => index.name === name)) continue;
            await queryRunner.createIndex(
                "session",
                new TableIndex({ name, columnNames: [...columnNames] }),
            );
        }
        console.log("[Migration] Added session token lookup indexes.");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("session");
        if (!table) return;
        for (const [name] of INDEXES) {
            if (table.indices.some((index) => index.name === name)) {
                await queryRunner.dropIndex("session", name);
            }
        }
    }
}
