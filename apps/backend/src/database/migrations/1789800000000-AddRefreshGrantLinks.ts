import {
    type MigrationInterface,
    type QueryRunner,
    TableColumn,
    TableIndex,
} from "typeorm";

const MAPPING_INDEX = "IDX_status_mapping_tenant_refresh_grant";

/**
 * Links issuance sessions and status entries to the sealed refresh grant
 * (`refreshTokenClaims: "token"`) they were issued under, so that a single
 * grant can be stopped: by revoking or suspending its credentials, or with
 * `POST /session/{id}/revoke-refresh`. `holdsRefreshGrant` keeps whether
 * the last status change other than a renewal left an entry revoked or
 * suspended. Existing rows stay unlinked.
 */
export class AddRefreshGrantLinks1789800000000 implements MigrationInterface {
    name = "AddRefreshGrantLinks1789800000000";

    async up(queryRunner: QueryRunner): Promise<void> {
        const session = await queryRunner.getTable("session");
        if (session && !session.findColumnByName("refreshGrantId")) {
            await queryRunner.addColumn(
                "session",
                new TableColumn({
                    name: "refreshGrantId",
                    type: "varchar",
                    isNullable: true,
                }),
            );
        }
        const mapping = await queryRunner.getTable("status_mapping");
        if (!mapping) return;
        if (!mapping.findColumnByName("refreshGrantId")) {
            await queryRunner.addColumn(
                "status_mapping",
                new TableColumn({
                    name: "refreshGrantId",
                    type: "varchar",
                    isNullable: true,
                }),
            );
        }
        if (!mapping.findColumnByName("holdsRefreshGrant")) {
            await queryRunner.addColumn(
                "status_mapping",
                new TableColumn({
                    name: "holdsRefreshGrant",
                    type: "boolean",
                    isNullable: true,
                }),
            );
        }
        const withColumn = await queryRunner.getTable("status_mapping");
        if (!withColumn?.indices.some((i) => i.name === MAPPING_INDEX)) {
            await queryRunner.createIndex(
                "status_mapping",
                new TableIndex({
                    name: MAPPING_INDEX,
                    columnNames: ["tenantId", "refreshGrantId"],
                }),
            );
        }
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        const mapping = await queryRunner.getTable("status_mapping");
        if (mapping?.indices.some((i) => i.name === MAPPING_INDEX)) {
            await queryRunner.dropIndex("status_mapping", MAPPING_INDEX);
        }
        if (mapping?.findColumnByName("holdsRefreshGrant")) {
            await queryRunner.dropColumn("status_mapping", "holdsRefreshGrant");
        }
        if (mapping?.findColumnByName("refreshGrantId")) {
            await queryRunner.dropColumn("status_mapping", "refreshGrantId");
        }
        const session = await queryRunner.getTable("session");
        if (session?.findColumnByName("refreshGrantId")) {
            await queryRunner.dropColumn("session", "refreshGrantId");
        }
    }
}
