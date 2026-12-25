import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
    webhookEndpointOfferUseContract,
    webhookEndpointOfferUseEntities,
} from "../../test/webhook/webhook-endpoint-offer-use.contract.js";
import { AddWebhookEndpointOfferUse1790400000000 } from "./migrations/1790400000000-AddWebhookEndpointOfferUse.js";

describe("Webhook endpoints that offers name (SQLite)", () => {
    let dataSource: DataSource;

    beforeAll(async () => {
        dataSource = await new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: webhookEndpointOfferUseEntities,
            synchronize: true,
        }).initialize();
    });

    afterAll(() => dataSource?.destroy());

    webhookEndpointOfferUseContract(() => dataSource);

    test("leaves a fresh database to the baseline", async () => {
        const fresh = await new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
        }).initialize();
        const queryRunner = fresh.createQueryRunner();
        await new AddWebhookEndpointOfferUse1790400000000().up(queryRunner);
        expect(await queryRunner.hasTable("webhook_endpoint_offer_use")).toBe(
            false,
        );
        await queryRunner.release();
        await fresh.destroy();
    });
});
