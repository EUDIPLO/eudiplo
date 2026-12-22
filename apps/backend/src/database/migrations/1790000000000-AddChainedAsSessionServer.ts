import {
    type MigrationInterface,
    type QueryRunner,
    TableColumn,
} from "typeorm";

/**
 * Adds `chained_as_session.authorizationServer`: the chained or OID4VP-based
 * server that accepted the pushed authorization request, so that no other
 * server of the tenant continues it. Existing rows stay null and keep working.
 */
export class AddChainedAsSessionServer1790000000000
    implements MigrationInterface
{
    name = "AddChainedAsSessionServer1790000000000";

    async up(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("chained_as_session");
        if (!table || table.findColumnByName("authorizationServer")) return;
        await queryRunner.addColumn(
            "chained_as_session",
            new TableColumn({
                name: "authorizationServer",
                type: "varchar",
                isNullable: true,
            }),
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("chained_as_session");
        if (table?.findColumnByName("authorizationServer"))
            await queryRunner.dropColumn(
                "chained_as_session",
                "authorizationServer",
            );
    }
}
