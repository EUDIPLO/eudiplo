import { MigrationInterface, QueryRunner, TableColumn } from "typeorm";

/**
 * Add `credential_config.authorizationServers`, the IDs of the authorization
 * server entries that may authorize a credential. Existing rows get null:
 * every authorization server of the tenant, as before.
 */
export class AddCredentialAuthorizationServers1790800000000
    implements MigrationInterface
{
    name = "AddCredentialAuthorizationServers1790800000000";

    private readonly table = "credential_config";
    private readonly column = "authorizationServers";

    public async up(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable(this.table);
        // Fresh install: the baseline creates the table with the column.
        if (!table || table.findColumnByName(this.column)) return;
        await queryRunner.addColumn(
            table,
            new TableColumn({
                name: this.column,
                type: "json",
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
