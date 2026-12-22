import { DataSource } from "typeorm";
import { afterEach, describe, expect, test } from "vitest";
import { AddChainedAsSessionServer1790000000000 } from "./migrations/1790000000000-AddChainedAsSessionServer.js";

describe("AddChainedAsSessionServer1790000000000", () => {
    let dataSource: DataSource | undefined;

    afterEach(async () => {
        await dataSource?.destroy();
        dataSource = undefined;
    });

    test("adds the column idempotently, keeps rows, and drops it again", async () => {
        dataSource = await new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
        }).initialize();
        const queryRunner = dataSource.createQueryRunner();
        await queryRunner.query(
            'CREATE TABLE "chained_as_session" ("id" varchar PRIMARY KEY NOT NULL)',
        );
        await queryRunner.query(
            `INSERT INTO "chained_as_session" ("id") VALUES ('a')`,
        );
        const migration = new AddChainedAsSessionServer1790000000000();

        await migration.up(queryRunner);
        await migration.up(queryRunner);
        expect(
            await queryRunner.query('SELECT * FROM "chained_as_session"'),
        ).toEqual([{ id: "a", authorizationServer: null }]);

        await migration.down(queryRunner);
        const table = await queryRunner.getTable("chained_as_session");
        expect(table?.findColumnByName("authorizationServer")).toBeUndefined();
        await queryRunner.release();
    });
});
