import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { TenantEntity } from "../../src/auth/tenant/entities/tenant.entity.js";
import { AddWebhookEndpointOfferUse1790400000000 } from "../../src/database/migrations/1790400000000-AddWebhookEndpointOfferUse.js";
import { TypeOrmWebhookEndpointOfferUse } from "../../src/issuer/configuration/webhook-endpoint/adapters/typeorm-webhook-endpoint-offer-use.js";
import { WebhookEndpointEntity } from "../../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js";
import { WebhookEndpointOfferUseEntity } from "../../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint-offer-use.entity.js";
import { Session } from "../../src/session/entities/session.entity.js";
import { WebhookEventEntity } from "../../src/webhook/entities/webhook-event.entity.js";
import { initializeTestEncryption } from "../persistence/test-encryption.js";
import { webhookOutboxStoreEntities } from "./webhook-outbox-store.contract.js";

/** Entities of a database for {@link webhookEndpointOfferUseContract}. */
export const webhookEndpointOfferUseEntities = [
    ...webhookOutboxStoreEntities,
    WebhookEndpointOfferUseEntity,
];

/** The marks of webhook endpoints that offers name, and the migration that adds them. */
export function webhookEndpointOfferUseContract(db: () => DataSource) {
    beforeAll(initializeTestEncryption);

    beforeEach(async () => {
        for (const entity of [
            WebhookEndpointOfferUseEntity,
            WebhookEventEntity,
            Session,
            WebhookEndpointEntity,
            TenantEntity,
        ]) {
            await db()
                .getRepository<object>(entity)
                .createQueryBuilder()
                .delete()
                .execute();
        }
        for (const id of ["t", "u"]) {
            await db()
                .getRepository(TenantEntity)
                .insert({ id, name: id } as never);
        }
    });

    const offerUse = () =>
        new TypeOrmWebhookEndpointOfferUse(
            db().getRepository(WebhookEndpointOfferUseEntity),
            db().getRepository(WebhookEndpointEntity),
        );

    const insertEndpoint = (tenantId: string, id: string) =>
        db()
            .getRepository(WebhookEndpointEntity)
            .insert({
                id,
                tenantId,
                name: id,
                url: "https://shop.example/hook",
                auth: { type: "none" },
            } as never);

    const marks = async () =>
        (
            await db()
                .getRepository(WebhookEndpointOfferUseEntity)
                .find({ order: { tenantId: "ASC", endpointId: "ASC" } })
        ).map(({ tenantId, endpointId }) => `${tenantId}/${endpointId}`);

    describe("TypeOrmWebhookEndpointOfferUse", () => {
        test("marks an ID once per tenant and keeps the mark without the endpoint", async () => {
            const uses = offerUse();
            await insertEndpoint("t", "shop");

            expect(
                await Promise.all([
                    uses.mark("t", "shop"),
                    uses.mark("t", "shop"),
                ]),
            ).toEqual([true, true]);
            await db()
                .getRepository(WebhookEndpointEntity)
                .delete({ id: "shop", tenantId: "t" });
            // An offer may still name the deleted endpoint.
            expect(await uses.mark("t", "shop")).toBe(true);

            expect(await uses.isMarked("t", "shop")).toBe(true);
            expect(await uses.isMarked("u", "shop")).toBe(false);
            expect(await uses.isMarked("t", "other")).toBe(false);
            expect(await marks()).toEqual(["t/shop"]);
        });

        test("marks no ID the tenant has no endpoint under", async () => {
            await insertEndpoint("u", "shop");
            expect(await offerUse().mark("t", "shop")).toBe(false);
            expect(await offerUse().mark("t", "invented")).toBe(false);
            expect(await marks()).toEqual([]);
        });

        test("goes with the tenant", async () => {
            await insertEndpoint("u", "shop");
            await offerUse().mark("u", "shop");
            expect(await marks()).toEqual(["u/shop"]);
            await db().getRepository(TenantEntity).delete({ id: "u" });
            expect(await marks()).toEqual([]);
        });
    });

    describe("AddWebhookEndpointOfferUse1790400000000", () => {
        const drift = async () =>
            (await db().driver.createSchemaBuilder().log()).upQueries
                .map((query) => query.query)
                .sort();

        test("creates the table as the entity describes it, marks what stored sessions and issuance events name, idempotently, and drops it again", async () => {
            const session = (
                tenantId: string,
                webhookEndpointId: string | null,
                extra: object = {},
            ) =>
                db()
                    .getRepository(Session)
                    .insert({
                        id: randomUUID(),
                        tenantId,
                        status: "completed",
                        webhookEndpointId,
                        ...extra,
                    } as never);
            await session("t", "from-session");
            await session("t", "from-session");
            await session("u", "from-session");
            await session("t", null);
            await session("t", "presentation-session", { requestId: "pid" });
            let sequence = 0;
            const event = (
                webhookEndpointId: string | null,
                sessionType: string,
                status: string,
            ) =>
                db()
                    .getRepository(WebhookEventEntity)
                    .insert({
                        id: randomUUID(),
                        tenantId: "t",
                        sequence: ++sequence,
                        type: "session.cancelled",
                        occurredAt: new Date(),
                        sessionId: null,
                        sessionType,
                        requestId: null,
                        credentialConfigurationIds: null,
                        payload: {},
                        webhookEndpointId,
                        inlineWebhook: null,
                        targetKey: `endpoint:${webhookEndpointId}`,
                        status,
                        attempts: 1,
                        nextAttemptAt: new Date(),
                        retryUntil: new Date(),
                        expiresAt: new Date(),
                    } as never);
            await event("pending-event", "issuance", "pending");
            await event("failed-event", "issuance", "failed");
            await event("delivered-event", "issuance", "delivered");
            await event("presentation-event", "presentation", "failed");
            await event(null, "issuance", "pending");

            const before = await drift();
            const migration = new AddWebhookEndpointOfferUse1790400000000();
            const queryRunner = db().createQueryRunner();
            try {
                await migration.down(queryRunner);
                expect(
                    await queryRunner.hasTable("webhook_endpoint_offer_use"),
                ).toBe(false);

                await migration.up(queryRunner);
                await migration.up(queryRunner);

                expect(await drift()).toEqual(before);
                expect(await marks()).toEqual([
                    "t/delivered-event",
                    "t/failed-event",
                    "t/from-session",
                    "t/pending-event",
                    "u/from-session",
                ]);
            } finally {
                await queryRunner.release();
            }
        });
    });
}
