import {
    type MigrationInterface,
    type QueryRunner,
    Table,
    TableColumn,
    TableForeignKey,
} from "typeorm";

/**
 * Adds the secrets a tenant defines (`tenant_secret_entity`): where a value
 * is read, which fields may use it and where it may be sent. `value` holds
 * the encrypted value of a `stored` secret (EncryptedStringTransformer).
 */
export class AddTenantSecret1788100000000 implements MigrationInterface {
    name = "AddTenantSecret1788100000000";

    async up(queryRunner: QueryRunner): Promise<void> {
        // Fresh install: the baseline creates the schema from the entities.
        if (!(await queryRunner.hasTable("tenant_entity"))) return;
        const isPostgres = queryRunner.connection.options.type === "postgres";
        // As a string: `false` would be read as no default.
        const allowAnyDestination = {
            name: "allowAnyDestination",
            type: "boolean",
            default: isPostgres ? "false" : "0",
        };
        const existing = await queryRunner.getTable("tenant_secret_entity");
        if (existing) {
            // A table from a development build before the column existed.
            if (!existing.findColumnByName(allowAnyDestination.name))
                await queryRunner.addColumn(
                    existing,
                    new TableColumn(allowAnyDestination),
                );
            return;
        }
        await queryRunner.createTable(
            new Table({
                name: "tenant_secret_entity",
                columns: [
                    { name: "id", type: "varchar", isPrimary: true },
                    { name: "tenantId", type: "varchar", isPrimary: true },
                    { name: "description", type: "varchar", isNullable: true },
                    { name: "source", type: "json" },
                    { name: "value", type: "text", isNullable: true },
                    { name: "uses", type: "json" },
                    { name: "destinations", type: "json", isNullable: true },
                    allowAnyDestination,
                    {
                        name: "valueUpdatedAt",
                        type: "bigint",
                        isNullable: true,
                    },
                    { name: "revision", type: "integer", default: 0 },
                    { name: "createdAt", type: "bigint" },
                    { name: "updatedAt", type: "bigint" },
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

    async down(queryRunner: QueryRunner): Promise<void> {
        if (await queryRunner.hasTable("tenant_secret_entity"))
            await queryRunner.dropTable("tenant_secret_entity");
    }
}
