import {
    type MigrationInterface,
    type QueryRunner,
    TableColumn,
} from "typeorm";

/**
 * `session.requestedConfigurationIds` holds the credential configurations
 * a wallet requested without an offer. Additive; existing sessions have none.
 */
export class AddSessionRequestedConfigurationIds1790300000000
    implements MigrationInterface
{
    name = "AddSessionRequestedConfigurationIds1790300000000";

    async up(queryRunner: QueryRunner): Promise<void> {
        const session = await queryRunner.getTable("session");
        if (session && !session.findColumnByName("requestedConfigurationIds")) {
            await queryRunner.addColumn(
                "session",
                new TableColumn({
                    name: "requestedConfigurationIds",
                    type: "json",
                    isNullable: true,
                }),
            );
        }
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        const session = await queryRunner.getTable("session");
        if (session?.findColumnByName("requestedConfigurationIds")) {
            await queryRunner.dropColumn(
                "session",
                "requestedConfigurationIds",
            );
        }
    }
}
