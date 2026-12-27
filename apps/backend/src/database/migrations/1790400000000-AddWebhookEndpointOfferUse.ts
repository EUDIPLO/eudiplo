import {
    type MigrationInterface,
    type QueryRunner,
    Table,
    TableForeignKey,
} from "typeorm";

const TABLE = "webhook_endpoint_offer_use";

/**
 * `webhook_endpoint_offer_use` holds the webhook endpoint IDs that credential
 * offers have named, so that only a caller who manages issuance changes them.
 * Filled from what is stored: issuance sessions and issuance events,
 * delivered ones too, since they prove the same use until their retention
 * ends. IDs without an endpoint are marked too: a deleted endpoint cannot be
 * told from one that never existed. An earlier use that left neither cannot be recovered.
 */
export class AddWebhookEndpointOfferUse1790400000000
    implements MigrationInterface
{
    name = "AddWebhookEndpointOfferUse1790400000000";

    async up(queryRunner: QueryRunner): Promise<void> {
        // Fresh install: the baseline creates the schema from the entities.
        if (!(await queryRunner.hasTable("tenant_entity"))) return;
        if (!(await queryRunner.hasTable(TABLE))) {
            await queryRunner.createTable(
                new Table({
                    name: TABLE,
                    columns: [
                        { name: "tenantId", type: "varchar", isPrimary: true },
                        {
                            name: "endpointId",
                            type: "varchar",
                            isPrimary: true,
                        },
                    ],
                    foreignKeys: [
                        new TableForeignKey({
                            columnNames: ["tenantId"],
                            referencedTableName: "tenant_entity",
                            referencedColumnNames: ["id"],
                            onDelete: "CASCADE",
                        }),
                    ],
                }),
                true,
            );
        }
        if (await queryRunner.hasTable("session")) {
            // Issuance sessions have no `requestId`.
            await this.fill(queryRunner, "session", `"requestId" IS NULL`);
        }
        if (await queryRunner.hasTable("webhook_event")) {
            await this.fill(
                queryRunner,
                "webhook_event",
                `"sessionType" = 'issuance'`,
            );
        }
    }

    private async fill(
        queryRunner: QueryRunner,
        source: string,
        condition: string,
    ): Promise<void> {
        await queryRunner.query(
            `INSERT INTO "${TABLE}" ("tenantId", "endpointId")
             SELECT DISTINCT "tenantId", "webhookEndpointId" FROM "${source}"
             WHERE "webhookEndpointId" IS NOT NULL AND ${condition}
               AND "tenantId" IN (SELECT "id" FROM "tenant_entity")
             ON CONFLICT DO NOTHING`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        if (await queryRunner.hasTable(TABLE)) {
            await queryRunner.dropTable(TABLE);
        }
    }
}
