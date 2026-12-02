import { MigrationInterface, QueryRunner, TableColumn } from "typeorm";

/**
 * Add the `credentialHeaders` column to `key_chain` (issue #1765, item 1):
 * whether credentials signed with an attestation key chain carry `x5u` and
 * the certificate thumbprint (`x5t#S256`, mDOC `x5t`). Null keeps today's
 * headers.
 */
export class AddCredentialHeadersToKeyChain1788100000000
    implements MigrationInterface
{
    name = "AddCredentialHeadersToKeyChain1788100000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("key_chain");
        if (!table) return;
        if (!table.columns.some((c) => c.name === "credentialHeaders")) {
            await queryRunner.addColumn(
                "key_chain",
                new TableColumn({
                    name: "credentialHeaders",
                    type: "json",
                    isNullable: true,
                }),
            );
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("key_chain");
        if (table?.columns.some((c) => c.name === "credentialHeaders")) {
            await queryRunner.dropColumn("key_chain", "credentialHeaders");
        }
    }
}
