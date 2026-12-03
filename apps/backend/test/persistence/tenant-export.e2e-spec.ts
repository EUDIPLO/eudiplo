import {
    PostgreSqlContainer,
    type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { DataSource } from "typeorm";
import { afterAll, beforeAll } from "vitest";
import { describeWithContainers } from "../container-runtime.js";
import {
    TENANT_EXPORT_CONTRACT_ENTITIES,
    tenantExportContract,
} from "./tenant-export.contract.js";
import { initializeTestEncryption } from "./test-encryption.js";

describeWithContainers("keysetRows on PostgreSQL", () => {
    let db: DataSource;
    let container: StartedPostgreSqlContainer;
    beforeAll(async () => {
        await initializeTestEncryption();
        container = await new PostgreSqlContainer("postgres:16-alpine").start();
        db = await new DataSource({
            type: "postgres",
            url: container.getConnectionUri(),
            entities: TENANT_EXPORT_CONTRACT_ENTITIES,
            synchronize: true,
        }).initialize();
    }, 60_000);
    afterAll(async () => {
        if (db?.isInitialized) await db.destroy();
        await container?.stop();
    });
    tenantExportContract(() => db);
});
