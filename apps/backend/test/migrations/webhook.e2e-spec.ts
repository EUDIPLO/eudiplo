import "reflect-metadata";
import { DataSource } from "typeorm";
import { afterAll, beforeAll } from "vitest";
import { describeWithContainers } from "../container-runtime.js";
import { initializeTestEncryption } from "../persistence/test-encryption.js";
import {
    webhookEndpointOfferUseContract,
    webhookEndpointOfferUseEntities,
} from "../webhook/webhook-endpoint-offer-use.contract.js";
import {
    webhookEndpointSidesMigrationContract,
    webhookEndpointSidesMigrationEntities,
} from "../webhook/webhook-endpoint-sides-migration.contract.js";
import {
    createPostgresDatabase,
    type PostgresDatabase,
    useSharedPostgres,
} from "./postgres.js";

useSharedPostgres();

// On SQLite: src/database/webhook-endpoint-offer-use-migration.spec.ts.
describeWithContainers(
    "Webhook endpoints that offers name (PostgreSQL)",
    () => {
        let dataSource: DataSource;
        let database: PostgresDatabase;

        beforeAll(async () => {
            database = await createPostgresDatabase();
            dataSource = await new DataSource({
                type: "postgres",
                url: database.getConnectionUri(),
                entities: webhookEndpointOfferUseEntities,
                synchronize: true,
            }).initialize();
        }, 60_000);

        afterAll(async () => {
            await dataSource?.destroy();
            await database?.stop();
        });

        webhookEndpointOfferUseContract(() => dataSource);
    },
);

// On SQLite: src/database/webhook-endpoint-sides-migration.spec.ts.
describeWithContainers("Sides of webhook endpoints (PostgreSQL)", () => {
    const databases: PostgresDatabase[] = [];
    beforeAll(initializeTestEncryption);
    afterAll(async () => {
        await Promise.all(databases.map((database) => database.stop()));
    });

    // An empty database for each test: the contract closes its connection.
    webhookEndpointSidesMigrationContract(async () => {
        const database = await createPostgresDatabase();
        databases.push(database);
        return new DataSource({
            type: "postgres",
            url: database.getConnectionUri(),
            entities: webhookEndpointSidesMigrationEntities,
            synchronize: true,
        }).initialize();
    });
});
