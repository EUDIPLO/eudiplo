import {
    PostgreSqlContainer,
    type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { DataSource } from "typeorm";
import { afterAll, beforeAll } from "vitest";
import { describeWithContainers } from "../../container-runtime.js";
import {
    credentialWalletUnitEntities,
    credentialWalletUnitStoreContract,
} from "./credential-wallet-unit-store.contract.js";

describeWithContainers("PostgreSQL credential wallet unit store", () => {
    let db: DataSource;
    let container: StartedPostgreSqlContainer;
    beforeAll(async () => {
        container = await new PostgreSqlContainer("postgres:16-alpine").start();
        db = await new DataSource({
            type: "postgres",
            url: container.getConnectionUri(),
            entities: credentialWalletUnitEntities,
            synchronize: true,
        }).initialize();
    }, 60_000);
    afterAll(async () => {
        if (db?.isInitialized) await db.destroy();
        await container?.stop();
    });
    credentialWalletUnitStoreContract(() => db);
});
