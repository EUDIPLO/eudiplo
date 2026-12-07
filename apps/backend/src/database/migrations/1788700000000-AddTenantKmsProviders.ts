import {
    type MigrationInterface,
    type QueryRunner,
    Table,
    TableForeignKey,
} from "typeorm";

/**
 * Moves a tenant's own KMS providers from `<CONFIG_FOLDER>/<tenant>/kms.json`
 * into the database: `tenant_kms_config_entity`, one row per tenant with its
 * credentials encrypted at rest. The existing files are imported at startup
 * (the startup config import, or KmsTenantFileMigrationService with
 * `CONFIG_IMPORT_MODE=disabled`), which needs CONFIG_FOLDER and the
 * data-at-rest key.
 */
export class AddTenantKmsProviders1788700000000 implements MigrationInterface {
    name = "AddTenantKmsProviders1788700000000";

    async up(queryRunner: QueryRunner): Promise<void> {
        // Fresh install: the baseline creates the schema from the entities.
        if (!(await queryRunner.hasTable("tenant_entity"))) return;
        if (await queryRunner.hasTable("tenant_kms_config_entity")) return;
        await queryRunner.createTable(
            new Table({
                name: "tenant_kms_config_entity",
                columns: [
                    { name: "tenantId", type: "varchar", isPrimary: true },
                    { name: "config", type: "json", isNullable: true },
                    { name: "revision", type: "integer" },
                    { name: "updatedAt", type: "bigint" },
                    {
                        name: "fileImportedAt",
                        type: "bigint",
                        isNullable: true,
                    },
                    { name: "fileImportError", type: "text", isNullable: true },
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
        if (await queryRunner.hasTable("tenant_kms_config_entity"))
            await queryRunner.dropTable("tenant_kms_config_entity");
    }
}
