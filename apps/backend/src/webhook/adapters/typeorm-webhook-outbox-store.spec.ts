import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
    webhookOutboxStoreContract,
    webhookOutboxStoreEntities,
} from "../../../test/webhook/webhook-outbox-store.contract.js";

let db: DataSource;

beforeAll(async () => {
    db = await new DataSource({
        type: "better-sqlite3",
        database: ":memory:",
        entities: webhookOutboxStoreEntities,
        synchronize: true,
    }).initialize();
});

afterAll(async () => {
    if (db?.isInitialized) await db.destroy();
});

describe("webhook_event schema", () => {
    it("refuses a second event with the same sequence of a tenant", async () => {
        const table = await db.createQueryRunner().getTable("webhook_event");
        const index = table?.indices.find(
            (candidate) => candidate.name === "IDX_webhook_event_sequence",
        );

        expect(index?.isUnique).toBe(true);
        expect(index?.columnNames).toEqual(["tenantId", "sequence"]);
    });
});

webhookOutboxStoreContract(() => db);

// The in-memory store of the unit tests must behave as this one.
webhookOutboxStoreContract();
