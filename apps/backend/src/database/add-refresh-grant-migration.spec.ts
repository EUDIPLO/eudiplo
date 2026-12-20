import { DataSource } from "typeorm";
import { afterEach, describe, expect, test } from "vitest";
import { ClientEntity } from "../auth/client/entities/client.entity.js";
import { TenantEntity } from "../auth/tenant/entities/tenant.entity.js";
import { RefreshGrantEntity } from "../issuer/issuance/oid4vci/authorization/shared/entities/refresh-grant.entity.js";
import { AddRefreshGrant1789700000000 } from "./migrations/1789700000000-AddRefreshGrant.js";

describe("AddRefreshGrant1789700000000", () => {
    let dataSource: DataSource | undefined;

    afterEach(async () => {
        await dataSource?.destroy();
        dataSource = undefined;
    });

    test("creates the table the entity expects", async () => {
        dataSource = new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: [RefreshGrantEntity, TenantEntity, ClientEntity],
        });
        await dataSource.initialize();
        await dataSource.synchronize();
        const queryRunner = dataSource.createQueryRunner();
        await queryRunner.dropTable("refresh_grant");

        await new AddRefreshGrant1789700000000().up(queryRunner);

        const table = await queryRunner.getTable("refresh_grant");
        expect(table?.foreignKeys.map((key) => key.onDelete)).toEqual([
            "CASCADE",
        ]);
        // Nothing for synchronize to change: the migration matches the entity.
        const pending = await dataSource.driver.createSchemaBuilder().log();
        expect(pending.upQueries.map((query) => query.query)).toEqual([]);
        await queryRunner.release();
    });

    test("is idempotent and drops the table again", async () => {
        dataSource = new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
        });
        await dataSource.initialize();
        const queryRunner = dataSource.createQueryRunner();
        await queryRunner.query(
            'CREATE TABLE "tenant_entity" ("id" varchar PRIMARY KEY NOT NULL)',
        );
        const migration = new AddRefreshGrant1789700000000();

        await migration.up(queryRunner);
        await migration.up(queryRunner);
        expect(await queryRunner.hasTable("refresh_grant")).toBe(true);

        await migration.down(queryRunner);
        expect(await queryRunner.hasTable("refresh_grant")).toBe(false);
        await queryRunner.release();
    });
});
