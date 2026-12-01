import {
    PostgreSqlContainer,
    type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { DataSource } from "typeorm";
import { afterAll, beforeAll } from "vitest";
import { AddEventRegister1787500000000 } from "../../src/database/migrations/1787500000000-AddEventRegister.js";
import { RegisterEventEntity } from "../../src/event-register/entities/register-event.entity.js";
import { describeWithContainers } from "../container-runtime.js";
import { eventRegisterContract } from "./event-register.contract.js";

describeWithContainers("EventRegisterService on PostgreSQL", () => {
    let db: DataSource;
    let container: StartedPostgreSqlContainer;
    beforeAll(async () => {
        container = await new PostgreSqlContainer("postgres:16-alpine").start();
        // The table comes from the migration, so the contract also checks
        // that the migrated schema matches the entity.
        db = await new DataSource({
            type: "postgres",
            url: container.getConnectionUri(),
            entities: [RegisterEventEntity],
            migrations: [AddEventRegister1787500000000],
            synchronize: false,
        }).initialize();
        await db.runMigrations();
    }, 60_000);
    afterAll(async () => {
        if (db?.isInitialized) await db.destroy();
        await container?.stop();
    });
    eventRegisterContract(() => db);
});
