import type { DataSource } from "typeorm";
import { afterEach, describe, expect, test } from "vitest";
import { AddWebhookEndpointSides1790500000000 } from "../../src/database/migrations/1790500000000-AddWebhookEndpointSides.js";
import { TypeOrmWebhookEndpointRepository } from "../../src/issuer/configuration/webhook-endpoint/adapters/typeorm-webhook-endpoint.repository.js";
import { WebhookEndpointEntity } from "../../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js";
import { webhookEndpointOfferUseEntities } from "./webhook-endpoint-offer-use.contract.js";

/** The table the migration reads, and the endpoints it changes. */
export const webhookEndpointSidesMigrationEntities = [
    ...new Set([...webhookEndpointOfferUseEntities, WebhookEndpointEntity]),
];

/**
 * AddWebhookEndpointSides1790500000000 against a database that `createDb`
 * creates empty, with the schema of `webhookEndpointSidesMigrationEntities`.
 */
export function webhookEndpointSidesMigrationContract(
    createDb: () => Promise<DataSource>,
) {
    describe("AddWebhookEndpointSides1790500000000", () => {
        let db: DataSource;
        const migration = new AddWebhookEndpointSides1790500000000();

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

        /** A credential offer of the tenant named the ID. */
        const offered = (tenantId: string, endpointId: string) =>
            db.query(
                `INSERT INTO "webhook_endpoint_offer_use" ("tenantId", "endpointId") VALUES (${parameter(1)}, ${parameter(2)})`,
                [tenantId, endpointId],
            );

        async function recorded(tenantId = "t") {
            const endpoints = await new TypeOrmWebhookEndpointRepository(
                db.getRepository(WebhookEndpointEntity),
            ).listForTenant(tenantId);
            return Object.fromEntries(
                endpoints.map(({ id, sides }) => [id, sides]),
            );
        }

        test("adds the column as the entity describes it, idempotently, and takes it away again", async () => {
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

        test("records the issuance side on the endpoints whose ID a credential offer named", async () => {
            await before("offer-hook", "unused-hook");
            await offered("t", "offer-hook");
            // Named by an offer, and its endpoint is gone since.
            await offered("t", "former-hook");
            // Another tenant has an endpoint with the same ID, which no
            // offer of its own named.
            await endpoint("u", "offer-hook");

            await migrate("up");

            expect(await recorded()).toEqual({
                "offer-hook": ["issuance"],
                "unused-hook": [],
            });
            expect(await recorded("u")).toEqual({ "offer-hook": [] });
        });

        test("records nothing in a database without the table of the offers", async () => {
            await before("unused-hook");
            const queryRunner = db.createQueryRunner();
            try {
                await queryRunner.dropTable("webhook_endpoint_offer_use");
            } finally {
                await queryRunner.release();
            }

            await migrate("up");

            expect(await recorded()).toEqual({ "unused-hook": [] });
        });

        test("keeps the sides recorded since when it runs again", async () => {
            await before("offer-hook", "verifier-hook");
            await migrate("up");
            const endpoints = new TypeOrmWebhookEndpointRepository(
                db.getRepository(WebhookEndpointEntity),
            );
            await endpoints.addSide("t", "verifier-hook", "presentation", []);
            // Named by an offer only after the migration.
            await offered("t", "verifier-hook");

            await migrate("up");

            expect(await recorded()).toEqual({
                "offer-hook": [],
                "verifier-hook": ["presentation"],
            });
        });
    });
}
