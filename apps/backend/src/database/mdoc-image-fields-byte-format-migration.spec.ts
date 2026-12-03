import { DataSource } from "typeorm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MdocImageFieldsByteFormat1788210000000 } from "./migrations/1788210000000-MdocImageFieldsByteFormat.js";

describe("MdocImageFieldsByteFormat1788210000000", () => {
    let dataSource: DataSource;

    beforeEach(async () => {
        dataSource = await new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
        }).initialize();
        await dataSource.query(
            `CREATE TABLE "credential_config" ("id" varchar NOT NULL, "tenantId" varchar NOT NULL, "config" text NOT NULL, "fields" text, PRIMARY KEY ("id", "tenantId"))`,
        );
        vi.spyOn(console, "log").mockImplementation(() => undefined);
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await dataSource.destroy();
    });

    const insert = (id: string, config: object, fields: unknown) =>
        dataSource.query(
            `INSERT INTO "credential_config" ("id", "tenantId", "config", "fields") VALUES (?, 't', ?, ?)`,
            [id, JSON.stringify(config), fields && JSON.stringify(fields)],
        );
    const fieldsOf = async (id: string) => {
        const [row] = await dataSource.query(
            `SELECT "fields" FROM "credential_config" WHERE "id" = ?`,
            [id],
        );
        return row.fields && JSON.parse(row.fields);
    };
    const run = () =>
        new MdocImageFieldsByteFormat1788210000000().up(
            dataSource.createQueryRunner(),
        );
    const mdl = { format: "mso_mdoc", docType: "org.iso.18013.5.1.mDL" };

    test("sets format byte on string image fields of mDOC configurations", async () => {
        await insert("mdl", mdl, [
            { path: ["family_name"], type: "string" },
            { path: ["portrait"], type: "string" },
        ]);
        await run();
        expect(await fieldsOf("mdl")).toEqual([
            { path: ["family_name"], type: "string" },
            { path: ["portrait"], type: "string", format: "byte" },
        ]);
        // Running it again changes nothing.
        await run();
        expect((await fieldsOf("mdl"))[1].format).toBe("byte");
    });

    test("leaves SD-JWT VC, other typings and empty fields alone, warning about refused fields", async () => {
        const sdJwt = [{ path: ["portrait"], type: "string" }];
        const array = [{ path: ["portrait"], type: "array" }];
        await insert("sd-jwt", { format: "dc+sd-jwt" }, sdJwt);
        await insert("array", mdl, array);
        await insert("none", mdl, null);
        await run();
        expect(await fieldsOf("sd-jwt")).toEqual(sdJwt);
        expect(await fieldsOf("array")).toEqual(array);
        expect(await fieldsOf("none")).toBeNull();
        expect(console.warn).toHaveBeenCalledWith(
            expect.stringContaining("t/array"),
        );
    });

    test("does nothing without the table", async () => {
        await dataSource.query(`DROP TABLE "credential_config"`);
        await expect(run()).resolves.toBeUndefined();
    });
});
