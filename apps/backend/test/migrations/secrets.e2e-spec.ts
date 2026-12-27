import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AddTenantSecret1788600000000 } from "../../src/database/migrations/1788600000000-AddTenantSecret.js";
import { AddTenantKmsProviders1788700000000 } from "../../src/database/migrations/1788700000000-AddTenantKmsProviders.js";
import { AddTenantSecretSourceIdentity1788800000000 } from "../../src/database/migrations/1788800000000-AddTenantSecretSourceIdentity.js";
import { describeWithContainers } from "../container-runtime.js";
import {
    addTokensValidAfterContract,
    addTokensValidAfterEntities,
} from "../persistence/add-tokens-valid-after.contract.js";
import {
    encryptStoredSecretsContract,
    encryptStoredSecretsEntities,
} from "../persistence/encrypt-stored-secrets.contract.js";
import {
    hashAuthorizationCodesContract,
    hashAuthorizationCodesEntities,
} from "../persistence/hash-authorization-codes.contract.js";
import {
    redactAuditLogSecretsContract,
    redactAuditLogSecretsEntities,
} from "../persistence/redact-audit-log-secrets.contract.js";
import {
    separateFormerTenantsContract,
    separateFormerTenantsEntities,
} from "../persistence/separate-former-tenants.contract.js";
import {
    createPostgresDatabase,
    type PostgresDatabase,
    useSharedPostgres,
} from "./postgres.js";

// All PostgreSQL suites of this file share one container (./postgres.ts).
useSharedPostgres();

