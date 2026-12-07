import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe } from "vitest";
import { initializeTestEncryption } from "../persistence/test-encryption.js";
import {
    deferredTransactionEntities,
    deferredTransactionRepositoryContract,
} from "./deferred-transaction-repository.contract.js";

describe("SQLite deferred transaction repository", () => {
    let db: DataSource;

    beforeAll(async () => {
        await initializeTestEncryption();
        db = await new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: deferredTransactionEntities,
            synchronize: true,
        }).initialize();
    });

    afterAll(async () => {
        if (db?.isInitialized) await db.destroy();
    });

    deferredTransactionRepositoryContract(() => db);
});
