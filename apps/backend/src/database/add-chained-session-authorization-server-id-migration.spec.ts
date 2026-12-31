import { DataSource } from "typeorm";
import { afterEach, describe, expect, test } from "vitest";
import { AddChainedSessionAuthorizationServerId1790900000000 } from "./migrations/1790900000000-AddChainedSessionAuthorizationServerId.js";

describe("AddChainedSessionAuthorizationServerId1790900000000", () => {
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
        const migration =
            new AddChainedSessionAuthorizationServerId1790900000000();

        await migration.up(queryRunner);
        await migration.up(queryRunner);
        expect(
            await queryRunner.query('SELECT * FROM "chained_as_session"'),
        ).toEqual([
            {
                id: "a",
                authorizationServerId: null,
                authorizationServerUpstream: null,
                authorizationServerUpstreamClient: null,
            },
        ]);

        await migration.down(queryRunner);
        const table = await queryRunner.getTable("chained_as_session");
        expect(
            table?.findColumnByName("authorizationServerId"),
        ).toBeUndefined();
        expect(
            table?.findColumnByName("authorizationServerUpstream"),
        ).toBeUndefined();
        expect(
            table?.findColumnByName("authorizationServerUpstreamClient"),
        ).toBeUndefined();
        await queryRunner.release();
    });
});
