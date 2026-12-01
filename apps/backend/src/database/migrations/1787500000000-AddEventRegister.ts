import { MigrationInterface, QueryRunner, Table, TableIndex } from "typeorm";

const TABLE = "register_event";

/**
 * Add `register_event`: the append-only, hash-chained event register per
 * tenant. No foreign key to the session, so deleting or anonymizing a
 * session leaves its events. The unique (tenantId, sequence) index decides
 * between concurrent appends.
 */
export class AddEventRegister1787500000000 implements MigrationInterface {
    name = "AddEventRegister1787500000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        if (await queryRunner.getTable(TABLE)) {
            console.log(
                `[Migration] ${TABLE} table already exists - skipping.`,
            );
            return;
        }
        await queryRunner.createTable(
            new Table({
                name: TABLE,
                columns: [
                    {
                        name: "eventId",
                        type: "varchar",
                        length: "36",
                        isPrimary: true,
                    },
                    { name: "tenantId", type: "varchar" },
                    { name: "sequence", type: "bigint" },
                    { name: "timestamp", type: "varchar", length: "24" },
                    { name: "sessionId", type: "varchar", isNullable: true },
                    { name: "reference", type: "varchar", isNullable: true },
                    { name: "type", type: "varchar" },
                    { name: "outcome", type: "varchar" },
                    { name: "reason", type: "text", isNullable: true },
                    {
                        name: "details",
                        type: "json",
                        isNullable: true,
                    },
                    { name: "prevHash", type: "varchar", length: "64" },
                    { name: "hash", type: "varchar", length: "64" },
                ],
            }),
            true,
        );
        await queryRunner.createIndex(
            TABLE,
            new TableIndex({
                name: "UQ_register_event_tenant_sequence",
                columnNames: ["tenantId", "sequence"],
                isUnique: true,
            }),
        );
        await queryRunner.createIndex(
            TABLE,
            new TableIndex({
                name: "IDX_register_event_tenant_timestamp",
                columnNames: ["tenantId", "timestamp"],
            }),
        );
        await queryRunner.createIndex(
            TABLE,
            new TableIndex({
                name: "IDX_register_event_tenant_session",
                columnNames: ["tenantId", "sessionId"],
            }),
        );
        console.log(`[Migration] Created ${TABLE} table.`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (await queryRunner.getTable(TABLE))
            await queryRunner.dropTable(TABLE);
    }
}
