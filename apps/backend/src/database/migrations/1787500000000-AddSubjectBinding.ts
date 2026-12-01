import { MigrationInterface, QueryRunner, TableColumn } from "typeorm";

/**
 * Add `credential_config.subjectBinding` (the subject-binding rule,
 * CredentialConfig config format v6) and `session.subjectBindings` (the
 * outcomes of the checks, as digests). Existing rows get null: no check.
 */
export class AddSubjectBinding1787500000000 implements MigrationInterface {
    name = "AddSubjectBinding1787500000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await this.addJsonColumn(
            queryRunner,
            "credential_config",
            "subjectBinding",
        );
        await this.addJsonColumn(queryRunner, "session", "subjectBindings");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        for (const [table, column] of [
            ["credential_config", "subjectBinding"],
            ["session", "subjectBindings"],
        ] as const) {
            const found = await queryRunner.getTable(table);
            if (found?.findColumnByName(column))
                await queryRunner.dropColumn(table, column);
        }
    }

    private async addJsonColumn(
        queryRunner: QueryRunner,
        tableName: string,
        column: string,
    ): Promise<void> {
        const table = await queryRunner.getTable(tableName);
        if (!table) {
            console.log(`[Migration] ${tableName} table not found — skipping.`);
            return;
        }
        if (table.findColumnByName(column)) return;
        await queryRunner.addColumn(
            tableName,
            new TableColumn({ name: column, type: "json", isNullable: true }),
        );
        console.log(`[Migration] Added ${column} column to ${tableName}.`);
    }
}
