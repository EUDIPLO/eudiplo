import { MigrationInterface, QueryRunner, TableColumn } from "typeorm";

/**
 * Add the `events` column to `webhook_endpoint_entity`: the events a webhook
 * endpoint receives (WebhookEndpoint config format v2). Existing rows get
 * null, so they keep receiving the events they received before.
 */
export class AddEventsToWebhookEndpoint1787400000000
    implements MigrationInterface
{
    name = "AddEventsToWebhookEndpoint1787400000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("webhook_endpoint_entity");
        if (!table) {
            console.log(
                "[Migration] webhook_endpoint_entity table not found — skipping.",
            );
            return;
        }

        if (!table.findColumnByName("events")) {
            await queryRunner.addColumn(
                "webhook_endpoint_entity",
                new TableColumn({
                    name: "events",
                    type: "json",
                    isNullable: true,
                }),
            );
            console.log(
                "[Migration] Added events column to webhook_endpoint_entity.",
            );
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("webhook_endpoint_entity");
        if (!table) return;

        if (table.findColumnByName("events")) {
            await queryRunner.dropColumn("webhook_endpoint_entity", "events");
        }
    }
}
