import { DataSource } from "typeorm";
import { afterEach, describe, expect, test } from "vitest";
import { AddSessionClaimsExpireAt1789900000000 } from "./migrations/1789900000000-AddSessionClaimsExpireAt.js";

describe("AddSessionClaimsExpireAt1789900000000", () => {
    let dataSource: DataSource | undefined;

    afterEach(async () => {
        await dataSource?.destroy();
        dataSource = undefined;
    });

    async function withSessionTable() {
        dataSource = new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
        });
        await dataSource.initialize();
        const queryRunner = dataSource.createQueryRunner();
        await queryRunner.query(
            'CREATE TABLE "session" ("id" varchar PRIMARY KEY NOT NULL)',
        );
        return queryRunner;
    }

    test("adds the column and the index, idempotently", async () => {
        const queryRunner = await withSessionTable();
        const migration = new AddSessionClaimsExpireAt1789900000000();

        await migration.up(queryRunner);
        await migration.up(queryRunner);

        const session = await queryRunner.getTable("session");
        expect(session?.findColumnByName("claimsExpireAt")?.isNullable).toBe(
            true,
        );
        expect(
            session?.indices.find(
                (index) => index.name === "IDX_session_claims_expire_at",
            )?.columnNames,
        ).toEqual(["claimsExpireAt"]);
        await queryRunner.release();
    });

    test("drops them again", async () => {
        const queryRunner = await withSessionTable();
        const migration = new AddSessionClaimsExpireAt1789900000000();
        await migration.up(queryRunner);

        await migration.down(queryRunner);

        const session = await queryRunner.getTable("session");
        expect(session?.findColumnByName("claimsExpireAt")).toBeUndefined();
        expect(session?.indices).toEqual([]);
        await queryRunner.release();
    });
});
