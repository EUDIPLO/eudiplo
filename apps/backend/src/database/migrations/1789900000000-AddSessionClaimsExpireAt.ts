import {
    type MigrationInterface,
    type QueryRunner,
    TableColumn,
    TableIndex,
} from "typeorm";

const INDEX = "IDX_session_claims_expire_at";

/**
 * Adds `session.claimsExpireAt`: when the claims of a session are removed
 * before its retention period ends. Set on the sessions a sealed refresh
 * (`refreshTokenClaims: "token"`) creates, to the expiry of their access
 * token. Existing rows stay null and follow the retention period.
 */
export class AddSessionClaimsExpireAt1789900000000
    implements MigrationInterface
{
    name = "AddSessionClaimsExpireAt1789900000000";

    async up(queryRunner: QueryRunner): Promise<void> {
        const session = await queryRunner.getTable("session");
        if (!session) return;
        if (!session.findColumnByName("claimsExpireAt")) {
            const isPostgres =
                queryRunner.connection.options.type === "postgres";
            await queryRunner.addColumn(
                "session",
                new TableColumn({
                    name: "claimsExpireAt",
                    type: isPostgres ? "timestamp" : "datetime",
                    isNullable: true,
                }),
            );
        }
        const withColumn = await queryRunner.getTable("session");
        if (!withColumn?.indices.some((index) => index.name === INDEX)) {
            await queryRunner.createIndex(
                "session",
                new TableIndex({
                    name: INDEX,
                    columnNames: ["claimsExpireAt"],
                }),
            );
        }
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        const session = await queryRunner.getTable("session");
        if (session?.indices.some((index) => index.name === INDEX)) {
            await queryRunner.dropIndex("session", INDEX);
        }
        if (session?.findColumnByName("claimsExpireAt")) {
            await queryRunner.dropColumn("session", "claimsExpireAt");
        }
    }
}
