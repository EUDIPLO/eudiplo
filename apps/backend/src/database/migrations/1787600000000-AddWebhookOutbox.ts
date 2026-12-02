import {
    type MigrationInterface,
    type QueryRunner,
    Table,
    TableForeignKey,
    TableIndex,
} from "typeorm";

/**
 * The webhook outbox:
 *
 * - `webhook_event`: every event a webhook receives, with its `event_id`,
 *   per-tenant `sequence`, encrypted body and delivery state, kept for
 *   `WEBHOOK_EVENT_RETENTION`.
 * - `webhook_event_sequence`: the last sequence of each tenant.
 * - `webhook_endpoint_delivery`: the signing secret and pause of a webhook
 *   endpoint.
 *
 * Only new tables; existing data is unchanged. Endpoints have no signing
 * secret until one is generated, so their deliveries stay unsigned.
 */
export class AddWebhookOutbox1787600000000 implements MigrationInterface {
    name = "AddWebhookOutbox1787600000000";

    async up(queryRunner: QueryRunner): Promise<void> {
        // Fresh install: the referenced tables do not exist yet, and the
        // baseline creates the schema from the entities.
        if (
            !(await queryRunner.hasTable("tenant_entity")) ||
            !(await queryRunner.hasTable("webhook_endpoint_entity"))
        ) {
            return;
        }
        const tenantForeignKey = () =>
            new TableForeignKey({
                columnNames: ["tenantId"],
                referencedTableName: "tenant_entity",
                referencedColumnNames: ["id"],
                onDelete: "CASCADE",
            });

        if (!(await queryRunner.hasTable("webhook_event"))) {
            await queryRunner.createTable(
                new Table({
                    name: "webhook_event",
                    columns: [
                        { name: "id", type: "varchar", isPrimary: true },
                        { name: "tenantId", type: "varchar" },
                        { name: "sequence", type: "integer" },
                        { name: "type", type: "varchar" },
                        { name: "occurredAt", type: "bigint" },
                        {
                            name: "sessionId",
                            type: "varchar",
                            isNullable: true,
                        },
                        { name: "sessionType", type: "varchar" },
                        {
                            name: "requestId",
                            type: "varchar",
                            isNullable: true,
                        },
                        {
                            name: "credentialConfigurationIds",
                            type: "json",
                            isNullable: true,
                        },
                        { name: "payload", type: "text" },
                        {
                            name: "webhookEndpointId",
                            type: "varchar",
                            isNullable: true,
                        },
                        {
                            name: "inlineWebhook",
                            type: "text",
                            isNullable: true,
                        },
                        { name: "targetKey", type: "varchar" },
                        { name: "status", type: "varchar" },
                        { name: "attempts", type: "integer", default: 0 },
                        { name: "nextAttemptAt", type: "bigint" },
                        { name: "retryUntil", type: "bigint" },
                        {
                            name: "leaseUntil",
                            type: "bigint",
                            isNullable: true,
                        },
                        {
                            name: "lastAttemptAt",
                            type: "bigint",
                            isNullable: true,
                        },
                        {
                            name: "lastError",
                            type: "varchar",
                            isNullable: true,
                        },
                        {
                            name: "deliveredAt",
                            type: "bigint",
                            isNullable: true,
                        },
                        { name: "expiresAt", type: "bigint" },
                    ],
                    foreignKeys: [tenantForeignKey()],
                    indices: [
                        new TableIndex({
                            name: "IDX_webhook_event_sequence",
                            columnNames: ["tenantId", "sequence"],
                            isUnique: true,
                        }),
                        new TableIndex({
                            name: "IDX_webhook_event_target",
                            columnNames: ["tenantId", "targetKey", "status"],
                        }),
                        new TableIndex({
                            name: "IDX_webhook_event_due",
                            columnNames: ["status", "nextAttemptAt"],
                        }),
                        new TableIndex({
                            name: "IDX_webhook_event_expires",
                            columnNames: ["expiresAt"],
                        }),
                    ],
                }),
                true,
            );
            console.log("[Migration] Created webhook_event table.");
        }

        if (!(await queryRunner.hasTable("webhook_event_sequence"))) {
            await queryRunner.createTable(
                new Table({
                    name: "webhook_event_sequence",
                    columns: [
                        { name: "tenantId", type: "varchar", isPrimary: true },
                        { name: "lastSequence", type: "integer", default: 0 },
                    ],
                    foreignKeys: [tenantForeignKey()],
                }),
                true,
            );
            console.log("[Migration] Created webhook_event_sequence table.");
        }

        if (!(await queryRunner.hasTable("webhook_endpoint_delivery"))) {
            await queryRunner.createTable(
                new Table({
                    name: "webhook_endpoint_delivery",
                    columns: [
                        { name: "tenantId", type: "varchar", isPrimary: true },
                        {
                            name: "endpointId",
                            type: "varchar",
                            isPrimary: true,
                        },
                        {
                            name: "signingSecret",
                            type: "text",
                            isNullable: true,
                        },
                        {
                            name: "pausedAt",
                            type: "bigint",
                            isNullable: true,
                        },
                        {
                            name: "pauseReason",
                            type: "varchar",
                            isNullable: true,
                        },
                    ],
                    foreignKeys: [
                        new TableForeignKey({
                            columnNames: ["endpointId", "tenantId"],
                            referencedTableName: "webhook_endpoint_entity",
                            referencedColumnNames: ["id", "tenantId"],
                            onDelete: "CASCADE",
                        }),
                    ],
                }),
                true,
            );
            console.log("[Migration] Created webhook_endpoint_delivery table.");
        }
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        for (const table of [
            "webhook_endpoint_delivery",
            "webhook_event_sequence",
            "webhook_event",
        ]) {
            if (await queryRunner.hasTable(table)) {
                await queryRunner.dropTable(table);
            }
        }
    }
}
