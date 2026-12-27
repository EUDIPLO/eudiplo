import "reflect-metadata";
import { DataSource } from "typeorm";
import { afterAll, beforeAll } from "vitest";
import { describeWithContainers } from "../container-runtime.js";
import {
    webhookEndpointOfferUseContract,
    webhookEndpointOfferUseEntities,
} from "../webhook/webhook-endpoint-offer-use.contract.js";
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
