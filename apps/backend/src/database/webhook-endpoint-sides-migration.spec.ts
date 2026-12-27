import { DataSource } from "typeorm";
import { beforeAll } from "vitest";
import { initializeTestEncryption } from "../../test/persistence/test-encryption.js";
import {
    webhookEndpointSidesMigrationContract,
    webhookEndpointSidesMigrationEntities,
} from "../../test/webhook/webhook-endpoint-sides-migration.contract.js";

beforeAll(initializeTestEncryption);

webhookEndpointSidesMigrationContract(() =>
    new DataSource({
        type: "better-sqlite3",
        database: ":memory:",
        entities: webhookEndpointSidesMigrationEntities,
        synchronize: true,
    }).initialize(),
);
