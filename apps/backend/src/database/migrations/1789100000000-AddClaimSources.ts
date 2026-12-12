import { MigrationInterface, QueryRunner, TableColumn } from "typeorm";

/**
 * Add `credential_config.claimSources` (per-claim source rules,
 * CredentialConfig config format v11). Existing rows get null: claims come
 * from the attribute provider or the offer, as before.
 */
export class AddClaimSources1789100000000 implements MigrationInterface {
    name = "AddClaimSources1789100000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("credential_config");
        if (!table) {
            console.log(
                "[Migration] credential_config table not found — skipping.",
            );
            return;
        }
        if (table.findColumnByName("claimSources")) return;
        await queryRunner.addColumn(
            "credential_config",
            new TableColumn({
                name: "claimSources",
                type: "json",
                isNullable: true,
            }),
        );
        console.log("[Migration] Added claimSources to credential_config.");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("credential_config");
        if (table?.findColumnByName("claimSources"))
            await queryRunner.dropColumn("credential_config", "claimSources");
    }
}
