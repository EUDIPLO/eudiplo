import {
    MigrationInterface,
    QueryRunner,
    Table,
    TableForeignKey,
    TableIndex,
} from "typeorm";

/**
 * Adds `legal_hold`: legal holds that suspend the deletion and anonymization
 * of one session or of every session of a tenant with a reference.
 */
export class AddLegalHold1787500000000 implements MigrationInterface {
    name = "AddLegalHold1787500000000";

    async up(queryRunner: QueryRunner): Promise<void> {
        if (await queryRunner.hasTable("legal_hold")) return;
        const isPostgres = queryRunner.connection.options.type === "postgres";
        await queryRunner.createTable(
            new Table({
                name: "legal_hold",
                columns: [
                    {
                        name: "id",
                        type: isPostgres ? "uuid" : "varchar",
                        isPrimary: true,
                    },
                    { name: "tenantId", type: "varchar" },
                    { name: "sessionId", type: "varchar", isNullable: true },
                    { name: "reference", type: "varchar", isNullable: true },
                    { name: "reason", type: "text" },
                    {
                        name: "createdAt",
                        type: isPostgres ? "timestamp" : "datetime",
                        default: isPostgres ? "now()" : "datetime('now')",
                    },
                    { name: "createdBy", type: "json" },
                ],
                indices: [
                    new TableIndex({
                        name: "IDX_legal_hold_tenant_session",
                        columnNames: ["tenantId", "sessionId"],
                    }),
                    new TableIndex({
                        name: "IDX_legal_hold_tenant_reference",
                        columnNames: ["tenantId", "reference"],
                    }),
                ],
                foreignKeys: [
                    new TableForeignKey({
                        // The name TypeORM gives the entity's relation.
                        name: "FK_14809a1edea855eacc278cb20e3",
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
        if (await queryRunner.hasTable("legal_hold")) {
            await queryRunner.dropTable("legal_hold");
        }
    }
}
