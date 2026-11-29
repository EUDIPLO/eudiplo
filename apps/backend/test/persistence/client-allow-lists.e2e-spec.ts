import {
    PostgreSqlContainer,
    StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { NullEmptyClientAllowLists1787300000000 } from "../../src/database/migrations/1787300000000-NullEmptyClientAllowLists.js";
import { describeWithContainers } from "../container-runtime.js";

const clientEntities = () =>
    Promise.all([
        import("../../src/auth/tenant/entities/tenant.entity.js").then(
            (m) => m.TenantEntity,
        ),
        import("../../src/auth/client/entities/client.entity.js").then(
            (m) => m.ClientEntity,
        ),
    ]);

/**
 * The 11.0 allow-list upgrade on PostgreSQL, where the allow-lists are `json`
 * columns that the driver returns parsed. The SQLite case with a hand-made
 * table is covered by `src/database/client-allow-lists-migration.spec.ts`.
 */
describeWithContainers("NullEmptyClientAllowLists on PostgreSQL", () => {
    let dataSource: DataSource;
    let postgresContainer: StartedPostgreSqlContainer;

    beforeAll(async () => {
        postgresContainer = await new PostgreSqlContainer(
            "postgres:alpine",
        ).start();
        dataSource = new DataSource({
            type: "postgres",
            url: postgresContainer.getConnectionUri(),
            entities: await clientEntities(),
            synchronize: true,
            logging: false,
        });
        await dataSource.initialize();
    }, 60_000);

    afterAll(async () => {
        await dataSource?.destroy();
        await postgresContainer?.stop();
    });

    test("turns empty lists into null once and keeps listed IDs", async () => {
        await dataSource.query(
            `INSERT INTO "client_entity" ("clientId", "roles", "allowedPresentationConfigs", "allowedIssuanceConfigs") VALUES ($1, $2, $3, $4), ($5, $6, $7, $8)`,
            [
                "shop",
                JSON.stringify(["issuance:offer"]),
                JSON.stringify(["age"]),
                JSON.stringify([]),
                "verifier",
                JSON.stringify(["presentation:request"]),
                JSON.stringify([]),
                null,
            ],
        );
        const migration = new NullEmptyClientAllowLists1787300000000();
        const queryRunner = dataSource.createQueryRunner();

        await migration.up(queryRunner);
        await migration.up(queryRunner);
        await queryRunner.release();

        const rows = await dataSource.query(
            `SELECT "clientId", "allowedPresentationConfigs", "allowedIssuanceConfigs" FROM "client_entity" ORDER BY "clientId"`,
        );
        expect(rows).toEqual([
            {
                clientId: "shop",
                allowedPresentationConfigs: ["age"],
                allowedIssuanceConfigs: null,
            },
            {
                clientId: "verifier",
                allowedPresentationConfigs: null,
                allowedIssuanceConfigs: null,
            },
        ]);
    });
});

describe("NullEmptyClientAllowLists on SQLite", () => {
    test("clears empty lists in the json columns that TypeORM creates", async () => {
        const dataSource = await new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: await clientEntities(),
            synchronize: true,
        }).initialize();
        await dataSource.query(
            `INSERT INTO "client_entity" ("clientId", "roles", "allowedPresentationConfigs", "allowedIssuanceConfigs") VALUES (?, ?, ?, ?)`,
            [
                "shop",
                JSON.stringify(["issuance:offer"]),
                JSON.stringify([]),
                JSON.stringify(["pid"]),
            ],
        );
        const queryRunner = dataSource.createQueryRunner();

        await new NullEmptyClientAllowLists1787300000000().up(queryRunner);
        await queryRunner.release();

        const [row] = await dataSource.query(
            `SELECT "allowedPresentationConfigs", "allowedIssuanceConfigs" FROM "client_entity" WHERE "clientId" = ?`,
            ["shop"],
        );
        expect(row.allowedPresentationConfigs).toBeNull();
        expect(JSON.parse(row.allowedIssuanceConfigs)).toEqual(["pid"]);
        await dataSource.destroy();
    });
});
