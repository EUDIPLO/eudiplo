import {
    type MigrationInterface,
    type QueryRunner,
    TableColumn,
} from "typeorm";

/**
 * Credential lifetime per offer (issue #1765, item 2):
 * `session.credentialLifetimes` holds the credential lifetime in seconds per
 * credential configuration ID that the offer set (null: the configured
 * lifetime applies). Additive; existing sessions keep the configured one.
 */
export class AddSessionCredentialLifetimes1788200000000
    implements MigrationInterface
{
    name = "AddSessionCredentialLifetimes1788200000000";

    async up(queryRunner: QueryRunner): Promise<void> {
        const session = await queryRunner.getTable("session");
        if (session && !session.findColumnByName("credentialLifetimes")) {
            await queryRunner.addColumn(
                "session",
                new TableColumn({
                    name: "credentialLifetimes",
                    type: "json",
                    isNullable: true,
                }),
            );
        }
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        const session = await queryRunner.getTable("session");
        if (session?.findColumnByName("credentialLifetimes")) {
            await queryRunner.dropColumn("session", "credentialLifetimes");
        }
    }
}
