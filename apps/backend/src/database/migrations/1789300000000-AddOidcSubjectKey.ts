import {
    type MigrationInterface,
    type QueryRunner,
    TableColumn,
} from "typeorm";

/**
 * A key of its own for each OpenID Connect client's pairwise subjects:
 * `oidc_client.subjectKey` (encrypted) and `subjectKeyCreatedAt`. The
 * backend fills them at startup for clients that have a subject, with the
 * key derived from MASTER_SECRET they used until now, so no `sub` changes.
 */
export class AddOidcSubjectKey1789300000000 implements MigrationInterface {
    name = "AddOidcSubjectKey1789300000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("oidc_client");
        if (!table) {
            console.log(
                "[Migration] oidc_client table not found — skipping subject key.",
            );
            return;
        }
        if (!table.findColumnByName("subjectKey")) {
            await queryRunner.addColumn(
                "oidc_client",
                new TableColumn({
                    name: "subjectKey",
                    type: "text",
                    isNullable: true,
                }),
            );
        }
        if (!table.findColumnByName("subjectKeyCreatedAt")) {
            await queryRunner.addColumn(
                "oidc_client",
                new TableColumn({
                    name: "subjectKeyCreatedAt",
                    type: "bigint",
                    isNullable: true,
                }),
            );
        }
        console.log("[Migration] Added subject key columns to oidc_client.");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("oidc_client");
        if (table?.findColumnByName("subjectKeyCreatedAt")) {
            await queryRunner.dropColumn("oidc_client", "subjectKeyCreatedAt");
        }
        if (table?.findColumnByName("subjectKey")) {
            await queryRunner.dropColumn("oidc_client", "subjectKey");
        }
    }
}
