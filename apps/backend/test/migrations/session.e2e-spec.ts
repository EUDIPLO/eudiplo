import { DataSource, MigrationInterface } from "typeorm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AddOauthBindingsToSession1782000000000 } from "../../src/database/migrations/1782000000000-AddOauthBindingsToSession.js";
import { ChangeSessionExpiresAtToTimestamp1784000000000 } from "../../src/database/migrations/1784000000000-ChangeSessionExpiresAtToTimestamp.js";
import { AddOfferLifetimeToIssuanceConfig1784100000000 } from "../../src/database/migrations/1784100000000-AddOfferLifetimeToIssuanceConfig.js";
import { AddSessionListFilters1784300000000 } from "../../src/database/migrations/1784300000000-AddSessionListFilters.js";
import { ChangeSessionOauthBindingsToTimestamp1784400000000 } from "../../src/database/migrations/1784400000000-ChangeSessionOauthBindingsToTimestamp.js";
import { describeWithContainers } from "../container-runtime.js";
import {
    createPostgresDatabase,
    type PostgresDatabase,
    useSharedPostgres,
} from "./postgres.js";

// All PostgreSQL suites of this file share one container (./postgres.ts).
useSharedPostgres();

describe("Migration tests: session", () => {
    /**
     * SQLite is covered by src/database/session-expiry-migration.spec.ts.
     * On PostgreSQL the type change must keep the stored values (TypeORM's
     * changeColumn would drop and re-add the column).
     */
    describe("ChangeSessionExpiresAtToTimestamp1784000000000", () => {
        describeWithContainers("PostgreSQL", () => {
            let dataSource: DataSource;
            let postgresContainer: PostgresDatabase;
            let driftAfterSynchronize: string[];
            const sessionId = "00000000-0000-4000-8000-000000000001";

            const drift = async () =>
                (await dataSource.driver.createSchemaBuilder().log()).upQueries
                    .map((query) => query.query)
                    .sort();
            const columnType = async (table: string, column: string) =>
                (
                    await dataSource.query(
                        `SELECT data_type FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`,
                        [table, column],
                    )
                )[0]?.data_type;

            beforeAll(async () => {
                const [
                    { Session },
                    { SessionLogEntry },
                    { TenantEntity },
                    { ClientEntity },
                    { IssuanceConfig },
                ] = await Promise.all([
                    import("../../src/session/entities/session.entity.js"),
                    import(
                        "../../src/session/entities/session-log-entry.entity.js"
                    ),
                    import("../../src/auth/tenant/entities/tenant.entity.js"),
                    import("../../src/auth/client/entities/client.entity.js"),
                    import(
                        "../../src/issuer/configuration/issuance/entities/issuance-config.entity.js"
                    ),
                ]);
                postgresContainer = await createPostgresDatabase();
                dataSource = new DataSource({
                    type: "postgres",
                    url: postgresContainer.getConnectionUri(),
                    entities: [
                        Session,
                        SessionLogEntry,
                        TenantEntity,
                        ClientEntity,
                        IssuanceConfig,
                    ],
                    synchronize: true,
                    logging: false,
                });
                await dataSource.initialize();
                driftAfterSynchronize = await drift();

                // Recreate the schema before the migrations.
                const queryRunner = dataSource.createQueryRunner();
                await new ChangeSessionExpiresAtToTimestamp1784000000000().down(
                    queryRunner,
                );
                await new AddOfferLifetimeToIssuanceConfig1784100000000().down(
                    queryRunner,
                );
                await queryRunner.release();
                await dataSource.query(
                    `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                );
                await dataSource.query(
                    `INSERT INTO "session" ("id", "tenantId", "expiresAt") VALUES ($1, 't', '2026-03-01')`,
                    [sessionId],
                );
                await dataSource.query(
                    `INSERT INTO "session_log_entry" ("sessionId", "level", "message") VALUES ($1, 'info', 'kept')`,
                    [sessionId],
                );
            }, 60_000);

            afterAll(async () => {
                await dataSource?.destroy();
                await postgresContainer?.stop();
            });

            test("starts from a date-only column without an offer lifetime", async () => {
                expect(await columnType("session", "expiresAt")).toBe("date");
                expect(
                    await columnType("issuance_config", "offerLifetimeSeconds"),
                ).toBeUndefined();
            });

            test("converts stored dates to midnight timestamps in place", async () => {
                const queryRunner = dataSource.createQueryRunner();
                await new ChangeSessionExpiresAtToTimestamp1784000000000().up(
                    queryRunner,
                );
                await new AddOfferLifetimeToIssuanceConfig1784100000000().up(
                    queryRunner,
                );
                await queryRunner.release();

                expect(await columnType("session", "expiresAt")).toBe(
                    "timestamp without time zone",
                );
                expect(
                    await columnType("issuance_config", "offerLifetimeSeconds"),
                ).toBe("integer");
                await expect(
                    dataSource.query(
                        `SELECT "expiresAt"::text AS "expiresAt" FROM "session" WHERE "id" = $1`,
                        [sessionId],
                    ),
                ).resolves.toEqual([{ expiresAt: "2026-03-01 00:00:00" }]);
                await expect(
                    dataSource.query(
                        `SELECT "message" FROM "session_log_entry"`,
                    ),
                ).resolves.toEqual([{ message: "kept" }]);
                expect(await drift()).toEqual(driftAfterSynchronize);
            });

            test("is idempotent and keeps the time of day", async () => {
                const queryRunner = dataSource.createQueryRunner();
                await new ChangeSessionExpiresAtToTimestamp1784000000000().up(
                    queryRunner,
                );
                await new AddOfferLifetimeToIssuanceConfig1784100000000().up(
                    queryRunner,
                );
                await queryRunner.release();
                expect(await drift()).toEqual(driftAfterSynchronize);

                const { Session } = await import(
                    "../../src/session/entities/session.entity.js"
                );
                const later = new Date("2026-03-01T10:15:30.250Z");
                await dataSource
                    .getRepository(Session)
                    .update(sessionId, { expiresAt: later });
                expect(
                    (
                        await dataSource
                            .getRepository(Session)
                            .findOneByOrFail({ id: sessionId })
                    ).expiresAt,
                ).toEqual(later);
            });
        });
    });

    describe("AddSessionListFilters1784300000000", () => {
        describeWithContainers("PostgreSQL", () => {
            let dataSource: DataSource;
            let postgresContainer: PostgresDatabase;
            let driftAfterSynchronize: string[];
            const sessionId = "00000000-0000-4000-8000-000000000001";

            const drift = async () =>
                (await dataSource.driver.createSchemaBuilder().log()).upQueries
                    .map((query) => query.query)
                    .sort();
            const indexes = async () =>
                (
                    await dataSource.query(
                        `SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'session' AND indexname LIKE 'IDX_session_%' ORDER BY indexname`,
                    )
                ).map(
                    (row: { indexname: string; indexdef: string }) =>
                        `${row.indexname}: ${row.indexdef.replace(/^.* USING btree /, "")}`,
                );

            beforeAll(async () => {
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
                postgresContainer = await createPostgresDatabase();
                dataSource = new DataSource({
                    type: "postgres",
                    url: postgresContainer.getConnectionUri(),
                    entities: [
                        Session,
                        SessionLogEntry,
                        TenantEntity,
                        ClientEntity,
                    ],
                    synchronize: true,
                    logging: false,
                });
                await dataSource.initialize();
                driftAfterSynchronize = await drift();

                // Recreate the schema before the migration.
                const queryRunner = dataSource.createQueryRunner();
                await new AddSessionListFilters1784300000000().down(
                    queryRunner,
                );
                await queryRunner.release();
                await dataSource.query(
                    `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                );
                await dataSource.query(
                    `INSERT INTO "session" ("id", "tenantId", "requestId") VALUES ($1, 't', 'age-check')`,
                    [sessionId],
                );
            }, 60_000);

            afterAll(async () => {
                await dataSource?.destroy();
                await postgresContainer?.stop();
            });

            test("adds the columns and indexes, keeps the rows and is idempotent", async () => {
                expect(await indexes()).toEqual([]);
                const queryRunner = dataSource.createQueryRunner();
                await new AddSessionListFilters1784300000000().up(queryRunner);
                await new AddSessionListFilters1784300000000().up(queryRunner);
                await queryRunner.release();

                expect(await indexes()).toEqual([
                    'IDX_session_tenant_created_at: ("tenantId", "createdAt")',
                    'IDX_session_tenant_reference: ("tenantId", reference)',
                    'IDX_session_tenant_request_id: ("tenantId", "requestId")',
                    'IDX_session_tenant_status: ("tenantId", status)',
                    'IDX_session_tenant_updated_at: ("tenantId", "updatedAt")',
                    'IDX_session_wallet_nonce: ("walletNonce")',
                ]);
                await expect(
                    dataSource.query(
                        `SELECT "requestId", "reference", "credentialConfigurationIds" FROM "session" WHERE "id" = $1`,
                        [sessionId],
                    ),
                ).resolves.toEqual([
                    {
                        requestId: "age-check",
                        reference: null,
                        credentialConfigurationIds: null,
                    },
                ]);
                expect(await drift()).toEqual(driftAfterSynchronize);
            });
        });
    });

    describe("AddOauthBindingsToSession1782000000000 and ChangeSessionOauthBindingsToTimestamp1784400000000", () => {
        describeWithContainers("PostgreSQL", () => {
            let dataSource: DataSource;
            let postgresContainer: PostgresDatabase;
            let driftAfterSynchronize: string[];
            const sessionId = "00000000-0000-4000-8000-000000000001";
            const columns = [
                "request_uri_expires_at",
                "authorization_code_expires_at",
            ];

            const drift = async () =>
                (await dataSource.driver.createSchemaBuilder().log()).upQueries
                    .map((query) => query.query)
                    .sort();
            const columnTypes = async () =>
                Promise.all(
                    columns.map(
                        async (column) =>
                            (
                                await dataSource.query(
                                    `SELECT data_type FROM information_schema.columns WHERE table_name = 'session' AND column_name = $1`,
                                    [column],
                                )
                            )[0]?.data_type,
                    ),
                );
            const run = async (...migrations: MigrationInterface[]) => {
                const queryRunner = dataSource.createQueryRunner();
                for (const migration of migrations) {
                    await migration.up(queryRunner);
                }
                await queryRunner.release();
            };

            beforeAll(async () => {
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
                postgresContainer = await createPostgresDatabase();
                dataSource = new DataSource({
                    type: "postgres",
                    url: postgresContainer.getConnectionUri(),
                    entities: [
                        Session,
                        SessionLogEntry,
                        TenantEntity,
                        ClientEntity,
                    ],
                    synchronize: true,
                    logging: false,
                });
                await dataSource.initialize();
                driftAfterSynchronize = await drift();

                // Recreate the schema before the migrations.
                const queryRunner = dataSource.createQueryRunner();
                await new AddOauthBindingsToSession1782000000000().down(
                    queryRunner,
                );
                await queryRunner.release();
                await dataSource.query(
                    `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                );
                await dataSource.query(
                    `INSERT INTO "session" ("id", "tenantId") VALUES ($1, 't')`,
                    [sessionId],
                );
            }, 60_000);

            afterAll(async () => {
                await dataSource?.destroy();
                await postgresContainer?.stop();
            });

            test("adds the expiry columns with the entity's type", async () => {
                expect(await columnTypes()).toEqual([undefined, undefined]);
                await run(new AddOauthBindingsToSession1782000000000());

                expect(await columnTypes()).toEqual([
                    "timestamp without time zone",
                    "timestamp without time zone",
                ]);
                expect(await drift()).toEqual(driftAfterSynchronize);
            });

            test("converts columns created with a time zone and keeps their instants", async () => {
                for (const column of columns) {
                    await dataSource.query(
                        `ALTER TABLE "session" ALTER COLUMN "${column}" TYPE timestamp with time zone`,
                    );
                }
                await dataSource.query(
                    `UPDATE "session" SET "request_uri_expires_at" = '2026-03-01T10:15:30.250Z', "authorization_code_expires_at" = '2026-03-01T10:16:00Z' WHERE "id" = $1`,
                    [sessionId],
                );

                await run(
                    new ChangeSessionOauthBindingsToTimestamp1784400000000(),
                    new ChangeSessionOauthBindingsToTimestamp1784400000000(),
                );

                expect(await columnTypes()).toEqual([
                    "timestamp without time zone",
                    "timestamp without time zone",
                ]);
                expect(await drift()).toEqual(driftAfterSynchronize);
                const { Session } = await import(
                    "../../src/session/entities/session.entity.js"
                );
                const session = await dataSource
                    .getRepository(Session)
                    .findOneByOrFail({ id: sessionId });
                expect(session.request_uri_expires_at).toEqual(
                    new Date("2026-03-01T10:15:30.250Z"),
                );
                expect(session.authorization_code_expires_at).toEqual(
                    new Date("2026-03-01T10:16:00Z"),
                );
            });
        });
    });
});
