import { MigrationInterface, QueryRunner, TableColumn } from "typeorm";

/**
 * Add the `allowOverasking` column to `presentation_config`.
 *
 * It replaces the `SKIP_OVERASKING_CHECK` environment variable: a
 * presentation configuration attaches a registration certificate that does
 * not authorize every requested credential only when it opts in itself.
 * Existing rows get `false`, so their certificates keep being checked for
 * overasking.
 */
export class AddAllowOveraskingToPresentationConfig1787200000000
    implements MigrationInterface
{
    name = "AddAllowOveraskingToPresentationConfig1787200000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("presentation_config");
        if (!table) {
            console.log(
                "[Migration] presentation_config table not found — skipping.",
            );
            return;
        }

        if (!table.columns.some((c) => c.name === "allowOverasking")) {
            await queryRunner.addColumn(
                "presentation_config",
                new TableColumn({
                    name: "allowOverasking",
                    type: "boolean",
                    isNullable: false,
                    default: false,
                }),
            );
            console.log(
                "[Migration] Added allowOverasking column to presentation_config.",
            );
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("presentation_config");
        if (!table) return;

        if (table.columns.some((c) => c.name === "allowOverasking")) {
            await queryRunner.dropColumn(
                "presentation_config",
                "allowOverasking",
            );
        }
    }
}