describe("Migration tests: secrets", () => {
    describe("AddTenantSecret1788600000000", () => {
        const migration = new AddTenantSecret1788600000000();
        const table = "tenant_secret_entity";

        const drift = async (dataSource: DataSource) =>
            (await dataSource.driver.createSchemaBuilder().log()).upQueries
                .map((query) => query.query)
                .sort();

        /** Schema from the entities, then the new table dropped again. */
        async function schemaBefore(
            options:
                | { type: "better-sqlite3"; database: string }
                | { type: "postgres"; url: string },
        ): Promise<{
            dataSource: DataSource;
            driftAfterSynchronize: string[];
        }> {
            const [{ TenantEntity }, { ClientEntity }, { TenantSecretEntity }] =
                await Promise.all([
                    import("../../src/auth/tenant/entities/tenant.entity.js"),
                    import("../../src/auth/client/entities/client.entity.js"),
                    import(
                        "../../src/platform/secrets/tenant-secrets/entities/tenant-secret.entity.js"
                    ),
                ]);
            const dataSource = new DataSource({
                ...options,
                entities: [TenantEntity, ClientEntity, TenantSecretEntity],
                synchronize: true,
                logging: false,
            });
            await dataSource.initialize();
            const driftAfterSynchronize = await drift(dataSource);

            const queryRunner = dataSource.createQueryRunner();
            await migration.down(queryRunner);
            await queryRunner.release();
            await dataSource.query(
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't'), ('u', 'u')`,
            );
            return { dataSource, driftAfterSynchronize };
        }

        async function expectCreatedAndReversible(
            dataSource: DataSource,
            driftAfterSynchronize: string[],
        ) {
            const queryRunner = dataSource.createQueryRunner();
            expect(await queryRunner.hasTable(table)).toBe(false);

            await migration.up(queryRunner);
            await migration.up(queryRunner);
            // The entity also has the column and index a later migration adds.
            await new AddTenantSecretSourceIdentity1788800000000().up(
                queryRunner,
            );

            // The table matches the entity, on PostgreSQL and SQLite.
            expect(await drift(dataSource)).toEqual(driftAfterSynchronize);
            const insert = (tenantId: string) =>
                dataSource.query(
                    `INSERT INTO "${table}" ("id", "tenantId", "source", "uses", "createdAt", "updatedAt") VALUES ('crm', '${tenantId}', '{"type":"stored"}', '[]', 1, 1)`,
                );
            // One secret per tenant and ID.
            await insert("t");
            await insert("u");
            await expect(insert("t")).rejects.toThrow();
            // Deleting a tenant deletes its secrets.
            await dataSource.query(
                `DELETE FROM "tenant_entity" WHERE "id" = 'u'`,
            );
            const rows: { tenantId: string; revision: number }[] =
                await dataSource.query(
                    `SELECT "tenantId", "revision" FROM "${table}"`,
                );
            expect(rows).toEqual([{ tenantId: "t", revision: 0 }]);

            await migration.down(queryRunner);
            expect(await queryRunner.hasTable(table)).toBe(false);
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
                // SQLite enforces ON DELETE CASCADE only with foreign keys on.
                await dataSource.query("PRAGMA foreign_keys = ON");
            }, 30_000);

            afterAll(async () => {
                await dataSource?.destroy();
                if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
            });

            test("creates the table idempotently and reversibly", async () => {
                await expectCreatedAndReversible(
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

            test("creates the table idempotently and reversibly", async () => {
                await expectCreatedAndReversible(
                    dataSource,
                    driftAfterSynchronize,
                );
            });
        });
    });

    describe("AddTenantSecretSourceIdentity1788800000000", () => {
        const migration = new AddTenantSecretSourceIdentity1788800000000();
        const table = "tenant_secret_entity";

        const drift = async (dataSource: DataSource) =>
            (await dataSource.driver.createSchemaBuilder().log()).upQueries
                .map((query) => query.query)
                .sort();

        /** Schema from the entities, then the column and index dropped again. */
        async function schemaBefore(
            options:
                | { type: "better-sqlite3"; database: string }
                | { type: "postgres"; url: string },
        ): Promise<{
            dataSource: DataSource;
            driftAfterSynchronize: string[];
        }> {
            const [{ TenantEntity }, { ClientEntity }, { TenantSecretEntity }] =
                await Promise.all([
                    import("../../src/auth/tenant/entities/tenant.entity.js"),
                    import("../../src/auth/client/entities/client.entity.js"),
                    import(
                        "../../src/platform/secrets/tenant-secrets/entities/tenant-secret.entity.js"
                    ),
                ]);
            const dataSource = new DataSource({
                ...options,
                entities: [TenantEntity, ClientEntity, TenantSecretEntity],
                synchronize: true,
                logging: false,
            });
            await dataSource.initialize();
            const driftAfterSynchronize = await drift(dataSource);

            const queryRunner = dataSource.createQueryRunner();
            await migration.down(queryRunner);
            await queryRunner.release();
            await dataSource.query(
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
            );
            const insert = (id: string, source: object) =>
                dataSource.query(
                    `INSERT INTO "${table}" ("id", "tenantId", "source", "uses", "createdAt", "updatedAt") VALUES ('${id}', 't', '${JSON.stringify(source)}', '[]', 1, 1)`,
                );
            await insert("env", { type: "env", name: "EUDIPLO_T__TOKEN" });
            await insert("vault", {
                type: "vault",
                mount: "kv",
                path: "eudiplo/t/crm",
                key: "token",
                version: 2,
            });
            await insert("stored", { type: "stored" });
            return { dataSource, driftAfterSynchronize };
        }

        async function expectAddedAndReversible(
            dataSource: DataSource,
            driftAfterSynchronize: string[],
        ) {
            const queryRunner = dataSource.createQueryRunner();
            await migration.up(queryRunner);
            await migration.up(queryRunner);

            // The column and index match the entity, on PostgreSQL and SQLite.
            expect(await drift(dataSource)).toEqual(driftAfterSynchronize);
            expect(
                await dataSource.query(
                    `SELECT "id", "sourceIdentity" FROM "${table}" ORDER BY "id"`,
                ),
            ).toEqual([
                { id: "env", sourceIdentity: "env:EUDIPLO_T__TOKEN" },
                { id: "stored", sourceIdentity: null },
                { id: "vault", sourceIdentity: "vault:kv/eudiplo/t/crm#token" },
            ]);

            await migration.down(queryRunner);
            expect(
                (await queryRunner.getTable(table))?.findColumnByName(
                    "sourceIdentity",
                ),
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

            test("adds and fills the column idempotently and reversibly", async () => {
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

            test("adds and fills the column idempotently and reversibly", async () => {
                await expectAddedAndReversible(
                    dataSource,
                    driftAfterSynchronize,
                );
            });
        });
    });

    describe("AddTenantKmsProviders1788700000000", () => {
        const migration = new AddTenantKmsProviders1788700000000();
        const table = "tenant_kms_config_entity";

        const drift = async (dataSource: DataSource) =>
            (await dataSource.driver.createSchemaBuilder().log()).upQueries
                .map((query) => query.query)
                .sort();

        /** Schema from the entities, then the new table dropped again. */
        async function schemaBefore(
            options:
                | { type: "better-sqlite3"; database: string }
                | { type: "postgres"; url: string },
        ): Promise<{
            dataSource: DataSource;
            driftAfterSynchronize: string[];
        }> {
            const [
                { TenantEntity },
                { ClientEntity },
                { TenantKmsConfigEntity },
            ] = await Promise.all([
                import("../../src/auth/tenant/entities/tenant.entity.js"),
                import("../../src/auth/client/entities/client.entity.js"),
                import(
                    "../../src/crypto/key/entities/tenant-kms-config.entity.js"
                ),
            ]);
            const dataSource = new DataSource({
                ...options,
                entities: [TenantEntity, ClientEntity, TenantKmsConfigEntity],
                synchronize: true,
                logging: false,
            });
            await dataSource.initialize();
            const driftAfterSynchronize = await drift(dataSource);

            const queryRunner = dataSource.createQueryRunner();
            await migration.down(queryRunner);
            await queryRunner.release();
            await dataSource.query(
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't'), ('u', 'u')`,
            );
            return { dataSource, driftAfterSynchronize };
        }

        async function expectCreatedAndReversible(
            dataSource: DataSource,
            driftAfterSynchronize: string[],
        ) {
            const queryRunner = dataSource.createQueryRunner();
            expect(await queryRunner.hasTable(table)).toBe(false);

            await migration.up(queryRunner);
            await migration.up(queryRunner);

            // The table matches the entity, on PostgreSQL and SQLite.
            expect(await drift(dataSource)).toEqual(driftAfterSynchronize);
            const insert = (tenantId: string) =>
                dataSource.query(
                    `INSERT INTO "${table}" ("tenantId", "config", "revision", "updatedAt") VALUES ('${tenantId}', NULL, 7, 1)`,
                );
            // One row per tenant.
            await insert("t");
            await insert("u");
            await expect(insert("t")).rejects.toThrow();
            // Deleting a tenant deletes its KMS configuration.
            await dataSource.query(
                `DELETE FROM "tenant_entity" WHERE "id" = 'u'`,
            );
            const rows: {
                tenantId: string;
                revision: number;
                fileImportedAt: unknown;
                fileImportError: unknown;
            }[] = await dataSource.query(
                `SELECT "tenantId", "revision", "fileImportedAt", "fileImportError" FROM "${table}"`,
            );
            expect(rows).toEqual([
                {
                    tenantId: "t",
                    revision: 7,
                    fileImportedAt: null,
                    fileImportError: null,
                },
            ]);

            await migration.down(queryRunner);
            expect(await queryRunner.hasTable(table)).toBe(false);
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
                // SQLite enforces ON DELETE CASCADE only with foreign keys on.
                await dataSource.query("PRAGMA foreign_keys = ON");
            }, 30_000);

            afterAll(async () => {
                await dataSource?.destroy();
                if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
            });

            test("creates the table idempotently and reversibly", async () => {
                await expectCreatedAndReversible(
                    dataSource,
                    driftAfterSynchronize,
                );
            });

            test("does nothing on a fresh install without tenant_entity", async () => {
                const fresh = new DataSource({
                    type: "better-sqlite3",
                    database: join(tmpDir, "fresh.db"),
                    logging: false,
                });
                await fresh.initialize();
                const queryRunner = fresh.createQueryRunner();
                await migration.up(queryRunner);
                expect(await queryRunner.hasTable(table)).toBe(false);
                await queryRunner.release();
                await fresh.destroy();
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

            test("creates the table idempotently and reversibly", async () => {
                await expectCreatedAndReversible(
                    dataSource,
                    driftAfterSynchronize,
                );
            });
        });
    });

    // The same contract runs on SQLite in the unit tests.
    describeWithContainers("Secret migrations on PostgreSQL", () => {
        let postgresContainer: PostgresDatabase;

        beforeAll(async () => {
            postgresContainer = await createPostgresDatabase();
        }, 60_000);

        afterAll(async () => {
            await postgresContainer?.stop();
        });

        encryptStoredSecretsContract(() =>
            new DataSource({
                type: "postgres",
                url: postgresContainer.getConnectionUri(),
                entities: encryptStoredSecretsEntities,
                synchronize: true,
                dropSchema: true,
            }).initialize(),
        );

        redactAuditLogSecretsContract(() =>
            new DataSource({
                type: "postgres",
                url: postgresContainer.getConnectionUri(),
                entities: redactAuditLogSecretsEntities,
                synchronize: true,
                dropSchema: true,
            }).initialize(),
        );

        hashAuthorizationCodesContract(() =>
            new DataSource({
                type: "postgres",
                url: postgresContainer.getConnectionUri(),
                entities: hashAuthorizationCodesEntities,
                synchronize: true,
                dropSchema: true,
            }).initialize(),
        );

        addTokensValidAfterContract(() =>
            new DataSource({
                type: "postgres",
                url: postgresContainer.getConnectionUri(),
                entities: addTokensValidAfterEntities,
                synchronize: true,
                dropSchema: true,
            }).initialize(),
        );

        separateFormerTenantsContract(() =>
            new DataSource({
                type: "postgres",
                url: postgresContainer.getConnectionUri(),
                entities: separateFormerTenantsEntities,
                synchronize: true,
                dropSchema: true,
            }).initialize(),
        );
    });
});
