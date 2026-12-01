import { DataSource } from "typeorm";
import { afterEach, describe, expect, test } from "vitest";
import { RegisterEventEntity } from "../event-register/entities/register-event.entity.js";
import { AddEventRegister1787500000000 } from "./migrations/1787500000000-AddEventRegister.js";

describe("AddEventRegister1787500000000", () => {
    let dataSource: DataSource | undefined;

    afterEach(async () => {
        await dataSource?.destroy();
        dataSource = undefined;
    });

    test("creates the table the entity expects, idempotently, and drops it again", async () => {
        dataSource = new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: [RegisterEventEntity],
        });
        await dataSource.initialize();
        const queryRunner = dataSource.createQueryRunner();
        const migration = new AddEventRegister1787500000000();

        await migration.up(queryRunner);
        await migration.up(queryRunner);

        const table = await queryRunner.getTable("register_event");
        expect(table?.indices.map((index) => index.name).sort()).toEqual([
            "IDX_register_event_tenant_session",
            "IDX_register_event_tenant_timestamp",
            "UQ_register_event_tenant_sequence",
        ]);
        // Nothing for synchronize to change: the migration matches the entity.
        const pending = await dataSource.driver.createSchemaBuilder().log();
        expect(pending.upQueries.map((query) => query.query)).toEqual([]);

        await migration.down(queryRunner);
        expect(await queryRunner.getTable("register_event")).toBeUndefined();
        await queryRunner.release();
    });
});
