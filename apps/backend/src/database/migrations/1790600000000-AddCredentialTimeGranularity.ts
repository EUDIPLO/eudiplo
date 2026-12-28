import { MigrationInterface, QueryRunner, TableColumn } from "typeorm";

/**
 * Add `credential_config.timeGranularity`, the granularity in seconds of the
 * issuance and expiry time of a credential. Existing rows get null: the full
 * hour, as before.
 */
export class AddCredentialTimeGranularity1790600000000
    implements MigrationInterface
{
    name = "AddCredentialTimeGranularity1790600000000";

    private readonly table = "credential_config";
    private readonly column = "timeGranularity";

    public async up(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable(this.table);
        // Fresh install: the baseline creates the table with the column.
        if (!table || table.findColumnByName(this.column)) return;
        await queryRunner.addColumn(
            table,
            new TableColumn({
                name: this.column,
                type: "int",
                isNullable: true,
            }),
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable(this.table);
        if (table?.findColumnByName(this.column)) {
            await queryRunner.dropColumn(table, this.column);
        }
    }
}
