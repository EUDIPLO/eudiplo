import { DataSource } from "typeorm";
import { afterAll, beforeAll } from "vitest";
import { describeWithContainers } from "../container-runtime.js";
import { initializeTestEncryption } from "../persistence/test-encryption.js";
import {
    webhookEndpointSidesMigrationContract,
    webhookEndpointSidesMigrationEntities,
} from "../webhook/webhook-endpoint-sides-migration.contract.js";
import {
    createPostgresDatabase,
    type PostgresDatabase,
    useSharedPostgres,
} from "./postgres.js";

// The databases of this file share one container (postgres.ts).
useSharedPostgres();

describeWithContainers("PostgreSQL webhook endpoint sides", () => {
    const databases: PostgresDatabase[] = [];
    beforeAll(initializeTestEncryption);
    afterAll(async () => {
        await Promise.all(databases.map((database) => database.stop()));
    });

    // An empty database for each test: the contract destroys its connection.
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
