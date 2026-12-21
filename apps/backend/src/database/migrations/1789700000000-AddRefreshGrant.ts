import {
    type MigrationInterface,
    type QueryRunner,
    Table,
    TableForeignKey,
    TableIndex,
} from "typeorm";

/**
 * Adds `refresh_grant`: refresh grants of the built-in authorization server
 * whose refresh token carries the claims (`refreshTokenClaims: "token"`).
 * The rows hold no claims, only the grant's tenant, expiry and the hash of
 * its current token ID.
 */
export class AddRefreshGrant1789700000000 implements MigrationInterface {
    name = "AddRefreshGrant1789700000000";

    async up(queryRunner: QueryRunner): Promise<void> {
        if (await queryRunner.hasTable("refresh_grant")) return;
        const isPostgres = queryRunner.connection.options.type === "postgres";
        await queryRunner.createTable(
            new Table({
                name: "refresh_grant",
                columns: [
                    {
                        name: "id",
                        type: isPostgres ? "uuid" : "varchar",
                        isPrimary: true,
                    },
                    { name: "tenantId", type: "varchar" },
                    { name: "tokenIdHash", type: "varchar" },
                    {
                        name: "expiresAt",
                        type: isPostgres ? "timestamp" : "datetime",
                    },
                    {
                        name: "createdAt",
                        type: isPostgres ? "timestamp" : "datetime",
                        default: isPostgres ? "now()" : "datetime('now')",
                    },
                ],
                indices: [
                    new TableIndex({
                        name: "IDX_refresh_grant_expires_at",
                        columnNames: ["expiresAt"],
                    }),
                ],
                foreignKeys: [
                    new TableForeignKey({
                        // The name TypeORM gives the entity's relation.
                        name: "FK_4e670fe70594c5da9681806ac18",
                        columnNames: ["tenantId"],
                        referencedTableName: "tenant_entity",
                        referencedColumnNames: ["id"],
                        onDelete: "CASCADE",
                        onUpdate: "NO ACTION",
                    }),
                ],
            }),
            true,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        if (await queryRunner.hasTable("refresh_grant")) {
            await queryRunner.dropTable("refresh_grant");
        }
    }
}
