import { MigrationInterface, QueryRunner, TableColumn } from "typeorm";

/**
 * Add the `dropUnrequestedClaims` column to `presentation_config`.
 *
 * Existing rows get `false`: their results keep every presented claim.
 */
export class AddDropUnrequestedClaimsToPresentationConfig1790700000000
    implements MigrationInterface
{
    name = "AddDropUnrequestedClaimsToPresentationConfig1790700000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("presentation_config");
        if (!table) {
            console.log(
                "[Migration] presentation_config table not found — skipping.",
            );
            return;
        }

        if (!table.columns.some((c) => c.name === "dropUnrequestedClaims")) {
            await queryRunner.addColumn(
                "presentation_config",
                new TableColumn({
                    name: "dropUnrequestedClaims",
                    type: "boolean",
                    isNullable: false,
                    default: false,
                }),
            );
            console.log(
                "[Migration] Added dropUnrequestedClaims column to presentation_config.",
            );
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("presentation_config");
        if (!table) return;

        if (table.columns.some((c) => c.name === "dropUnrequestedClaims")) {
            await queryRunner.dropColumn(
                "presentation_config",
                "dropUnrequestedClaims",
            );
        }
    }
}
