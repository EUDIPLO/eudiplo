import { DataSource } from "typeorm";
import { afterEach, describe, expect, test } from "vitest";
import { webhookOutboxEntities } from "../../test/webhook/webhook-outbox-store.contract.js";
import { AddWebhookOutbox1787600000000 } from "./migrations/1787600000000-AddWebhookOutbox.js";

describe("AddWebhookOutbox1787600000000", () => {
    let dataSource: DataSource | undefined;

    afterEach(async () => {
        await dataSource?.destroy();
        dataSource = undefined;
    });

    const tables = [
        "webhook_event",
        "webhook_event_sequence",
        "webhook_endpoint_delivery",
    ];

    test("creates the tables as the entities describe them, idempotently, and drops them again", async () => {
        dataSource = new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: webhookOutboxEntities,
        });
        await dataSource.initialize();
        await dataSource.synchronize();
        const queryRunner = dataSource.createQueryRunner();
        const migration = new AddWebhookOutbox1787600000000();

        await migration.down(queryRunner);
        for (const table of tables) {
            expect(await queryRunner.hasTable(table)).toBe(false);
        }
        await migration.up(queryRunner);
        await migration.up(queryRunner);

        // Nothing left for synchronize to change: the migration created
        // what the entities describe.
        const drift = await dataSource.driver.createSchemaBuilder().log();
        expect(drift.upQueries.map((query) => query.query)).toEqual([]);

        await migration.down(queryRunner);
        for (const table of tables) {
            expect(await queryRunner.hasTable(table)).toBe(false);
        }
        await queryRunner.release();
    });

    test("leaves a fresh database to the baseline", async () => {
        dataSource = new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: webhookOutboxEntities,
        });
        await dataSource.initialize();
        const queryRunner = dataSource.createQueryRunner();

        await new AddWebhookOutbox1787600000000().up(queryRunner);

        for (const table of tables) {
            expect(await queryRunner.hasTable(table)).toBe(false);
        }
        await queryRunner.release();
    });
});
