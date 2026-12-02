import { MigrationInterface, QueryRunner, TableColumn } from "typeorm";

/**
 * Add `signedMetadata` to `issuance_config`: whether the Credential Issuer
 * metadata is signed, the access key chain that signs it and the lifetime
 * of the JWT. Nullable; existing configurations keep signing with the
 * default access key chain.
 */
export class AddSignedMetadataToIssuanceConfig1788300000000
    implements MigrationInterface
{
    name = "AddSignedMetadataToIssuanceConfig1788300000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("issuance_config");
        if (!table) {
            console.log(
                "[Migration] issuance_config table not found — skipping (schema may not exist yet).",
            );
            return;
        }
        if (table.findColumnByName("signedMetadata")) {
            console.log(
                "[Migration] signedMetadata column already exists — skipping.",
            );
            return;
        }

        await queryRunner.addColumn(
            "issuance_config",
            new TableColumn({
                name: "signedMetadata",
                type: "json",
                isNullable: true,
            }),
        );
        console.log(
            "[Migration] Added signedMetadata column to issuance_config.",
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("issuance_config");
        if (table?.findColumnByName("signedMetadata")) {
            await queryRunner.dropColumn("issuance_config", "signedMetadata");
        }
    }
}
