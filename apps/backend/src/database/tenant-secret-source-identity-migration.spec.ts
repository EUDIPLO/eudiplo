import { DataSource } from "typeorm";
import { afterEach, describe, expect, test } from "vitest";
import { AddTenantSecretSourceIdentity1788800000000 } from "./migrations/1788800000000-AddTenantSecretSourceIdentity.js";

describe("AddTenantSecretSourceIdentity1788800000000", () => {
    let dataSource: DataSource | undefined;

    afterEach(async () => {
        await dataSource?.destroy();
        dataSource = undefined;
    });

    const open = async () => {
        dataSource = new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
        });
        await dataSource.initialize();
        return dataSource.createQueryRunner();
    };

    test("fills in the identity of each source and indexes it, idempotently", async () => {
        const queryRunner = await open();
        // The table as AddTenantSecret1788600000000 creates it, in short.
        await queryRunner.query(
            `CREATE TABLE "tenant_secret_entity" ("id" varchar NOT NULL, "tenantId" varchar NOT NULL, "source" text NOT NULL, PRIMARY KEY ("id", "tenantId"))`,
        );
        const insert = `INSERT INTO "tenant_secret_entity" ("id", "tenantId", "source") VALUES (?, ?, ?)`;
        await queryRunner.query(insert, [
            "env",
            "acme",
            JSON.stringify({ type: "env", name: "EUDIPLO_ACME__TOKEN" }),
        ]);
        await queryRunner.query(insert, [
            "vault",
            "acme",
            JSON.stringify({
                type: "vault",
                mount: "kv",
                path: "eudiplo/acme/crm",
                key: "token",
                version: 3,
            }),
        ]);
        await queryRunner.query(insert, [
            "stored",
            "acme",
            JSON.stringify({ type: "stored" }),
        ]);
        const migration = new AddTenantSecretSourceIdentity1788800000000();

        await migration.up(queryRunner);
        await migration.up(queryRunner);

        expect(
            await queryRunner.query(
                `SELECT "id", "sourceIdentity" FROM "tenant_secret_entity" ORDER BY "id"`,
            ),
        ).toEqual([
            { id: "env", sourceIdentity: "env:EUDIPLO_ACME__TOKEN" },
            { id: "stored", sourceIdentity: null },
            // The version is not part of the identity.
            { id: "vault", sourceIdentity: "vault:kv/eudiplo/acme/crm#token" },
        ]);
        const indexOf = async () =>
            (await queryRunner.getTable("tenant_secret_entity"))?.indices.find(
                (index) =>
                    index.name === "IDX_tenant_secret_entity_tenant_source",
            );
        expect((await indexOf())?.columnNames).toEqual([
            "tenantId",
            "sourceIdentity",
        ]);

        await migration.down(queryRunner);
        expect(await indexOf()).toBeUndefined();
        expect(
            (
                await queryRunner.getTable("tenant_secret_entity")
            )?.findColumnByName("sourceIdentity"),
        ).toBeUndefined();
        await queryRunner.release();
    });

    test("skips a database without the table", async () => {
        const queryRunner = await open();
        await expect(
            new AddTenantSecretSourceIdentity1788800000000().up(queryRunner),
        ).resolves.toBeUndefined();
        await queryRunner.release();
    });
});
