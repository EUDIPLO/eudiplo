import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe } from "vitest";
import {
    credentialWalletUnitEntities,
    credentialWalletUnitStoreContract,
} from "./credential-wallet-unit-store.contract.js";

describe("SQLite credential wallet unit store", () => {
    let db: DataSource;

    beforeAll(async () => {
        db = await new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: credentialWalletUnitEntities,
            synchronize: true,
        }).initialize();
    });

    afterAll(async () => {
        if (db?.isInitialized) await db.destroy();
    });

    credentialWalletUnitStoreContract(() => db);
});
