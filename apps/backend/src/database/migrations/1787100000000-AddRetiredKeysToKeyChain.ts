import { MigrationInterface, QueryRunner, TableColumn } from "typeorm";

/**
 * Add the `retiredKeys` column to `key_chain`.
 *
 * It holds every signing key a rotation replaced, as public key and
 * certificate chain, until that chain expires, so that credentials the key
 * signed still verify for their whole lifetime. Up to 10.x a key chain kept
 * only the last replaced key, in the `previous*` columns, which stay as they
 * are.
 *
 * The previous key of those columns is not copied here: its JWK is encrypted
 * at rest, holds the private key for the `db` provider, and its `kid` is not
 * in the certificate. The backend folds it into the list when it reads the
 * key chain, and stores its public part in this column with the daily
 * rotation check or the next rotation, so nothing is lost and the migration
 * needs neither the data-at-rest key nor the private key.
 */
export class AddRetiredKeysToKeyChain1787100000000
    implements MigrationInterface
{
    name = "AddRetiredKeysToKeyChain1787100000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("key_chain");
        if (!table) {
            console.log("[Migration] key_chain table not found — skipping.");
            return;
        }

        if (!table.columns.some((c) => c.name === "retiredKeys")) {
            await queryRunner.addColumn(
                "key_chain",
                new TableColumn({
                    name: "retiredKeys",
                    type: "json",
                    isNullable: true,
                }),
            );
            console.log("[Migration] Added retiredKeys column to key_chain.");
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("key_chain");
        if (!table) return;

        if (table.columns.some((c) => c.name === "retiredKeys")) {
            await queryRunner.dropColumn("key_chain", "retiredKeys");
        }
    }
}
