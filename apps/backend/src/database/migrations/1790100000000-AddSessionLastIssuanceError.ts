import {
    type MigrationInterface,
    type QueryRunner,
    TableColumn,
} from "typeorm";

/**
 * `session.lastIssuanceError` holds the latest refused credential request of
 * an issuance session. Additive; existing sessions have none.
 */
export class AddSessionLastIssuanceError1790100000000
    implements MigrationInterface
{
    name = "AddSessionLastIssuanceError1790100000000";

    async up(queryRunner: QueryRunner): Promise<void> {
        const session = await queryRunner.getTable("session");
        if (session && !session.findColumnByName("lastIssuanceError")) {
            await queryRunner.addColumn(
                "session",
                new TableColumn({
                    name: "lastIssuanceError",
                    type: "json",
                    isNullable: true,
                }),
            );
        }
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        const session = await queryRunner.getTable("session");
        if (session?.findColumnByName("lastIssuanceError")) {
            await queryRunner.dropColumn("session", "lastIssuanceError");
        }
    }
}
