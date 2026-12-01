import {
    PostgreSqlContainer,
    type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { DataSource } from "typeorm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { AddWebhookOutbox1787600000000 } from "../../src/database/migrations/1787600000000-AddWebhookOutbox.js";
import { describeWithContainers } from "../container-runtime.js";
import {
    webhookOutboxStoreContract,
    webhookOutboxStoreEntities,
} from "./webhook-outbox-store.contract.js";

describeWithContainers("PostgreSQL webhook outbox", () => {
    let db: DataSource;
    let container: StartedPostgreSqlContainer;
    beforeAll(async () => {
        container = await new PostgreSqlContainer("postgres:16-alpine").start();
        db = await new DataSource({
            type: "postgres",
            url: container.getConnectionUri(),
            entities: webhookOutboxStoreEntities,
            synchronize: true,
        }).initialize();
    }, 60_000);
    afterAll(async () => {
        if (db?.isInitialized) await db.destroy();
        await container?.stop();
    });

    test("AddWebhookOutbox1787600000000 creates the tables as the entities describe them", async () => {
        const queryRunner = db.createQueryRunner();
        const migration = new AddWebhookOutbox1787600000000();
        await migration.down(queryRunner);
        await migration.up(queryRunner);
        await migration.up(queryRunner);
        const drift = await db.driver.createSchemaBuilder().log();
        expect(drift.upQueries.map((query) => query.query)).toEqual([]);
        await queryRunner.release();
    });

    webhookOutboxStoreContract(() => db);
});
