import {
    type MigrationInterface,
    type QueryRunner,
    Table,
    TableColumn,
    TableForeignKey,
} from "typeorm";

/**
 * Versions and a disabled flag for credential configurations (issue #1765,
 * item 5):
 *
 * - `credential_config.version`: the current version, 1 for existing rows.
 * - `credential_config.disabled`: refuses new offers (CredentialConfig v10),
 *   false for existing rows.
 * - `credential_config_version_entity`: the content of every version. An
 *   existing configuration gets its version 1 row when it is first changed
 *   or its versions are read, from the content stored at that time.
 * - `session.credentialConfigVersions`: the versions a session issued under.
 */
export class AddCredentialConfigVersions1788300000000
    implements MigrationInterface
{
    name = "AddCredentialConfigVersions1788300000000";

    async up(queryRunner: QueryRunner): Promise<void> {
        // Fresh install: the baseline creates the schema from the entities.
        if (!(await queryRunner.hasTable("tenant_entity"))) return;

        const isPostgres = queryRunner.connection.options.type === "postgres";
        const timestamp = isPostgres ? "timestamp" : "datetime";
        const now = isPostgres ? "now()" : "datetime('now')";

        await this.addMissing(queryRunner, "credential_config", [
            new TableColumn({
                name: "version",
                type: "int",
                isNullable: false,
                default: 1,
            }),
            new TableColumn({
                name: "disabled",
                type: "boolean",
                isNullable: false,
                default: false,
            }),
        ]);
        await this.addMissing(queryRunner, "session", [
            new TableColumn({
                name: "credentialConfigVersions",
                type: "json",
                isNullable: true,
            }),
        ]);
        if (!(await queryRunner.hasTable("credential_config_version_entity"))) {
            await queryRunner.createTable(
                new Table({
                    name: "credential_config_version_entity",
                    columns: [
                        { name: "tenantId", type: "varchar", isPrimary: true },
                        {
                            name: "credentialConfigId",
                            type: "varchar",
                            isPrimary: true,
                        },
                        { name: "version", type: "int", isPrimary: true },
                        { name: "content", type: "json" },
                        { name: "createdAt", type: timestamp, default: now },
                    ],
                    foreignKeys: [
                        new TableForeignKey({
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
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        if (await queryRunner.hasTable("credential_config_version_entity")) {
            await queryRunner.dropTable("credential_config_version_entity");
        }
        for (const [table, columns] of [
            ["session", ["credentialConfigVersions"]],
            ["credential_config", ["disabled", "version"]],
        ] as const) {
            const existing = await queryRunner.getTable(table);
            for (const column of columns) {
                if (existing?.findColumnByName(column)) {
                    await queryRunner.dropColumn(table, column);
                }
            }
        }
    }

    private async addMissing(
        queryRunner: QueryRunner,
        table: string,
        columns: TableColumn[],
    ): Promise<void> {
        const existing = await queryRunner.getTable(table);
        if (!existing) return;
        for (const column of columns) {
            if (!existing.findColumnByName(column.name)) {
                await queryRunner.addColumn(table, column);
            }
        }
    }
}
