import {
    type MigrationInterface,
    type QueryRunner,
    Table,
    TableColumn,
    TableForeignKey,
    TableIndex,
} from "typeorm";

/** Nullable columns added to `status_mapping`. */
const STATUS_MAPPING_COLUMNS: {
    name: string;
    type: string;
    length?: string;
}[] = [
    { name: "reference", type: "varchar" },
    { name: "keyChainId", type: "varchar" },
    // Epoch milliseconds, like the entity's transformer.
    { name: "issuedAt", type: "bigint" },
    { name: "statusReason", type: "varchar" },
    { name: "statusComment", type: "varchar", length: "500" },
    { name: "statusCause", type: "varchar" },
    { name: "statusChangedByType", type: "varchar" },
    { name: "statusChangedById", type: "varchar" },
    { name: "statusChangedByDisplay", type: "varchar" },
    { name: "bulkRevocationId", type: "varchar" },
];

const REFERENCE_INDEX = "IDX_status_mapping_tenant_reference";
const BULK_TABLE = "bulk_revocation";

/**
 * Revocation with a reason, by reference and in bulk:
 *
 * - `status_mapping` records, per status entry, the offer `reference`, the
 *   signing key chain and the issuance time (null for entries issued
 *   before), and the reason, comment, cause and requester of the last
 *   status change.
 * - `bulk_revocation` holds the bulk revocation jobs.
 *
 * All additions are additive; existing entries keep their status.
 */
export class AddCredentialStatusChanges1787560000000
    implements MigrationInterface
{
    name = "AddCredentialStatusChanges1787560000000";

    async up(queryRunner: QueryRunner): Promise<void> {
        const mapping = await queryRunner.getTable("status_mapping");
        if (mapping) {
            for (const column of STATUS_MAPPING_COLUMNS) {
                if (mapping.findColumnByName(column.name)) continue;
                await queryRunner.addColumn(
                    "status_mapping",
                    new TableColumn({ ...column, isNullable: true }),
                );
            }
            if (!mapping.indices.some((i) => i.name === REFERENCE_INDEX)) {
                await queryRunner.createIndex(
                    "status_mapping",
                    new TableIndex({
                        name: REFERENCE_INDEX,
                        columnNames: ["tenantId", "reference"],
                    }),
                );
            }
            console.log(
                "[Migration] Added status change columns to status_mapping.",
            );
        }

        // Fresh install: synchronize creates the schema.
        if (
            !(await queryRunner.hasTable("tenant_entity")) ||
            (await queryRunner.hasTable(BULK_TABLE))
        ) {
            return;
        }
        await queryRunner.createTable(
            new Table({
                name: BULK_TABLE,
                columns: [
                    { name: "id", type: "varchar", isPrimary: true },
                    { name: "tenantId", type: "varchar" },
                    { name: "filter", type: "json" },
                    {
                        name: "allowedCredentialConfigurationIds",
                        type: "json",
                        isNullable: true,
                    },
                    { name: "reason", type: "varchar" },
                    {
                        name: "comment",
                        type: "varchar",
                        length: "500",
                        isNullable: true,
                    },
                    { name: "actorType", type: "varchar" },
                    { name: "actorId", type: "varchar", isNullable: true },
                    { name: "actorDisplay", type: "varchar", isNullable: true },
                    { name: "requestId", type: "varchar", isNullable: true },
                    { name: "state", type: "varchar" },
                    { name: "requested", type: "integer" },
                    { name: "processed", type: "integer", default: 0 },
                    { name: "revoked", type: "integer", default: 0 },
                    { name: "published", type: "integer", default: 0 },
                    {
                        name: "lastStatusListId",
                        type: "varchar",
                        isNullable: true,
                    },
                    {
                        name: "error",
                        type: "varchar",
                        length: "1000",
                        isNullable: true,
                    },
                    { name: "createdAt", type: "bigint" },
                    { name: "updatedAt", type: "bigint" },
                    { name: "completedAt", type: "bigint", isNullable: true },
                ],
                foreignKeys: [
                    new TableForeignKey({
                        columnNames: ["tenantId"],
                        referencedTableName: "tenant_entity",
                        referencedColumnNames: ["id"],
                        onDelete: "CASCADE",
                    }),
                ],
                indices: [
                    new TableIndex({
                        name: "IDX_bulk_revocation_tenant_created",
                        columnNames: ["tenantId", "createdAt"],
                    }),
                    new TableIndex({
                        name: "IDX_bulk_revocation_state",
                        columnNames: ["state"],
                    }),
                ],
            }),
            true,
        );
        console.log(`[Migration] Created ${BULK_TABLE} table.`);
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        if (await queryRunner.hasTable(BULK_TABLE)) {
            await queryRunner.dropTable(BULK_TABLE);
        }
        const mapping = await queryRunner.getTable("status_mapping");
        if (!mapping) return;
        if (mapping.indices.some((i) => i.name === REFERENCE_INDEX)) {
            await queryRunner.dropIndex("status_mapping", REFERENCE_INDEX);
        }
        for (const column of STATUS_MAPPING_COLUMNS) {
            if (mapping.findColumnByName(column.name)) {
                await queryRunner.dropColumn("status_mapping", column.name);
            }
        }
    }
}
