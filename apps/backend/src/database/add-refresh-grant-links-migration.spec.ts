import { DataSource } from "typeorm";
import { afterEach, describe, expect, test } from "vitest";
import { AddRefreshGrantLinks1789800000000 } from "./migrations/1789800000000-AddRefreshGrantLinks.js";

describe("AddRefreshGrantLinks1789800000000", () => {
    let dataSource: DataSource | undefined;

    afterEach(async () => {
        await dataSource?.destroy();
        dataSource = undefined;
    });

    async function withTables() {
        dataSource = new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
        });
        await dataSource.initialize();
        const queryRunner = dataSource.createQueryRunner();
        await queryRunner.query(
            'CREATE TABLE "session" ("id" varchar PRIMARY KEY NOT NULL)',
        );
        await queryRunner.query(
            'CREATE TABLE "status_mapping" ("tenantId" varchar NOT NULL, "sessionId" varchar NOT NULL)',
        );
        return queryRunner;
    }

    test("adds the columns and the index, idempotently", async () => {
        const queryRunner = await withTables();
        const migration = new AddRefreshGrantLinks1789800000000();

        await migration.up(queryRunner);
        await migration.up(queryRunner);

        const session = await queryRunner.getTable("session");
        expect(session?.findColumnByName("refreshGrantId")?.isNullable).toBe(
            true,
        );
        const mapping = await queryRunner.getTable("status_mapping");
        expect(mapping?.findColumnByName("refreshGrantId")?.isNullable).toBe(
            true,
        );
        expect(mapping?.findColumnByName("holdsRefreshGrant")?.isNullable).toBe(
            true,
        );
        expect(
            mapping?.indices.find(
                (index) =>
                    index.name === "IDX_status_mapping_tenant_refresh_grant",
            )?.columnNames,
        ).toEqual(["tenantId", "refreshGrantId"]);
        await queryRunner.release();
    });

    test("drops them again", async () => {
        const queryRunner = await withTables();
        const migration = new AddRefreshGrantLinks1789800000000();
        await migration.up(queryRunner);

        await migration.down(queryRunner);

        expect(
            (await queryRunner.getTable("session"))?.findColumnByName(
                "refreshGrantId",
            ),
        ).toBeUndefined();
        const mapping = await queryRunner.getTable("status_mapping");
        expect(mapping?.findColumnByName("refreshGrantId")).toBeUndefined();
        expect(mapping?.findColumnByName("holdsRefreshGrant")).toBeUndefined();
        expect(mapping?.indices).toEqual([]);
        await queryRunner.release();
    });
});
