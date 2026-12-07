import {
    type MigrationInterface,
    type QueryRunner,
    Table,
    TableColumn,
    TableForeignKey,
} from "typeorm";

/**
 * Adds issuance policies (IssuancePolicy config format v1): the current
 * version of each policy in `issuance_policy_entity`, every version in
 * `issuance_policy_version_entity`, the `policyId` of credential
 * configurations (CredentialConfig v6), the policies a session issued
 * under (`session.issuancePolicies`) and the presentations of interactive
 * authorization a session completed (`session.completedPresentationConfigIds`). Existing rows get null: configurations
 * without a policy are issued as before.
 */
export class AddIssuancePolicy1787800000000 implements MigrationInterface {
    name = "AddIssuancePolicy1787800000000";

    async up(queryRunner: QueryRunner): Promise<void> {
        // Fresh install: the baseline creates the schema from the entities.
        if (!(await queryRunner.hasTable("tenant_entity"))) return;

        const isPostgres = queryRunner.connection.options.type === "postgres";
        // The types TypeORM derives from the entities, so an upgraded
        // database matches a fresh install.
        const timestamp = isPostgres ? "timestamp" : "datetime";
        const now = isPostgres ? "now()" : "datetime('now')";
        const tenantForeignKey = () =>
            new TableForeignKey({
                columnNames: ["tenantId"],
                referencedTableName: "tenant_entity",
                referencedColumnNames: ["id"],
                onDelete: "CASCADE",
                onUpdate: "NO ACTION",
            });
        if (!(await queryRunner.hasTable("issuance_policy_entity"))) {
            await queryRunner.createTable(
                new Table({
                    name: "issuance_policy_entity",
                    columns: [
                        { name: "id", type: "varchar", isPrimary: true },
                        { name: "tenantId", type: "varchar", isPrimary: true },
                        { name: "oid", type: "varchar" },
                        {
                            name: "description",
                            type: "varchar",
                            isNullable: true,
                        },
                        { name: "rules", type: "json" },
                        { name: "version", type: "int" },
                    ],
                    foreignKeys: [tenantForeignKey()],
                }),
                true,
            );
        }
        if (!(await queryRunner.hasTable("issuance_policy_version_entity"))) {
            await queryRunner.createTable(
                new Table({
                    name: "issuance_policy_version_entity",
                    columns: [
                        { name: "tenantId", type: "varchar", isPrimary: true },
                        { name: "policyId", type: "varchar", isPrimary: true },
                        { name: "version", type: "int", isPrimary: true },
                        { name: "oid", type: "varchar" },
                        {
                            name: "description",
                            type: "varchar",
                            isNullable: true,
                        },
                        { name: "rules", type: "json" },
                        { name: "createdAt", type: timestamp, default: now },
                    ],
                    foreignKeys: [tenantForeignKey()],
                }),
                true,
            );
        }
        const credentialConfig =
            await queryRunner.getTable("credential_config");
        if (
            credentialConfig &&
            !credentialConfig.findColumnByName("policyId")
        ) {
            await queryRunner.addColumn(
                "credential_config",
                new TableColumn({
                    name: "policyId",
                    type: "varchar",
                    isNullable: true,
                }),
            );
        }
        const session = await queryRunner.getTable("session");
        for (const name of [
            "issuancePolicies",
            "completedPresentationConfigIds",
        ]) {
            if (session && !session.findColumnByName(name)) {
                await queryRunner.addColumn(
                    "session",
                    new TableColumn({ name, type: "json", isNullable: true }),
                );
            }
        }
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        const session = await queryRunner.getTable("session");
        for (const name of [
            "completedPresentationConfigIds",
            "issuancePolicies",
        ]) {
            if (session?.findColumnByName(name)) {
                await queryRunner.dropColumn("session", name);
            }
        }
        const credentialConfig =
            await queryRunner.getTable("credential_config");
        if (credentialConfig?.findColumnByName("policyId")) {
            await queryRunner.dropColumn("credential_config", "policyId");
        }
        if (await queryRunner.hasTable("issuance_policy_version_entity")) {
            await queryRunner.dropTable("issuance_policy_version_entity");
        }
        if (await queryRunner.hasTable("issuance_policy_entity")) {
            await queryRunner.dropTable("issuance_policy_entity");
        }
    }
}
