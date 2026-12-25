import type { DataSource } from "typeorm";
import { afterEach, describe, expect, test } from "vitest";
import { AddWebhookEndpointSides1790400000000 } from "../../src/database/migrations/1790400000000-AddWebhookEndpointSides.js";
import { TypeOrmWebhookEndpointRepository } from "../../src/issuer/configuration/webhook-endpoint/adapters/typeorm-webhook-endpoint.repository.js";
import { WebhookEndpointEntity } from "../../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js";
import { credentialEntities } from "../persistence/credential-repository.contract.js";
import { sessionEntities } from "../session/session-repository.contract.js";
import { webhookOutboxEntities } from "./webhook-outbox-store.contract.js";

/** The tables the migration reads, and the endpoints it changes. */
export const webhookEndpointSidesMigrationEntities = [
    ...new Set([
        ...credentialEntities,
        ...sessionEntities,
        ...webhookOutboxEntities,
    ]),
];

/**
 * AddWebhookEndpointSides1790400000000 against a database that `createDb`
 * creates empty, with the schema of `webhookEndpointSidesMigrationEntities`.
 */
export function webhookEndpointSidesMigrationContract(
    createDb: () => Promise<DataSource>,
) {
    describe("AddWebhookEndpointSides1790400000000", () => {
        let db: DataSource;
        const migration = new AddWebhookEndpointSides1790400000000();

        afterEach(async () => {
            if (db?.isInitialized) await db.destroy();
        });

        const parameter = (index: number) =>
            db.options.type === "postgres" ? `$${index}` : "?";

        async function migrate(direction: "up" | "down") {
            const queryRunner = db.createQueryRunner();
            try {
                await migration[direction](queryRunner);
            } finally {
                await queryRunner.release();
            }
        }

        const drift = async () =>
            (await db.driver.createSchemaBuilder().log()).upQueries.map(
                (query) => query.query,
            );

        /** The schema before the migration, with endpoints `t`/<id>. */
        async function before(...ids: string[]) {
            db = await createDb();
            await migrate("down");
            await db.query(
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't'), ('u', 'u')`,
            );
            for (const id of ids) await endpoint("t", id);
        }

        const endpoint = (tenantId: string, id: string) =>
            db.query(
                `INSERT INTO "webhook_endpoint_entity" ("id", "tenantId", "name", "url", "auth") VALUES (${parameter(1)}, ${parameter(2)}, 'Hook', 'https://receiver.example', '{"type":"none"}')`,
                [id, tenantId],
            );

        const session = (
            id: string,
            tenantId: string,
            endpointId: string,
            requestId: string | null,
        ) =>
            db.query(
                `INSERT INTO "session" ("id", "tenantId", "webhookEndpointId", "requestId") VALUES (${parameter(1)}, ${parameter(2)}, ${parameter(3)}, ${parameter(4)})`,
                [id, tenantId, endpointId, requestId],
            );

        let sequence = 0;
        const event = (
            tenantId: string,
            endpointId: string,
            sessionType: "issuance" | "presentation",
            status: "pending" | "delivered" | "failed",
        ) =>
            db.query(
                `INSERT INTO "webhook_event" ("id", "tenantId", "sequence", "type", "occurredAt", "sessionType", "payload", "webhookEndpointId", "targetKey", "status", "nextAttemptAt", "retryUntil", "expiresAt") VALUES (${parameter(1)}, ${parameter(2)}, ${parameter(3)}, 'session.cancelled', 0, ${parameter(4)}, 'x', ${parameter(5)}, ${parameter(6)}, ${parameter(7)}, 0, 0, 0)`,
                [
                    `event-${++sequence}`,
                    tenantId,
                    sequence,
                    sessionType,
                    endpointId,
                    `endpoint:${endpointId}`,
                    status,
                ],
            );

        async function recorded(tenantId = "t") {
            const endpoints = await new TypeOrmWebhookEndpointRepository(
                db.getRepository(WebhookEndpointEntity),
            ).listForTenant(tenantId);
            return Object.fromEntries(
                endpoints.map(({ id, sides }) => [id, sides]),
            );
        }

        test("adds the column as the entity describes it, idempotently, and drops it again", async () => {
            db = await createDb();
            const driftAfterSynchronize = await drift();
            const hasColumn = async () => {
                const queryRunner = db.createQueryRunner();
                try {
                    return Boolean(
                        (
                            await queryRunner.getTable(
                                "webhook_endpoint_entity",
                            )
                        )?.findColumnByName("sides"),
                    );
                } finally {
                    await queryRunner.release();
                }
            };

            await migrate("down");
            expect(await hasColumn()).toBe(false);
            await migrate("down");

            await migrate("up");
            await migrate("up");
            expect(await hasColumn()).toBe(true);
            // Nothing left for synchronize to change.
            expect(await drift()).toEqual(driftAfterSynchronize);
        });

        test("records the issuance side on the endpoints that issuance uses", async () => {
            await before(
                "config-hook",
                "offer-hook",
                "pending-hook",
                "delivered-hook",
            );
            await db.query(
                `INSERT INTO "credential_config" ("id", "tenantId", "config", "fields", "webhookEndpointId") VALUES ('pid', 't', '{}', '[]', 'config-hook')`,
            );
            // An offer names an endpoint for its session alone.
            await session(
                "3f2a0000-0000-4000-8000-000000000001",
                "t",
                "offer-hook",
                null,
            );
            await event("t", "pending-hook", "issuance", "pending");
            // Its session is removed and its events are delivered: only
            // the stored event still shows that an offer named it.
            await event("t", "delivered-hook", "issuance", "delivered");
            // Another tenant has endpoints with the same IDs, which
            // nothing of its own names.
            const ids = [
                "config-hook",
                "offer-hook",
                "pending-hook",
                "delivered-hook",
            ];
            for (const id of ids) await endpoint("u", id);

            await migrate("up");

            expect(await recorded()).toEqual({
                "config-hook": ["issuance"],
                "offer-hook": ["issuance"],
                "pending-hook": ["issuance"],
                "delivered-hook": ["issuance"],
            });
            expect(await recorded("u")).toEqual(
                Object.fromEntries(ids.map((id) => [id, []])),
            );
        });

        test("reads only the tables that exist", async () => {
            await before("offer-hook", "unused-hook");
            await session(
                "3f2a0000-0000-4000-8000-000000000005",
                "t",
                "offer-hook",
                null,
            );
            // A database from before the webhook outbox.
            await db.query(`DROP TABLE "webhook_event"`);

            await migrate("up");

            expect(await recorded()).toEqual({
                "offer-hook": ["issuance"],
                "unused-hook": [],
            });
        });

        test("leaves the endpoints of the presentation side, unused ones and those of other tenants without a side", async () => {
            await before("verifier-hook", "unused-hook", "offer-hook");
            // The same IDs in another tenant, whose endpoints nothing names.
            await endpoint("u", "offer-hook");
            await endpoint("u", "unused-hook");
            await session(
                "3f2a0000-0000-4000-8000-000000000002",
                "t",
                "verifier-hook",
                "pid",
            );
            await event("t", "verifier-hook", "presentation", "failed");
            await session(
                "3f2a0000-0000-4000-8000-000000000003",
                "t",
                "offer-hook",
                null,
            );

            await migrate("up");

            expect(await recorded()).toEqual({
                "verifier-hook": [],
                "unused-hook": [],
                "offer-hook": ["issuance"],
            });
            expect(await recorded("u")).toEqual({
                "offer-hook": [],
                "unused-hook": [],
            });
        });

        test("keeps the sides recorded since when it runs again", async () => {
            await before("offer-hook", "verifier-hook");
            await migrate("up");
            const endpoints = new TypeOrmWebhookEndpointRepository(
                db.getRepository(WebhookEndpointEntity),
            );
            await endpoints.addSide("t", "verifier-hook", "presentation", []);
            // Named by an issuance session only after the migration.
            await session(
                "3f2a0000-0000-4000-8000-000000000004",
                "t",
                "verifier-hook",
                null,
            );

            await migrate("up");

            expect(await recorded()).toEqual({
                "offer-hook": [],
                "verifier-hook": ["presentation"],
            });
        });
    });
}
