import {
    MigrationInterface,
    QueryRunner,
    Table,
    TableColumn,
    TableForeignKey,
    TableIndex,
} from "typeorm";

/**
 * ETSI TS 119 478 authentic sources: `issuance_config.authenticSources`
 * (IssuanceConfig config format v9) and the `authentic_source_authorization`
 * table with the person's authorization per session, deleted with the
 * session.
 */
export class AddAuthenticSources1789200000000 implements MigrationInterface {
    name = "AddAuthenticSources1789200000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        const issuance = await queryRunner.getTable("issuance_config");
        if (issuance && !issuance.findColumnByName("authenticSources")) {
            await queryRunner.addColumn(
                "issuance_config",
                new TableColumn({
                    name: "authenticSources",
                    type: "json",
                    isNullable: true,
                }),
            );
            console.log(
                "[Migration] Added authenticSources to issuance_config.",
            );
        }

        if (await queryRunner.getTable("authentic_source_authorization")) {
            return;
        }
        if (!(await queryRunner.getTable("session"))) {
            console.log(
                "[Migration] session table not found — skipping authentic_source_authorization.",
            );
            return;
        }
        const isPostgres = queryRunner.connection.options.type === "postgres";
        const uuid = isPostgres ? "uuid" : "varchar";
        const timestamp = isPostgres ? "timestamp" : "datetime";
        await queryRunner.createTable(
            new Table({
                name: "authentic_source_authorization",
                columns: [
                    {
                        name: "id",
                        type: uuid,
                        isPrimary: true,
                        isGenerated: true,
                        generationStrategy: "uuid",
                    },
                    { name: "tenantId", type: "varchar" },
                    { name: "sessionId", type: uuid },
                    { name: "sourceId", type: "varchar" },
                    { name: "authSession", type: "varchar" },
                    { name: "stateHash", type: "varchar" },
                    { name: "browserHash", type: "varchar" },
                    { name: "status", type: "varchar" },
                    { name: "request", type: "text" },
                    { name: "token", type: "text", isNullable: true },
                    { name: "expiresAt", type: timestamp },
                    {
                        name: "createdAt",
                        type: timestamp,
                        default: isPostgres ? "now()" : "(datetime('now'))",
                    },
                ],
            }),
        );
        await queryRunner.createForeignKey(
            "authentic_source_authorization",
            new TableForeignKey({
                columnNames: ["sessionId"],
                referencedTableName: "session",
                referencedColumnNames: ["id"],
                onDelete: "CASCADE",
            }),
        );
        await queryRunner.createIndex(
            "authentic_source_authorization",
            new TableIndex({ columnNames: ["tenantId", "stateHash"] }),
        );
        await queryRunner.createIndex(
            "authentic_source_authorization",
            new TableIndex({
                columnNames: ["tenantId", "sessionId", "sourceId"],
            }),
        );
        console.log(
            "[Migration] Created authentic_source_authorization table.",
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (await queryRunner.getTable("authentic_source_authorization"))
            await queryRunner.dropTable("authentic_source_authorization");
        const issuance = await queryRunner.getTable("issuance_config");
        if (issuance?.findColumnByName("authenticSources"))
            await queryRunner.dropColumn("issuance_config", "authenticSources");
    }
}
