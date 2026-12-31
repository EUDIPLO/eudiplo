import { MigrationInterface, QueryRunner, TableColumn } from "typeorm";

/**
 * Add `chained_as_session.authorizationServerId`,
 * `authorizationServerUpstream` and `authorizationServerUpstreamClient`: the
 * ID of the `chained` authorization server entry whose upstream login the
 * session comes from, and the upstream issuer and client ID that entry had
 * then. Existing rows get null: their tokens name no entry.
 */
export class AddChainedSessionAuthorizationServerId1790900000000
    implements MigrationInterface
{
    name = "AddChainedSessionAuthorizationServerId1790900000000";

    private readonly table = "chained_as_session";
    private readonly columns = [
        "authorizationServerId",
        "authorizationServerUpstream",
        "authorizationServerUpstreamClient",
    ];

    public async up(queryRunner: QueryRunner): Promise<void> {
        for (const column of this.columns) {
            const table = await queryRunner.getTable(this.table);
            // Fresh install: the baseline creates the table with the column.
            if (!table || table.findColumnByName(column)) continue;
            await queryRunner.addColumn(
                table,
                new TableColumn({
                    name: column,
                    type: "varchar",
                    isNullable: true,
                }),
            );
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        for (const column of this.columns) {
            const table = await queryRunner.getTable(this.table);
            if (table?.findColumnByName(column)) {
                await queryRunner.dropColumn(table, column);
            }
        }
    }
}
