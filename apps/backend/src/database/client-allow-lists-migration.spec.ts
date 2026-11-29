import { DataSource } from "typeorm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { NullEmptyClientAllowLists1787300000000 } from "./migrations/1787300000000-NullEmptyClientAllowLists.js";

describe("NullEmptyClientAllowLists1787300000000", () => {
    let dataSource: DataSource;

    beforeEach(async () => {
        dataSource = await new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
        }).initialize();
        await dataSource.query(
            `CREATE TABLE "client_entity" ("clientId" varchar PRIMARY KEY NOT NULL, "allowedPresentationConfigs" text, "allowedIssuanceConfigs" text)`,
        );
    });

    afterEach(async () => {
        await dataSource.destroy();
    });

    const insert = (
        clientId: string,
        presentation: string[] | null,
        issuance: string[] | null,
    ) =>
        dataSource.query(
            `INSERT INTO "client_entity" ("clientId", "allowedPresentationConfigs", "allowedIssuanceConfigs") VALUES (?, ?, ?)`,
            [
                clientId,
                presentation && JSON.stringify(presentation),
                issuance && JSON.stringify(issuance),
            ],
        );
    const stored = async (clientId: string) => {
        const [row] = await dataSource.query(
            `SELECT "allowedPresentationConfigs", "allowedIssuanceConfigs" FROM "client_entity" WHERE "clientId" = ?`,
            [clientId],
        );
        const parse = (value: string | null) => value && JSON.parse(value);
        return {
            presentation: parse(row.allowedPresentationConfigs),
            issuance: parse(row.allowedIssuanceConfigs),
        };
    };
    const run = () =>
        new NullEmptyClientAllowLists1787300000000().up(
            dataSource.createQueryRunner(),
        );

    test("turns empty lists into null and keeps the others", async () => {
        await insert("both-empty", [], []);
        await insert("issuance-empty", ["age"], []);
        await insert("listed", ["age"], ["pid"]);
        await insert("unlimited", null, null);

        await run();

        expect(await stored("both-empty")).toEqual({
            presentation: null,
            issuance: null,
        });
        expect(await stored("issuance-empty")).toEqual({
            presentation: ["age"],
            issuance: null,
        });
        expect(await stored("listed")).toEqual({
            presentation: ["age"],
            issuance: ["pid"],
        });
        expect(await stored("unlimited")).toEqual({
            presentation: null,
            issuance: null,
        });
    });

    test("changes nothing on a second run", async () => {
        await insert("shop", ["age"], []);
        await run();
        await run();
        expect(await stored("shop")).toEqual({
            presentation: ["age"],
            issuance: null,
        });
    });

    test("does nothing without the allow-list columns", async () => {
        const fresh = await new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
        }).initialize();
        await expect(
            new NullEmptyClientAllowLists1787300000000().up(
                fresh.createQueryRunner(),
            ),
        ).resolves.toBeUndefined();
        await fresh.destroy();
    });
});
