import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DataSource, MigrationInterface } from "typeorm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { describeWithContainers } from "../container-runtime.js";
import { createPostgresDatabase, type PostgresDatabase } from "./postgres.js";

/**
 * Tests a migration that adds one nullable column to `session`: on SQLite and
 * PostgreSQL it keeps the rows, is idempotent and reversible.
 */
export function describeNullableSessionColumn(
    name: string,
    migration: MigrationInterface,
    column: string,
) {
    const sessionId = "00000000-0000-4000-8000-000000000001";
    describeNullableColumn(name, migration, {
        table: "session",
        column,
        entities: async () => {
            const [
                { Session },
                { SessionLogEntry },
                { TenantEntity },
                { ClientEntity },
            ] = await Promise.all([
                import("../../src/session/entities/session.entity.js"),
                import(
                    "../../src/session/entities/session-log-entry.entity.js"
                ),
                import("../../src/auth/tenant/entities/tenant.entity.js"),
                import("../../src/auth/client/entities/client.entity.js"),
            ]);
            return [Session, SessionLogEntry, TenantEntity, ClientEntity];
        },
        seed: [
            `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
            `INSERT INTO "session" ("id", "tenantId") VALUES ('${sessionId}', 't')`,
        ],
        row: `"id" = '${sessionId}'`,
    });
}

export function describeNullableColumn(
    name: string,
    migration: MigrationInterface,
    options: {
        table: string;
        column: string;
        entities: () => Promise<Function[]>;
        seed: string[];
        row: string;
        /** Extra checks on the migrated schema, before `down()`. */
        afterUp?: (dataSource: DataSource) => Promise<void>;
        /**
         * For a NOT NULL column with a default: the value the seeded row
         * reads back per database. Unset, the column is nullable and reads
         * null.
         */
        defaultValue?: { sqlite: unknown; postgres: unknown };
    },
) {
    const { table, column } = options;
    describe(name, () => {
        async function schemaBefore(
            dataSourceOptions:
                | { type: "better-sqlite3"; database: string }
                | { type: "postgres"; url: string },
        ): Promise<{
            dataSource: DataSource;
            driftAfterSynchronize: string[];
        }> {
            const dataSource = new DataSource({
                ...dataSourceOptions,
                entities: await options.entities(),
                synchronize: true,
                logging: false,
            });
            await dataSource.initialize();
            const driftAfterSynchronize = await drift(dataSource);

            const queryRunner = dataSource.createQueryRunner();
            await migration.down(queryRunner);
            await queryRunner.release();
            for (const query of options.seed) {
                await dataSource.query(query);
            }
            return { dataSource, driftAfterSynchronize };
        }

        const drift = async (dataSource: DataSource) =>
            (await dataSource.driver.createSchemaBuilder().log()).upQueries
                .map((query) => query.query)
                .sort();

        async function expectAddedAndReversible(
            dataSource: DataSource,
            driftAfterSynchronize: string[],
        ) {
            const queryRunner = dataSource.createQueryRunner();
            expect(
                (await queryRunner.getTable(table))?.findColumnByName(column),
            ).toBeUndefined();

            await migration.up(queryRunner);
            await migration.up(queryRunner);

            const added = (await queryRunner.getTable(table))?.findColumnByName(
                column,
            );
            const expected = options.defaultValue
                ? dataSource.options.type === "postgres"
                    ? options.defaultValue.postgres
                    : options.defaultValue.sqlite
                : null;
            expect(added?.isNullable).toBe(!options.defaultValue);
            await expect(
                dataSource.query(
                    `SELECT "${column}" FROM "${table}" WHERE ${options.row}`,
                ),
            ).resolves.toEqual([{ [column]: expected }]);
            // SQLite always rebuilds the table here; only the column order
            // differs, so the drift check is for PostgreSQL.
            if (dataSource.options.type === "postgres") {
                expect(await drift(dataSource)).toEqual(driftAfterSynchronize);
            }
            await options.afterUp?.(dataSource);

            await migration.down(queryRunner);
            expect(
                (await queryRunner.getTable(table))?.findColumnByName(column),
            ).toBeUndefined();
            await queryRunner.release();
        }

        describe("SQLite", () => {
            let dataSource: DataSource;
            let driftAfterSynchronize: string[];
            let tmpDir: string;

            beforeAll(async () => {
                tmpDir = mkdtempSync(join(tmpdir(), "eudiplo-migration-test-"));
                ({ dataSource, driftAfterSynchronize } = await schemaBefore({
                    type: "better-sqlite3",
                    database: join(tmpDir, "test.db"),
                }));
            }, 30_000);

            afterAll(async () => {
                await dataSource?.destroy();
                if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
            });

            test("adds the column, keeps the rows, is idempotent and reversible", async () => {
                await expectAddedAndReversible(
                    dataSource,
                    driftAfterSynchronize,
                );
            });
        });

        describeWithContainers("PostgreSQL", () => {
            let dataSource: DataSource;
            let driftAfterSynchronize: string[];
            let postgresContainer: PostgresDatabase;

            beforeAll(async () => {
                postgresContainer = await createPostgresDatabase();
                ({ dataSource, driftAfterSynchronize } = await schemaBefore({
                    type: "postgres",
                    url: postgresContainer.getConnectionUri(),
                }));
            }, 60_000);

            afterAll(async () => {
                await dataSource?.destroy();
                await postgresContainer?.stop();
            });

            test("adds the column, keeps the rows, is idempotent and reversible", async () => {
                await expectAddedAndReversible(
                    dataSource,
                    driftAfterSynchronize,
                );
            });
        });
    });
}
