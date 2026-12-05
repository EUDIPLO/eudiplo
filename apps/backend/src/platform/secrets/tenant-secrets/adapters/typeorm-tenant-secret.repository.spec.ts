import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe } from "vitest";
import {
    tenantSecretEntities,
    tenantSecretRepositoryContract,
} from "../../../../../test/persistence/tenant-secret-repository.contract.js";
import { initializeTestEncryption } from "../../../../../test/persistence/test-encryption.js";

describe("SQLite tenant secret repository", () => {
    let db: DataSource;
    beforeAll(async () => {
        await initializeTestEncryption();
        db = await new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: tenantSecretEntities,
            synchronize: true,
        }).initialize();
    });
    afterAll(async () => {
        if (db?.isInitialized) await db.destroy();
    });
    tenantSecretRepositoryContract(() => db);
});
