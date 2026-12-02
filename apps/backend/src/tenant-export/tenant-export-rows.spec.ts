import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe } from "vitest";
import {
    TENANT_EXPORT_CONTRACT_ENTITIES,
    tenantExportContract,
} from "../../test/persistence/tenant-export.contract.js";
import { initializeTestEncryption } from "../../test/persistence/test-encryption.js";

describe("keysetRows on SQLite", () => {
    let db: DataSource;
    beforeAll(async () => {
        await initializeTestEncryption();
        db = await new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: TENANT_EXPORT_CONTRACT_ENTITIES,
            synchronize: true,
        }).initialize();
    });
    afterAll(async () => {
        await db?.destroy();
    });
    tenantExportContract(() => db);
});
