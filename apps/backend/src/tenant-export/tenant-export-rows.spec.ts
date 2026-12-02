import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
    TENANT_EXPORT_CONTRACT_ENTITIES,
    tenantExportContract,
} from "../../test/persistence/tenant-export.contract.js";
import { initializeTestEncryption } from "../../test/persistence/test-encryption.js";
import { Session } from "../session/entities/session.entity.js";
import { keysetRows } from "./keyset-rows.js";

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

    test("reads nothing for a tenant without rows", async () => {
        const batches: Session[][] = [];
        for await (const batch of keysetRows("unknown", {
            repository: db.getRepository(Session),
            keys: ["id"],
        }))
            batches.push(batch);
        expect(batches).toEqual([]);
    });
});
