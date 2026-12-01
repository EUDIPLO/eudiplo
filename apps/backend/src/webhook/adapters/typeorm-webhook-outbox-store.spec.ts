import { DataSource } from "typeorm";
import { afterAll, beforeAll } from "vitest";
import {
    webhookOutboxEntities,
    webhookOutboxStoreContract,
} from "../../../test/webhook/webhook-outbox-store.contract.js";

let db: DataSource;

beforeAll(async () => {
    db = await new DataSource({
        type: "better-sqlite3",
        database: ":memory:",
        entities: webhookOutboxEntities,
        synchronize: true,
    }).initialize();
});

afterAll(async () => {
    if (db?.isInitialized) await db.destroy();
});

webhookOutboxStoreContract(() => db);

// The in-memory store of the unit tests must behave as this one.
webhookOutboxStoreContract();
