import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    PostgreSqlContainer,
    StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { DataSource, MigrationInterface } from "typeorm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { AddKeyUsageEntity1743000000000 } from "../src/database/migrations/1743000000000-AddKeyUsageEntity.js";
import { FlattenKeyUsageType1746000000000 } from "../src/database/migrations/1746000000000-FlattenKeyUsageType.js";
import { MigrateKeysToKeyChain1747000000000 } from "../src/database/migrations/1747000000000-MigrateKeysToKeyChain.js";
import { AddOauthBindingsToSession1782000000000 } from "../src/database/migrations/1782000000000-AddOauthBindingsToSession.js";
import { ChangeSessionExpiresAtToTimestamp1784000000000 } from "../src/database/migrations/1784000000000-ChangeSessionExpiresAtToTimestamp.js";
import { AddOfferLifetimeToIssuanceConfig1784100000000 } from "../src/database/migrations/1784100000000-AddOfferLifetimeToIssuanceConfig.js";
import { AddSessionListFilters1784300000000 } from "../src/database/migrations/1784300000000-AddSessionListFilters.js";
import { ChangeSessionOauthBindingsToTimestamp1784400000000 } from "../src/database/migrations/1784400000000-ChangeSessionOauthBindingsToTimestamp.js";
import { AddAccessKeyChainIdToSession1784900000000 } from "../src/database/migrations/1784900000000-AddAccessKeyChainIdToSession.js";
import { AddWalletAttestationStatusCheckMode1785000000000 } from "../src/database/migrations/1785000000000-AddWalletAttestationStatusCheckMode.js";
import { AddCancelReasonToSession1785100000000 } from "../src/database/migrations/1785100000000-AddCancelReasonToSession.js";
import { AddRelyingPartyContactToRegistrarConfig1785200000000 } from "../src/database/migrations/1785200000000-AddRelyingPartyContactToRegistrarConfig.js";
import { BackfillIssuanceWalletNonce1785300000000 } from "../src/database/migrations/1785300000000-BackfillIssuanceWalletNonce.js";
import { SeparatePresentationWalletReferences1785400000000 } from "../src/database/migrations/1785400000000-SeparatePresentationWalletReferences.js";
import { AddFederationTrustAnchor1785500000000 } from "../src/database/migrations/1785500000000-AddFederationTrustAnchor.js";
import { AddDefaultAccessKeyChainIdToTenant1785600000000 } from "../src/database/migrations/1785600000000-AddDefaultAccessKeyChainIdToTenant.js";
import { AddStatusUpdatedAtToStatusMapping1785700000000 } from "../src/database/migrations/1785700000000-AddStatusUpdatedAtToStatusMapping.js";
import { MoveDefaultAccessKeyChainIntoDefaultKeyChains1785800000000 } from "../src/database/migrations/1785800000000-MoveDefaultAccessKeyChainIntoDefaultKeyChains.js";
import { DropIssuanceSigningKeyId1785900000000 } from "../src/database/migrations/1785900000000-DropIssuanceSigningKeyId.js";
import { AddAllowedOriginsToPresentationConfig1786000000000 } from "../src/database/migrations/1786000000000-AddAllowedOriginsToPresentationConfig.js";
import { AddTrustListSequenceNumber1786100000000 } from "../src/database/migrations/1786100000000-AddTrustListSequenceNumber.js";
import { NormalizeTrustListEntityInfo1786200000000 } from "../src/database/migrations/1786200000000-NormalizeTrustListEntityInfo.js";
import { AddWalletUnitRevocation1786300000000 } from "../src/database/migrations/1786300000000-AddWalletUnitRevocation.js";
import { AddOidcProvider1786400000000 } from "../src/database/migrations/1786400000000-AddOidcProvider.js";
import { RemoveSandboxRegistrar1786500000000 } from "../src/database/migrations/1786500000000-RemoveSandboxRegistrar.js";
import { AllowDeferredTransactionWithoutHolderKey1786700000000 } from "../src/database/migrations/1786700000000-AllowDeferredTransactionWithoutHolderKey.js";
import { AddWalletInstanceRevocation1786800000000 } from "../src/database/migrations/1786800000000-AddWalletInstanceRevocation.js";
import { AddAllowUntrustedIssuersToPresentationConfig1787000000000 } from "../src/database/migrations/1787000000000-AddAllowUntrustedIssuersToPresentationConfig.js";
import { AddRetiredKeysToKeyChain1787100000000 } from "../src/database/migrations/1787100000000-AddRetiredKeysToKeyChain.js";
import { AddAllowOveraskingToPresentationConfig1787200000000 } from "../src/database/migrations/1787200000000-AddAllowOveraskingToPresentationConfig.js";
import { AddTrustListProfile1787250000000 } from "../src/database/migrations/1787250000000-AddTrustListProfile.js";
import { AddEventsToWebhookEndpoint1787400000000 } from "../src/database/migrations/1787400000000-AddEventsToWebhookEndpoint.js";
import { AddCredentialStatusChanges1787560000000 } from "../src/database/migrations/1787560000000-AddCredentialStatusChanges.js";
import { AddLegalHold1787700000000 } from "../src/database/migrations/1787700000000-AddLegalHold.js";
import { AddIssuancePolicy1787800000000 } from "../src/database/migrations/1787800000000-AddIssuancePolicy.js";
import { AddSubjectBinding1787900000000 } from "../src/database/migrations/1787900000000-AddSubjectBinding.js";
import { AddDeferredApproval1788000000000 } from "../src/database/migrations/1788000000000-AddDeferredApproval.js";
import { AddCredentialHeadersToKeyChain1788100000000 } from "../src/database/migrations/1788100000000-AddCredentialHeadersToKeyChain.js";
import { AddSessionCredentialLifetimes1788200000000 } from "../src/database/migrations/1788200000000-AddSessionCredentialLifetimes.js";
import { AddCredentialConfigVersions1788300000000 } from "../src/database/migrations/1788300000000-AddCredentialConfigVersions.js";
import { AddStatusListPublication1788400000000 } from "../src/database/migrations/1788400000000-AddStatusListPublication.js";
import { AddTenantStatusListPublication1788400000001 } from "../src/database/migrations/1788400000001-AddTenantStatusListPublication.js";
import { AddSignedMetadataToIssuanceConfig1788500000000 } from "../src/database/migrations/1788500000000-AddSignedMetadataToIssuanceConfig.js";
import { AddTenantSecret1788600000000 } from "../src/database/migrations/1788600000000-AddTenantSecret.js";
import { AddTenantKmsProviders1788700000000 } from "../src/database/migrations/1788700000000-AddTenantKmsProviders.js";
import { AddTenantSecretSourceIdentity1788800000000 } from "../src/database/migrations/1788800000000-AddTenantSecretSourceIdentity.js";
import { AddClientSecretRef1788900000000 } from "../src/database/migrations/1788900000000-AddClientSecretRef.js";
import { FollowWalletUnitIdentifierLists1789000000000 } from "../src/database/migrations/1789000000000-FollowWalletUnitIdentifierLists.js";
import { describeWithContainers } from "./container-runtime.js";
import {
    addTokensValidAfterContract,
    addTokensValidAfterEntities,
} from "./persistence/add-tokens-valid-after.contract.js";
import {
    encryptStoredSecretsContract,
    encryptStoredSecretsEntities,
} from "./persistence/encrypt-stored-secrets.contract.js";
import {
    hashAuthorizationCodesContract,
    hashAuthorizationCodesEntities,
} from "./persistence/hash-authorization-codes.contract.js";
import {
    redactAuditLogSecretsContract,
    redactAuditLogSecretsEntities,
} from "./persistence/redact-audit-log-secrets.contract.js";

/**
 * Migration tests that verify migrations work correctly on both SQLite and PostgreSQL.
 *
 * These tests simulate upgrading from v3.1.2 by:
 * 1. Creating the old schema structure manually
 * 2. Inserting test data
 * 3. Running the migration
 * 4. Verifying the data was migrated correctly
 */
describe("Migration tests", () => {
    describe("AddKeyUsageEntity1743000000000", () => {
        /**
         * Creates the v3.1.2 schema structure needed before this migration runs.
         * This includes key_entity, cert_entity, and cert_usage_entity tables.
         */
        async function createOldSchema(dataSource: DataSource): Promise<void> {
            const queryRunner = dataSource.createQueryRunner();

            // Create tenant_entity (required for foreign keys)
            await queryRunner.query(`
                CREATE TABLE IF NOT EXISTS "tenant_entity" (
                    "id" varchar PRIMARY KEY NOT NULL,
                    "name" varchar NOT NULL
                )
            `);

            // Create key_entity (v3.1.2 schema - before usageType column was added)
            await queryRunner.query(`
                CREATE TABLE IF NOT EXISTS "key_entity" (
                    "tenantId" varchar NOT NULL,
                    "id" varchar NOT NULL,
                    "key" text,
                    "description" varchar,
                    "kmsProvider" varchar,
                    "externalKeyId" varchar,
                    "createdAt" datetime DEFAULT CURRENT_TIMESTAMP,
                    "updatedAt" datetime DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY ("tenantId", "id")
                )
            `);

            // Create cert_entity
            await queryRunner.query(`
                CREATE TABLE IF NOT EXISTS "cert_entity" (
                    "tenantId" varchar NOT NULL,
                    "id" varchar NOT NULL,
                    "keyId" varchar,
                    "crt" text,
                    "description" varchar,
                    "createdAt" datetime DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY ("tenantId", "id")
                )
            `);

            // Create cert_usage_entity (the source table for migration)
            await queryRunner.query(`
                CREATE TABLE IF NOT EXISTS "cert_usage_entity" (
                    "tenantId" varchar NOT NULL,
                    "certId" varchar NOT NULL,
                    "usage" varchar NOT NULL,
                    PRIMARY KEY ("tenantId", "certId", "usage")
                )
            `);

            await queryRunner.release();
        }

        /**
         * Creates the v3.1.2 schema for PostgreSQL (uses different datetime type).
         */
        async function createOldSchemaPostgres(
            dataSource: DataSource,
        ): Promise<void> {
            const queryRunner = dataSource.createQueryRunner();

            await queryRunner.query(`
                CREATE TABLE IF NOT EXISTS "tenant_entity" (
                    "id" varchar PRIMARY KEY NOT NULL,
                    "name" varchar NOT NULL
                )
            `);

            await queryRunner.query(`
                CREATE TABLE IF NOT EXISTS "key_entity" (
                    "tenantId" varchar NOT NULL,
                    "id" varchar NOT NULL,
                    "key" text,
                    "description" varchar,
                    "kmsProvider" varchar,
                    "externalKeyId" varchar,
                    "createdAt" timestamp DEFAULT CURRENT_TIMESTAMP,
                    "updatedAt" timestamp DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY ("tenantId", "id")
                )
            `);

            await queryRunner.query(`
                CREATE TABLE IF NOT EXISTS "cert_entity" (
                    "tenantId" varchar NOT NULL,
                    "id" varchar NOT NULL,
                    "keyId" varchar,
                    "crt" text,
                    "description" varchar,
                    "createdAt" timestamp DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY ("tenantId", "id")
                )
            `);

            await queryRunner.query(`
                CREATE TABLE IF NOT EXISTS "cert_usage_entity" (
                    "tenantId" varchar NOT NULL,
                    "certId" varchar NOT NULL,
                    "usage" varchar NOT NULL,
                    PRIMARY KEY ("tenantId", "certId", "usage")
                )
            `);

            await queryRunner.release();
        }

        /**
         * Inserts test data that simulates a v3.1.2 database state.
         */
        async function insertTestData(dataSource: DataSource): Promise<void> {
            const queryRunner = dataSource.createQueryRunner();

            // Insert tenant
            await queryRunner.query(`
                INSERT INTO "tenant_entity" ("id", "name") VALUES ('test-tenant', 'Test Tenant')
            `);

            // Insert keys
            await queryRunner.query(`
                INSERT INTO "key_entity" ("tenantId", "id", "key", "description")
                VALUES 
                    ('test-tenant', 'key-1', 'dummy-key-1', 'Test Key 1'),
                    ('test-tenant', 'key-2', 'dummy-key-2', 'Test Key 2')
            `);

            // Insert certificates linked to keys
            await queryRunner.query(`
                INSERT INTO "cert_entity" ("tenantId", "id", "keyId", "crt", "description")
                VALUES 
                    ('test-tenant', 'cert-1', 'key-1', 'dummy-cert-1', 'Test Cert 1'),
                    ('test-tenant', 'cert-2', 'key-2', 'dummy-cert-2', 'Test Cert 2'),
                    ('test-tenant', 'cert-3', NULL, 'orphan-cert', 'Orphan Cert without key')
            `);

            // Insert usage entries (the data that will be migrated)
            await queryRunner.query(`
                INSERT INTO "cert_usage_entity" ("tenantId", "certId", "usage")
                VALUES 
                    ('test-tenant', 'cert-1', 'issuance'),
                    ('test-tenant', 'cert-1', 'attestation'),
                    ('test-tenant', 'cert-2', 'issuance'),
                    ('test-tenant', 'cert-3', 'signing')
            `);

            await queryRunner.release();
        }

        describe("SQLite", () => {
            let dataSource: DataSource;
            let tmpDir: string;

            beforeAll(async () => {
                // Create a temp directory for the SQLite database
                tmpDir = mkdtempSync(join(tmpdir(), "eudiplo-migration-test-"));

                dataSource = new DataSource({
                    type: "better-sqlite3",
                    database: join(tmpDir, "test.db"),
                    synchronize: false,
                    logging: false,
                });

                await dataSource.initialize();
                await createOldSchema(dataSource);
                await insertTestData(dataSource);
            }, 30_000);

            afterAll(async () => {
                await dataSource?.destroy();
                if (tmpDir) {
                    rmSync(tmpDir, { recursive: true, force: true });
                }
            });

            test("migrates cert_usage_entity data to key_usage_entity", async () => {
                const migration = new AddKeyUsageEntity1743000000000();
                const queryRunner = dataSource.createQueryRunner();

                // Run the migration
                await migration.up(queryRunner);

                // Verify key_usage_entity was created and populated
                const keyUsages = await queryRunner.query(`
                    SELECT * FROM "key_usage_entity" ORDER BY "keyId", "usage"
                `);

                expect(keyUsages).toHaveLength(3); // 3 usages for certs with keyId (cert-3 has no keyId)

                // Verify specific entries
                const key1Usages = keyUsages.filter(
                    (u: { keyId: string }) => u.keyId === "key-1",
                );
                expect(key1Usages).toHaveLength(2);
                expect(
                    key1Usages.map((u: { usage: string }) => u.usage).sort(),
                ).toEqual(["attestation", "issuance"]);

                const key2Usages = keyUsages.filter(
                    (u: { keyId: string }) => u.keyId === "key-2",
                );
                expect(key2Usages).toHaveLength(1);
                expect(key2Usages[0].usage).toBe("issuance");

                await queryRunner.release();
            });

            test("migration is idempotent (can run twice)", async () => {
                const migration = new AddKeyUsageEntity1743000000000();
                const queryRunner = dataSource.createQueryRunner();

                // Running migration again should not fail
                await expect(migration.up(queryRunner)).resolves.not.toThrow();

                // Data should remain the same
                const keyUsages = await queryRunner.query(`
                    SELECT * FROM "key_usage_entity"
                `);
                expect(keyUsages).toHaveLength(3);

                await queryRunner.release();
            });

            test("down migration removes the table", async () => {
                const migration = new AddKeyUsageEntity1743000000000();
                const queryRunner = dataSource.createQueryRunner();

                // Run down migration
                await migration.down(queryRunner);

                // Verify table was dropped
                const tables = await queryRunner.query(`
                    SELECT name FROM sqlite_master WHERE type='table' AND name='key_usage_entity'
                `);
                expect(tables).toHaveLength(0);

                await queryRunner.release();
            });
        });

        describeWithContainers("PostgreSQL", () => {
            let dataSource: DataSource;
            let postgresContainer: StartedPostgreSqlContainer;

            beforeAll(async () => {
                postgresContainer = await new PostgreSqlContainer(
                    "postgres:alpine",
                )
                    .withUsername("test_user")
                    .withPassword("test_password")
                    .withDatabase("test_db")
                    .withExposedPorts(5432)
                    .start();

                dataSource = new DataSource({
                    type: "postgres",
                    host: postgresContainer.getHost(),
                    port: postgresContainer.getMappedPort(5432),
                    username: postgresContainer.getUsername(),
                    password: postgresContainer.getPassword(),
                    database: postgresContainer.getDatabase(),
                    synchronize: false,
                    logging: false,
                });

                await dataSource.initialize();
                await createOldSchemaPostgres(dataSource);
                await insertTestData(dataSource);
            }, 60_000);

            afterAll(async () => {
                await dataSource?.destroy();
                await postgresContainer?.stop();
            });

            test("migrates cert_usage_entity data to key_usage_entity", async () => {
                const migration = new AddKeyUsageEntity1743000000000();
                const queryRunner = dataSource.createQueryRunner();

                // Run the migration
                await migration.up(queryRunner);

                // Verify key_usage_entity was created and populated
                const keyUsages = await queryRunner.query(`
                    SELECT * FROM "key_usage_entity" ORDER BY "keyId", "usage"
                `);

                expect(keyUsages).toHaveLength(3);

                // Verify specific entries
                const key1Usages = keyUsages.filter(
                    (u: { keyId: string }) => u.keyId === "key-1",
                );
                expect(key1Usages).toHaveLength(2);
                expect(
                    key1Usages.map((u: { usage: string }) => u.usage).sort(),
                ).toEqual(["attestation", "issuance"]);

                const key2Usages = keyUsages.filter(
                    (u: { keyId: string }) => u.keyId === "key-2",
                );
                expect(key2Usages).toHaveLength(1);
                expect(key2Usages[0].usage).toBe("issuance");

                await queryRunner.release();
            });

            test("migration is idempotent (can run twice)", async () => {
                const migration = new AddKeyUsageEntity1743000000000();
                const queryRunner = dataSource.createQueryRunner();

                // Running migration again should not fail
                await expect(migration.up(queryRunner)).resolves.not.toThrow();

                // Data should remain the same
                const keyUsages = await queryRunner.query(`
                    SELECT * FROM "key_usage_entity"
                `);
                expect(keyUsages).toHaveLength(3);

                await queryRunner.release();
            });

            test("down migration removes the table", async () => {
                const migration = new AddKeyUsageEntity1743000000000();
                const queryRunner = dataSource.createQueryRunner();

                // Run down migration
                await migration.down(queryRunner);

                // Verify table was dropped
                const tables = await queryRunner.query(`
                    SELECT tablename FROM pg_tables WHERE tablename = 'key_usage_entity'
                `);
                expect(tables).toHaveLength(0);

                await queryRunner.release();
            });
        });
    });

    describe("FlattenKeyUsageType1746000000000", () => {
        /**
         * Creates the schema state AFTER AddKeyUsageEntity migration ran.
         * This means key_entity exists with key_usage_entity table.
         */
        async function createSchemaAfterKeyUsageMigration(
            dataSource: DataSource,
            dbType: "sqlite" | "postgres",
        ): Promise<void> {
            const queryRunner = dataSource.createQueryRunner();
            const timestampType =
                dbType === "sqlite" ? "datetime" : "timestamp";

            await queryRunner.query(`
                CREATE TABLE IF NOT EXISTS "tenant_entity" (
                    "id" varchar PRIMARY KEY NOT NULL,
                    "name" varchar NOT NULL
                )
            `);

            await queryRunner.query(`
                CREATE TABLE IF NOT EXISTS "key_entity" (
                    "tenantId" varchar NOT NULL,
                    "id" varchar NOT NULL,
                    "key" text,
                    "description" varchar,
                    "kmsProvider" varchar,
                    "externalKeyId" varchar,
                    "createdAt" ${timestampType} DEFAULT CURRENT_TIMESTAMP,
                    "updatedAt" ${timestampType} DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY ("tenantId", "id")
                )
            `);

            await queryRunner.query(`
                CREATE TABLE IF NOT EXISTS "key_usage_entity" (
                    "tenantId" varchar NOT NULL,
                    "keyId" varchar NOT NULL,
                    "usage" varchar NOT NULL,
                    PRIMARY KEY ("tenantId", "keyId", "usage")
                )
            `);

            await queryRunner.release();
        }

        async function insertTestDataForFlatten(
            dataSource: DataSource,
        ): Promise<void> {
            const queryRunner = dataSource.createQueryRunner();

            await queryRunner.query(`
                INSERT INTO "tenant_entity" ("id", "name") VALUES ('test-tenant', 'Test Tenant')
            `);

            await queryRunner.query(`
                INSERT INTO "key_entity" ("tenantId", "id", "key", "description")
                VALUES 
                    ('test-tenant', 'key-1', 'dummy-key-1', 'Key with issuance usage'),
                    ('test-tenant', 'key-2', 'dummy-key-2', 'Key with attestation usage'),
                    ('test-tenant', 'key-3', 'dummy-key-3', 'Root CA key without usage')
            `);

            // key_usage_entity with usages (key-3 has no usage - it's a CA key)
            await queryRunner.query(`
                INSERT INTO "key_usage_entity" ("tenantId", "keyId", "usage")
                VALUES 
                    ('test-tenant', 'key-1', 'issuance'),
                    ('test-tenant', 'key-2', 'attestation')
            `);

            await queryRunner.release();
        }

        describe("SQLite", () => {
            let dataSource: DataSource;
            let tmpDir: string;

            beforeAll(async () => {
                tmpDir = mkdtempSync(
                    join(tmpdir(), "eudiplo-migration-flatten-test-"),
                );

                dataSource = new DataSource({
                    type: "better-sqlite3",
                    database: join(tmpDir, "test.db"),
                    synchronize: false,
                    logging: false,
                });

                await dataSource.initialize();
                await createSchemaAfterKeyUsageMigration(dataSource, "sqlite");
                await insertTestDataForFlatten(dataSource);
            }, 30_000);

            afterAll(async () => {
                await dataSource?.destroy();
                if (tmpDir) {
                    rmSync(tmpDir, { recursive: true, force: true });
                }
            });

            test("flattens key_usage_entity into key_entity.usageType", async () => {
                const migration = new FlattenKeyUsageType1746000000000();
                const queryRunner = dataSource.createQueryRunner();

                // Run the migration
                await migration.up(queryRunner);

                // Verify usageType column was added and populated
                const keys = await queryRunner.query(`
                    SELECT "id", "usageType" FROM "key_entity" ORDER BY "id"
                `);

                expect(keys).toHaveLength(3);
                expect(keys[0]).toEqual({ id: "key-1", usageType: "issuance" });
                expect(keys[1]).toEqual({
                    id: "key-2",
                    usageType: "attestation",
                });
                expect(keys[2]).toEqual({ id: "key-3", usageType: null }); // CA key has no usage

                // Verify key_usage_entity was dropped
                const tables = await queryRunner.query(`
                    SELECT name FROM sqlite_master WHERE type='table' AND name='key_usage_entity'
                `);
                expect(tables).toHaveLength(0);

                await queryRunner.release();
            });

            test("migration is idempotent", async () => {
                const migration = new FlattenKeyUsageType1746000000000();
                const queryRunner = dataSource.createQueryRunner();

                // Running again should not fail (usageType column already exists)
                await expect(migration.up(queryRunner)).resolves.not.toThrow();

                await queryRunner.release();
            });
        });

        describeWithContainers("PostgreSQL", () => {
            let dataSource: DataSource;
            let postgresContainer: StartedPostgreSqlContainer;

            beforeAll(async () => {
                postgresContainer = await new PostgreSqlContainer(
                    "postgres:alpine",
                )
                    .withUsername("test_user")
                    .withPassword("test_password")
                    .withDatabase("test_db")
                    .withExposedPorts(5432)
                    .start();

                dataSource = new DataSource({
                    type: "postgres",
                    host: postgresContainer.getHost(),
                    port: postgresContainer.getMappedPort(5432),
                    username: postgresContainer.getUsername(),
                    password: postgresContainer.getPassword(),
                    database: postgresContainer.getDatabase(),
                    synchronize: false,
                    logging: false,
                });

                await dataSource.initialize();
                await createSchemaAfterKeyUsageMigration(
                    dataSource,
                    "postgres",
                );
                await insertTestDataForFlatten(dataSource);
            }, 60_000);

            afterAll(async () => {
                await dataSource?.destroy();
                await postgresContainer?.stop();
            });

            test("flattens key_usage_entity into key_entity.usageType", async () => {
                const migration = new FlattenKeyUsageType1746000000000();
                const queryRunner = dataSource.createQueryRunner();

                // Run the migration
                await migration.up(queryRunner);

                // Verify usageType column was added and populated
                const keys = await queryRunner.query(`
                    SELECT "id", "usageType" FROM "key_entity" ORDER BY "id"
                `);

                expect(keys).toHaveLength(3);
                expect(keys[0]).toEqual({ id: "key-1", usageType: "issuance" });
                expect(keys[1]).toEqual({
                    id: "key-2",
                    usageType: "attestation",
                });
                expect(keys[2]).toEqual({ id: "key-3", usageType: null });

                // Verify key_usage_entity was dropped
                const tables = await queryRunner.query(`
                    SELECT tablename FROM pg_tables WHERE tablename = 'key_usage_entity'
                `);
                expect(tables).toHaveLength(0);

                await queryRunner.release();
            });

            test("migration is idempotent", async () => {
                const migration = new FlattenKeyUsageType1746000000000();
                const queryRunner = dataSource.createQueryRunner();

                await expect(migration.up(queryRunner)).resolves.not.toThrow();

                await queryRunner.release();
            });
        });
    });

    describe("MigrateKeysToKeyChain1747000000000", () => {
        /**
         * Creates the schema state AFTER FlattenKeyUsageType migration.
         * key_entity has usageType column, and we need key_chain table.
         */
        async function createSchemaForKeyChainMigration(
            dataSource: DataSource,
            dbType: "sqlite" | "postgres",
        ): Promise<void> {
            const queryRunner = dataSource.createQueryRunner();
            const timestampType =
                dbType === "sqlite" ? "datetime" : "timestamp";
            const boolType = dbType === "sqlite" ? "integer" : "boolean";
            const boolDefault = dbType === "sqlite" ? "0" : "false";

            await queryRunner.query(`
                CREATE TABLE IF NOT EXISTS "tenant_entity" (
                    "id" varchar PRIMARY KEY NOT NULL,
                    "name" varchar NOT NULL
                )
            `);

            // key_entity with usageType (after FlattenKeyUsageType migration)
            await queryRunner.query(`
                CREATE TABLE IF NOT EXISTS "key_entity" (
                    "tenantId" varchar NOT NULL,
                    "id" varchar NOT NULL,
                    "key" text,
                    "description" varchar,
                    "usageType" varchar,
                    "usage" varchar,
                    "kmsProvider" varchar,
                    "externalKeyId" varchar,
                    "signingCaKeyId" varchar,
                    "rotationEnabled" ${boolType} DEFAULT ${boolDefault},
                    "rotationIntervalDays" integer,
                    "certValidityDays" integer,
                    "lastRotatedAt" ${timestampType},
                    "createdAt" ${timestampType} DEFAULT CURRENT_TIMESTAMP,
                    "updatedAt" ${timestampType} DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY ("tenantId", "id")
                )
            `);

            await queryRunner.query(`
                CREATE TABLE IF NOT EXISTS "cert_entity" (
                    "tenantId" varchar NOT NULL,
                    "id" varchar NOT NULL,
                    "keyId" varchar,
                    "crt" text,
                    "description" varchar,
                    "signingCaKeyId" varchar,
                    "createdAt" ${timestampType} DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY ("tenantId", "id")
                )
            `);

            // The new key_chain table (target of migration)
            await queryRunner.query(`
                CREATE TABLE IF NOT EXISTS "key_chain" (
                    "tenantId" varchar NOT NULL,
                    "id" varchar NOT NULL,
                    "description" varchar,
                    "usageType" varchar,
                    "usage" varchar,
                    "kmsProvider" varchar,
                    "externalKeyId" varchar,
                    "rootKey" text,
                    "rootCertificate" text,
                    "activeKey" text,
                    "activeCertificate" text,
                    "rotationEnabled" ${boolType} DEFAULT ${boolDefault},
                    "rotationIntervalDays" integer,
                    "certValidityDays" integer,
                    "lastRotatedAt" ${timestampType},
                    "previousKey" text,
                    "previousCertificate" text,
                    "previousKeyExpiry" ${timestampType},
                    "createdAt" ${timestampType} DEFAULT CURRENT_TIMESTAMP,
                    "updatedAt" ${timestampType} DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY ("tenantId", "id")
                )
            `);

            await queryRunner.release();
        }

        async function insertTestDataForKeyChain(
            dataSource: DataSource,
        ): Promise<void> {
            const queryRunner = dataSource.createQueryRunner();

            await queryRunner.query(`
                INSERT INTO "tenant_entity" ("id", "name") VALUES ('test-tenant', 'Test Tenant')
            `);

            // Root CA key (no usageType, will be skipped but used as reference)
            await queryRunner.query(`
                INSERT INTO "key_entity" ("tenantId", "id", "key", "description", "usageType", "usage", "kmsProvider")
                VALUES ('test-tenant', 'root-ca', 'root-ca-private-key', 'Root CA', NULL, 'sign', 'db')
            `);

            // Signing key (with CA)
            await queryRunner.query(`
                INSERT INTO "key_entity" ("tenantId", "id", "key", "description", "usageType", "usage", "kmsProvider", "signingCaKeyId")
                VALUES ('test-tenant', 'signing-key', 'signing-private-key', 'Signing Key', 'attestation', 'sign', 'db', 'root-ca')
            `);

            // Issuance key (self-signed, no CA)
            await queryRunner.query(`
                INSERT INTO "key_entity" ("tenantId", "id", "key", "description", "usageType", "usage", "kmsProvider")
                VALUES ('test-tenant', 'issuance-key', 'issuance-private-key', 'Issuance Key', 'issuance', 'sign', 'db')
            `);

            // Certificates
            await queryRunner.query(`
                INSERT INTO "cert_entity" ("tenantId", "id", "keyId", "crt", "description")
                VALUES 
                    ('test-tenant', 'root-ca-cert', 'root-ca', '["-----BEGIN CERTIFICATE-----\\nROOTCA\\n-----END CERTIFICATE-----"]', 'Root CA Cert'),
                    ('test-tenant', 'signing-cert', 'signing-key', '["-----BEGIN CERTIFICATE-----\\nSIGNING\\n-----END CERTIFICATE-----"]', 'Signing Cert'),
                    ('test-tenant', 'issuance-cert', 'issuance-key', '-----BEGIN CERTIFICATE-----\\nISSUANCE\\n-----END CERTIFICATE-----', 'Issuance Cert')
            `);

            await queryRunner.release();
        }

        describe("SQLite", () => {
            let dataSource: DataSource;
            let tmpDir: string;

            beforeAll(async () => {
                tmpDir = mkdtempSync(
                    join(tmpdir(), "eudiplo-migration-keychain-test-"),
                );

                dataSource = new DataSource({
                    type: "better-sqlite3",
                    database: join(tmpDir, "test.db"),
                    synchronize: false,
                    logging: false,
                });

                await dataSource.initialize();
                await createSchemaForKeyChainMigration(dataSource, "sqlite");
                await insertTestDataForKeyChain(dataSource);
            }, 30_000);

            afterAll(async () => {
                await dataSource?.destroy();
                if (tmpDir) {
                    rmSync(tmpDir, { recursive: true, force: true });
                }
            });

            test("migrates keys with usageType to key_chain", async () => {
                const migration = new MigrateKeysToKeyChain1747000000000();
                const queryRunner = dataSource.createQueryRunner();

                // Run the migration
                await migration.up(queryRunner);

                // Verify key_chain was populated (only keys with usageType)
                const keyChains = await queryRunner.query(`
                    SELECT "id", "usageType", "activeKey", "activeCertificate", "rootKey", "rootCertificate"
                    FROM "key_chain"
                    ORDER BY "id"
                `);

                expect(keyChains).toHaveLength(2); // signing-key and issuance-key (root-ca has no usageType)

                // Verify issuance key (self-signed, no CA)
                const issuanceKey = keyChains.find(
                    (k: { id: string }) => k.id === "issuance-key",
                );
                expect(issuanceKey).toBeDefined();
                expect(issuanceKey.usageType).toBe("issuance");
                expect(issuanceKey.activeKey).toBe("issuance-private-key");
                expect(issuanceKey.activeCertificate).toContain("ISSUANCE");
                expect(issuanceKey.rootKey).toBeNull();

                // Verify signing key (with CA)
                const signingKey = keyChains.find(
                    (k: { id: string }) => k.id === "signing-key",
                );
                expect(signingKey).toBeDefined();
                expect(signingKey.usageType).toBe("attestation");
                expect(signingKey.activeKey).toBe("signing-private-key");
                expect(signingKey.rootKey).toBe("root-ca-private-key");
                expect(signingKey.rootCertificate).toContain("ROOTCA");

                // Verify legacy tables were dropped
                const tables = await queryRunner.query(`
                    SELECT name FROM sqlite_master WHERE type='table' AND name IN ('key_entity', 'cert_entity')
                `);
                expect(tables).toHaveLength(0);

                await queryRunner.release();
            });
        });

        describeWithContainers("PostgreSQL", () => {
            let dataSource: DataSource;
            let postgresContainer: StartedPostgreSqlContainer;

            beforeAll(async () => {
                postgresContainer = await new PostgreSqlContainer(
                    "postgres:alpine",
                )
                    .withUsername("test_user")
                    .withPassword("test_password")
                    .withDatabase("test_db")
                    .withExposedPorts(5432)
                    .start();

                dataSource = new DataSource({
                    type: "postgres",
                    host: postgresContainer.getHost(),
                    port: postgresContainer.getMappedPort(5432),
                    username: postgresContainer.getUsername(),
                    password: postgresContainer.getPassword(),
                    database: postgresContainer.getDatabase(),
                    synchronize: false,
                    logging: false,
                });

                await dataSource.initialize();
                await createSchemaForKeyChainMigration(dataSource, "postgres");
                await insertTestDataForKeyChain(dataSource);
            }, 60_000);

            afterAll(async () => {
                await dataSource?.destroy();
                await postgresContainer?.stop();
            });

            test("migrates keys with usageType to key_chain", async () => {
                const migration = new MigrateKeysToKeyChain1747000000000();
                const queryRunner = dataSource.createQueryRunner();

                // Run the migration
                await migration.up(queryRunner);

                // Verify key_chain was populated
                const keyChains = await queryRunner.query(`
                    SELECT "id", "usageType", "activeKey", "activeCertificate", "rootKey", "rootCertificate"
                    FROM "key_chain"
                    ORDER BY "id"
                `);

                expect(keyChains).toHaveLength(2);

                // Verify issuance key
                const issuanceKey = keyChains.find(
                    (k: { id: string }) => k.id === "issuance-key",
                );
                expect(issuanceKey).toBeDefined();
                expect(issuanceKey.usageType).toBe("issuance");

                // Verify signing key
                const signingKey = keyChains.find(
                    (k: { id: string }) => k.id === "signing-key",
                );
                expect(signingKey).toBeDefined();
                expect(signingKey.usageType).toBe("attestation");
                expect(signingKey.rootKey).toBe("root-ca-private-key");

                // Verify legacy tables were dropped
                const tables = await queryRunner.query(`
                    SELECT tablename FROM pg_tables WHERE tablename IN ('key_entity', 'cert_entity')
                `);
                expect(tables).toHaveLength(0);

                await queryRunner.release();
            });
        });
    });

    /**
     * SQLite is covered by src/database/session-expiry-migration.spec.ts.
     * On PostgreSQL the type change must keep the stored values (TypeORM's
     * changeColumn would drop and re-add the column).
     */
    describe("ChangeSessionExpiresAtToTimestamp1784000000000", () => {
        describeWithContainers("PostgreSQL", () => {
            let dataSource: DataSource;
            let postgresContainer: StartedPostgreSqlContainer;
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
                    import("../src/session/entities/session.entity.js"),
                    import(
                        "../src/session/entities/session-log-entry.entity.js"
                    ),
                    import("../src/auth/tenant/entities/tenant.entity.js"),
                    import("../src/auth/client/entities/client.entity.js"),
                    import(
                        "../src/issuer/configuration/issuance/entities/issuance-config.entity.js"
                    ),
                ]);
                postgresContainer = await new PostgreSqlContainer(
                    "postgres:alpine",
                ).start();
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
                    "../src/session/entities/session.entity.js"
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
            let postgresContainer: StartedPostgreSqlContainer;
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
                    import("../src/session/entities/session.entity.js"),
                    import(
                        "../src/session/entities/session-log-entry.entity.js"
                    ),
                    import("../src/auth/tenant/entities/tenant.entity.js"),
                    import("../src/auth/client/entities/client.entity.js"),
                ]);
                postgresContainer = await new PostgreSqlContainer(
                    "postgres:alpine",
                ).start();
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

    describeNullableColumn(
        "AddAllowedOriginsToPresentationConfig1786000000000",
        new AddAllowedOriginsToPresentationConfig1786000000000(),
        {
            table: "presentation_config",
            column: "allowedOrigins",
            entities: async () => {
                const [
                    { PresentationConfig },
                    { WebhookEndpointEntity },
                    { TenantEntity },
                    { ClientEntity },
                ] = await Promise.all([
                    import(
                        "../src/verifier/presentations/entities/presentation-config.entity.js"
                    ),
                    import(
                        "../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js"
                    ),
                    import("../src/auth/tenant/entities/tenant.entity.js"),
                    import("../src/auth/client/entities/client.entity.js"),
                ]);
                return [
                    PresentationConfig,
                    WebhookEndpointEntity,
                    TenantEntity,
                    ClientEntity,
                ];
            },
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "presentation_config" ("id", "tenantId", "dcql_query") VALUES ('pid', 't', '{"credentials":[]}')`,
            ],
            row: `"id" = 'pid'`,
        },
    );

    describeNullableColumn(
        "AddAllowUntrustedIssuersToPresentationConfig1787000000000",
        new AddAllowUntrustedIssuersToPresentationConfig1787000000000(),
        {
            table: "presentation_config",
            column: "allowUntrustedIssuers",
            entities: async () => {
                const [
                    { PresentationConfig },
                    { WebhookEndpointEntity },
                    { TenantEntity },
                    { ClientEntity },
                ] = await Promise.all([
                    import(
                        "../src/verifier/presentations/entities/presentation-config.entity.js"
                    ),
                    import(
                        "../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js"
                    ),
                    import("../src/auth/tenant/entities/tenant.entity.js"),
                    import("../src/auth/client/entities/client.entity.js"),
                ]);
                return [
                    PresentationConfig,
                    WebhookEndpointEntity,
                    TenantEntity,
                    ClientEntity,
                ];
            },
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "presentation_config" ("id", "tenantId", "dcql_query") VALUES ('pid', 't', '{"credentials":[]}')`,
            ],
            row: `"id" = 'pid'`,
            defaultValue: { sqlite: 0, postgres: false },
        },
    );

    describeNullableColumn(
        "AddRetiredKeysToKeyChain1787100000000",
        new AddRetiredKeysToKeyChain1787100000000(),
        {
            table: "key_chain",
            column: "retiredKeys",
            entities: async () => {
                const [
                    { KeyChainEntity },
                    { WebhookEndpointEntity },
                    { TenantEntity },
                    { ClientEntity },
                ] = await Promise.all([
                    import("../src/crypto/key/entities/key-chain.entity.js"),
                    import(
                        "../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js"
                    ),
                    import("../src/auth/tenant/entities/tenant.entity.js"),
                    import("../src/auth/client/entities/client.entity.js"),
                ]);
                return [
                    KeyChainEntity,
                    WebhookEndpointEntity,
                    TenantEntity,
                    ClientEntity,
                ];
            },
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "key_chain" ("id", "tenantId", "usageType", "activeJwk", "activeCertificate", "previousJwk", "previousCertificate") VALUES ('k', 't', 'attestation', 'active-ciphertext', 'active-pem', 'previous-ciphertext', 'previous-pem')`,
            ],
            row: `"id" = 'k'`,
        },
    );

    describeNullableColumn(
        "AddSignedMetadataToIssuanceConfig1788500000000",
        new AddSignedMetadataToIssuanceConfig1788500000000(),
        {
            table: "issuance_config",
            column: "signedMetadata",
            entities: async () => {
                const [{ IssuanceConfig }, { TenantEntity }, { ClientEntity }] =
                    await Promise.all([
                        import(
                            "../src/issuer/configuration/issuance/entities/issuance-config.entity.js"
                        ),
                        import("../src/auth/tenant/entities/tenant.entity.js"),
                        import("../src/auth/client/entities/client.entity.js"),
                    ]);
                return [IssuanceConfig, TenantEntity, ClientEntity];
            },
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "issuance_config" ("tenantId") VALUES ('t')`,
            ],
            row: `"tenantId" = 't'`,
        },
    );

    describeNullableColumn(
        "AddCredentialHeadersToKeyChain1788100000000",
        new AddCredentialHeadersToKeyChain1788100000000(),
        {
            table: "key_chain",
            column: "credentialHeaders",
            entities: async () => {
                const [
                    { KeyChainEntity },
                    { WebhookEndpointEntity },
                    { TenantEntity },
                    { ClientEntity },
                ] = await Promise.all([
                    import("../src/crypto/key/entities/key-chain.entity.js"),
                    import(
                        "../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js"
                    ),
                    import("../src/auth/tenant/entities/tenant.entity.js"),
                    import("../src/auth/client/entities/client.entity.js"),
                ]);
                return [
                    KeyChainEntity,
                    WebhookEndpointEntity,
                    TenantEntity,
                    ClientEntity,
                ];
            },
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "key_chain" ("id", "tenantId", "usageType", "activeJwk", "activeCertificate", "previousJwk", "previousCertificate") VALUES ('k', 't', 'attestation', 'active-ciphertext', 'active-pem', 'previous-ciphertext', 'previous-pem')`,
            ],
            row: `"id" = 'k'`,
        },
    );

    describeNullableColumn(
        "AddAllowOveraskingToPresentationConfig1787200000000",
        new AddAllowOveraskingToPresentationConfig1787200000000(),
        {
            table: "presentation_config",
            column: "allowOverasking",
            entities: async () => {
                const [
                    { PresentationConfig },
                    { WebhookEndpointEntity },
                    { TenantEntity },
                    { ClientEntity },
                ] = await Promise.all([
                    import(
                        "../src/verifier/presentations/entities/presentation-config.entity.js"
                    ),
                    import(
                        "../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js"
                    ),
                    import("../src/auth/tenant/entities/tenant.entity.js"),
                    import("../src/auth/client/entities/client.entity.js"),
                ]);
                return [
                    PresentationConfig,
                    WebhookEndpointEntity,
                    TenantEntity,
                    ClientEntity,
                ];
            },
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "presentation_config" ("id", "tenantId", "dcql_query") VALUES ('pid', 't', '{"credentials":[]}')`,
            ],
            row: `"id" = 'pid'`,
            defaultValue: { sqlite: 0, postgres: false },
        },
    );

    describeNullableColumn(
        "AddEventsToWebhookEndpoint1787400000000",
        new AddEventsToWebhookEndpoint1787400000000(),
        {
            table: "webhook_endpoint_entity",
            column: "events",
            entities: async () => {
                const [
                    { WebhookEndpointEntity },
                    { TenantEntity },
                    { ClientEntity },
                ] = await Promise.all([
                    import(
                        "../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js"
                    ),
                    import("../src/auth/tenant/entities/tenant.entity.js"),
                    import("../src/auth/client/entities/client.entity.js"),
                ]);
                return [WebhookEndpointEntity, TenantEntity, ClientEntity];
            },
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "webhook_endpoint_entity" ("id", "tenantId", "name", "url", "auth") VALUES ('orders', 't', 'Orders', 'https://orders.example/hook', '{"type":"none"}')`,
            ],
            row: `"id" = 'orders'`,
        },
    );

    const sessionEntities = async () => {
        const [
            { Session },
            { SessionLogEntry },
            { TenantEntity },
            { ClientEntity },
        ] = await Promise.all([
            import("../src/session/entities/session.entity.js"),
            import("../src/session/entities/session-log-entry.entity.js"),
            import("../src/auth/tenant/entities/tenant.entity.js"),
            import("../src/auth/client/entities/client.entity.js"),
        ]);
        return [Session, SessionLogEntry, TenantEntity, ClientEntity];
    };
    const sessionSeed = [
        `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
        `INSERT INTO "session" ("id", "tenantId", "notifications") VALUES ('00000000-0000-4000-8000-000000000001', 't', '[]')`,
    ];
    for (const column of [
        "issuancePolicies",
        "completedPresentationConfigIds",
    ]) {
        describeNullableColumn(
            `AddIssuancePolicy1787800000000 (session.${column})`,
            new AddIssuancePolicy1787800000000(),
            {
                table: "session",
                column,
                entities: sessionEntities,
                seed: sessionSeed,
                row: `"id" = '00000000-0000-4000-8000-000000000001'`,
            },
        );
    }

    const credentialConfigEntities = async () =>
        Promise.all([
            import("../src/auth/tenant/entities/tenant.entity.js").then(
                (m) => m.TenantEntity,
            ),
            import("../src/auth/client/entities/client.entity.js").then(
                (m) => m.ClientEntity,
            ),
            import("../src/crypto/key/entities/key-chain.entity.js").then(
                (m) => m.KeyChainEntity,
            ),
            import(
                "../src/issuer/configuration/attribute-provider/entities/attribute-provider.entity.js"
            ).then((m) => m.AttributeProviderEntity),
            import(
                "../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js"
            ).then((m) => m.WebhookEndpointEntity),
            import(
                "../src/issuer/configuration/credentials/entities/credential.entity.js"
            ).then((m) => m.CredentialConfig),
            import(
                "../src/issuer/configuration/issuance-policy/entities/issuance-policy.entity.js"
            ).then((m) => m.IssuancePolicyEntity),
            import(
                "../src/issuer/configuration/issuance-policy/entities/issuance-policy-version.entity.js"
            ).then((m) => m.IssuancePolicyVersionEntity),
            import(
                "../src/issuer/configuration/credentials/entities/credential-config-version.entity.js"
            ).then((m) => m.CredentialConfigVersionEntity),
        ]);

    describeNullableColumn(
        "AddIssuancePolicy1787800000000 (credential_config.policyId)",
        new AddIssuancePolicy1787800000000(),
        {
            table: "credential_config",
            column: "policyId",
            entities: credentialConfigEntities,
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "credential_config" ("id", "tenantId", "config", "fields") VALUES ('pid', 't', '{"format":"dc+sd-jwt","display":[]}', '[]')`,
            ],
            row: `"id" = 'pid'`,
            // The tables come with the same migration: they match the
            // entities and are removed again.
            afterUp: async (dataSource) => {
                await dataSource.query(
                    `INSERT INTO "issuance_policy_entity" ("id", "tenantId", "oid", "rules", "version") VALUES ('qeaa', 't', '1.2.3', '{}', 1)`,
                );
                await dataSource.query(
                    `INSERT INTO "issuance_policy_version_entity" ("tenantId", "policyId", "version", "oid", "rules") VALUES ('t', 'qeaa', 1, '1.2.3', '{}')`,
                );
                // One row per policy ID and version.
                await expect(
                    dataSource.query(
                        `INSERT INTO "issuance_policy_version_entity" ("tenantId", "policyId", "version", "oid", "rules") VALUES ('t', 'qeaa', 1, '1.2.4', '{}')`,
                    ),
                ).rejects.toThrow();
                const [version] = await dataSource.query(
                    `SELECT "createdAt" FROM "issuance_policy_version_entity"`,
                );
                expect(version.createdAt).toBeTruthy();
            },
        },
    );

    for (const [column, defaultValue] of [
        ["version", { sqlite: 1, postgres: 1 }],
        ["disabled", { sqlite: 0, postgres: false }],
    ] as const) {
        describeNullableColumn(
            `AddCredentialConfigVersions1788300000000 (credential_config.${column})`,
            new AddCredentialConfigVersions1788300000000(),
            {
                table: "credential_config",
                column,
                entities: credentialConfigEntities,
                seed: [
                    `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                    `INSERT INTO "credential_config" ("id", "tenantId", "config", "fields") VALUES ('pid', 't', '{"format":"dc+sd-jwt","display":[]}', '[]')`,
                ],
                row: `"id" = 'pid'`,
                defaultValue,
                // The version table comes with the same migration: one row
                // per configuration ID and version, kept per tenant.
                afterUp: async (dataSource) => {
                    await dataSource.query(
                        `INSERT INTO "credential_config_version_entity" ("tenantId", "credentialConfigId", "version", "content") VALUES ('t', 'pid', 1, '{}')`,
                    );
                    await expect(
                        dataSource.query(
                            `INSERT INTO "credential_config_version_entity" ("tenantId", "credentialConfigId", "version", "content") VALUES ('t', 'pid', 1, '{"lifeTime":1}')`,
                        ),
                    ).rejects.toThrow();
                    const [version] = await dataSource.query(
                        `SELECT "createdAt" FROM "credential_config_version_entity"`,
                    );
                    expect(version.createdAt).toBeTruthy();
                    await dataSource.query(
                        `DELETE FROM "credential_config_version_entity"`,
                    );
                },
            },
        );
    }

    describeNullableSessionColumn(
        "AddCredentialConfigVersions1788300000000 (session)",
        new AddCredentialConfigVersions1788300000000(),
        "credentialConfigVersions",
    );

    describeNullableColumn(
        "AddSubjectBinding1787900000000 (credential_config)",
        new AddSubjectBinding1787900000000(),
        {
            table: "credential_config",
            column: "subjectBinding",
            entities: credentialConfigEntities,
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "credential_config" ("id", "tenantId", "config", "fields") VALUES ('pid', 't', '{"format":"dc+sd-jwt","display":[]}', '[]')`,
            ],
            row: `"id" = 'pid'`,
        },
    );

    describeNullableSessionColumn(
        "AddSubjectBinding1787900000000 (session)",
        new AddSubjectBinding1787900000000(),
        "subjectBindings",
    );

    describeNullableColumn(
        "AddDeferredApproval1788000000000",
        new AddDeferredApproval1788000000000(),
        {
            table: "deferred_transaction_entity",
            column: "revision",
            entities: async () => {
                const [
                    { DeferredTransactionEntity },
                    { TenantEntity },
                    { ClientEntity },
                ] = await Promise.all([
                    import(
                        "../src/issuer/issuance/oid4vci/entities/deferred-transaction.entity.js"
                    ),
                    import("../src/auth/tenant/entities/tenant.entity.js"),
                    import("../src/auth/client/entities/client.entity.js"),
                ]);
                return [DeferredTransactionEntity, TenantEntity, ClientEntity];
            },
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "deferred_transaction_entity" ("transactionId", "tenantId", "sessionId", "credentialConfigurationId", "status", "interval", "expiresAt") VALUES ('7c9e6679-7425-40de-944b-e07fc1f90ae7', 't', '7c9e6679-7425-40de-944b-e07fc1f90ae8', 'pid', 'pending', 5, '2030-01-01 00:00:00')`,
            ],
            row: `"transactionId" = '7c9e6679-7425-40de-944b-e07fc1f90ae7'`,
            defaultValue: { sqlite: 0, postgres: 0 },
            // An existing transaction needs no approval and holds no dataset.
            afterUp: async (dataSource) => {
                const [row] = await dataSource.query(
                    `SELECT "approvalsRequired", "datasetDigest", "claims", "rejectionReason" FROM "deferred_transaction_entity"`,
                );
                expect(row).toEqual({
                    approvalsRequired: 0,
                    datasetDigest: null,
                    claims: null,
                    rejectionReason: null,
                });
            },
        },
    );

    // The same migration also adds the approval rule of a credential
    // configuration and who created an offer.
    describeNullableColumn(
        "AddDeferredApproval1788000000000 (credential_config.approval)",
        new AddDeferredApproval1788000000000(),
        {
            table: "credential_config",
            column: "approval",
            entities: credentialConfigEntities,
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "credential_config" ("id", "tenantId", "config", "fields") VALUES ('pid', 't', '{"format":"dc+sd-jwt","display":[]}', '[]')`,
            ],
            // An existing configuration issues without approval.
            row: `"id" = 'pid'`,
        },
    );

    describeNullableSessionColumn(
        "AddDeferredApproval1788000000000 (session.createdBy)",
        new AddDeferredApproval1788000000000(),
        "createdBy",
    );

    const statusListPublicationEntities = async () => {
        const [{ StatusListEntity }, { TenantEntity }, { ClientEntity }] =
            await Promise.all([
                import(
                    "../src/issuer/status-list/entities/status-list.entity.js"
                ),
                import("../src/auth/tenant/entities/tenant.entity.js"),
                import("../src/auth/client/entities/client.entity.js"),
            ]);
        return [StatusListEntity, TenantEntity, ClientEntity];
    };

    describeNullableColumn(
        "AddStatusListPublication1788400000000 (status_list_entity)",
        new AddStatusListPublication1788400000000(),
        {
            table: "status_list_entity",
            column: "publicationAttempts",
            entities: statusListPublicationEntities,
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "status_list_entity" ("id", "tenantId", "elements", "stack", "bits", "version") VALUES ('list-1', 't', '[0]', '[]', 1, 1)`,
            ],
            row: `"id" = 'list-1'`,
            defaultValue: { sqlite: 0, postgres: 0 },
            // An existing list keeps EUDIPLO's URI and has nothing pushed yet.
            afterUp: async (dataSource) => {
                const [row] = await dataSource.query(
                    `SELECT "uri", "cwtUri", "publishedTarget", "publicationRetryAt" FROM "status_list_entity"`,
                );
                expect(row).toEqual({
                    uri: null,
                    cwtUri: null,
                    publishedTarget: null,
                    publicationRetryAt: null,
                });
            },
        },
    );

    describeNullableColumn(
        "AddTenantStatusListPublication1788400000001",
        new AddTenantStatusListPublication1788400000001(),
        {
            table: "tenant_entity",
            column: "statusListPublication",
            entities: statusListPublicationEntities,
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
            ],
            row: `"id" = 't'`,
        },
    );

    describeNullableColumn(
        "AddClientSecretRef1788900000000",
        new AddClientSecretRef1788900000000(),
        {
            table: "client_entity",
            column: "secretRef",
            entities: statusListPublicationEntities,
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "client_entity" ("clientId", "tenantId", "secret", "roles") VALUES ('app', 't', 'hash', '[]')`,
            ],
            row: `"clientId" = 'app'`,
        },
    );

    describeNullableSessionColumn(
        "AddSessionCredentialLifetimes1788200000000",
        new AddSessionCredentialLifetimes1788200000000(),
        "credentialLifetimes",
    );

    describe("NormalizeTrustListEntityInfo1786200000000", () => {
        const entity = (info: Record<string, unknown>) => ({
            type: "internal",
            issuerKeyChainId: "issuer",
            revocationKeyChainId: "status",
            info: { name: "Example", ...info },
        });

        /** `trust_list` as 9.x stored it: `entityConfig` is `json` on PostgreSQL. */
        async function seed(dataSource: DataSource, jsonType: string) {
            await dataSource.query(
                `CREATE TABLE "trust_list" ("id" varchar NOT NULL, "tenantId" varchar NOT NULL, "entityConfig" ${jsonType}, PRIMARY KEY ("id", "tenantId"))`,
            );
            const param = (n: number) =>
                dataSource.options.type === "postgres" ? `$${n}` : "?";
            const rows: Array<[string, unknown]> = [
                [
                    "legacy",
                    [
                        entity({ country: "gb", lang: "DE-AT" }),
                        entity({ country: "Germany" }),
                    ],
                ],
                ["empty", null],
            ];
            for (const [id, entities] of rows) {
                await dataSource.query(
                    `INSERT INTO "trust_list" ("id", "tenantId", "entityConfig") VALUES (${param(1)}, 't', ${param(2)})`,
                    [id, entities === null ? null : JSON.stringify(entities)],
                );
            }
        }

        async function expectNormalized(dataSource: DataSource) {
            const log = vi.spyOn(console, "log").mockImplementation(() => {});
            const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
            const queryRunner = dataSource.createQueryRunner();
            const migration = new NormalizeTrustListEntityInfo1786200000000();
            try {
                await migration.up(queryRunner);
                await migration.up(queryRunner);
            } finally {
                await queryRunner.release();
                log.mockRestore();
                warn.mockRestore();
            }

            const stored: Array<{ id: string; entityConfig: unknown }> =
                await dataSource.query(
                    `SELECT "id", "entityConfig" FROM "trust_list" ORDER BY "id"`,
                );
            const read = (value: unknown) =>
                typeof value === "string" ? JSON.parse(value) : value;
            expect(
                stored.map((row) => [row.id, read(row.entityConfig)]),
            ).toEqual([
                ["empty", null],
                [
                    "legacy",
                    [
                        entity({ country: "UK", lang: "de-at" }),
                        entity({ country: "Germany" }),
                    ],
                ],
            ]);
        }

        describe("SQLite", () => {
            let dataSource: DataSource;
            let tmpDir: string;

            beforeAll(async () => {
                tmpDir = mkdtempSync(join(tmpdir(), "eudiplo-migration-test-"));
                dataSource = await new DataSource({
                    type: "better-sqlite3",
                    database: join(tmpDir, "test.db"),
                }).initialize();
                await seed(dataSource, "text");
            }, 30_000);

            afterAll(async () => {
                await dataSource?.destroy();
                if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
            });

            test("fixes country and lang, keeps the rest and is idempotent", async () => {
                await expectNormalized(dataSource);
            });
        });

        describeWithContainers("PostgreSQL", () => {
            let dataSource: DataSource;
            let postgresContainer: StartedPostgreSqlContainer;

            beforeAll(async () => {
                postgresContainer = await new PostgreSqlContainer(
                    "postgres:alpine",
                ).start();
                dataSource = await new DataSource({
                    type: "postgres",
                    url: postgresContainer.getConnectionUri(),
                }).initialize();
                await seed(dataSource, "json");
            }, 60_000);

            afterAll(async () => {
                await dataSource?.destroy();
                await postgresContainer?.stop();
            });

            test("fixes country and lang in a json column and is idempotent", async () => {
                await expectNormalized(dataSource);
            });
        });
    });

    describe("AddTrustListProfile1787250000000", () => {
        const entity = (providerType?: string) => ({
            type: "internal",
            issuerKeyChainId: "issuer",
            revocationKeyChainId: "status",
            ...(providerType ? { providerType } : {}),
            info: {
                name: "Example",
                contactUri: "info@example.com",
                website: "https://example.com/",
                memberState: "DE",
                country: "DE",
                phone: "+49-30-1",
                streetAddress: "Example Street 1",
                uri: "https://example.com/terms",
            },
        });
        const lists: Array<[string, unknown[]]> = [
            ["eaa", [entity(), entity("attestation-provider")]],
            ["wallet", [entity("wallet-provider")]],
            ["mixed", [entity("wallet-provider"), entity()]],
        ];

        /** `trust_list` as 10.x stored it: `entityConfig` and `data` are `json` on PostgreSQL. */
        async function seed(dataSource: DataSource, jsonType: string) {
            await dataSource.query(
                `CREATE TABLE "trust_list" ("id" varchar NOT NULL, "tenantId" varchar NOT NULL, "entityConfig" ${jsonType}, "data" ${jsonType}, "jwt" varchar NOT NULL, PRIMARY KEY ("id", "tenantId"))`,
            );
            const param = (n: number) =>
                dataSource.options.type === "postgres" ? `$${n}` : "?";
            for (const [id, entities] of lists) {
                await dataSource.query(
                    `INSERT INTO "trust_list" ("id", "tenantId", "entityConfig", "data", "jwt") VALUES (${param(1)}, 't', ${param(2)}, ${param(3)}, ${param(4)})`,
                    [
                        id,
                        JSON.stringify(entities),
                        JSON.stringify({ LoTE: { id } }),
                        `${id}-jwt`,
                    ],
                );
            }
        }

        async function expectMigrated(dataSource: DataSource) {
            const log = vi.spyOn(console, "log").mockImplementation(() => {});
            const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
            const migration = new AddTrustListProfile1787250000000();
            const run = async (step: "up" | "down") => {
                const queryRunner = dataSource.createQueryRunner();
                try {
                    await migration[step](queryRunner);
                } finally {
                    await queryRunner.release();
                }
            };
            const read = (value: unknown) =>
                typeof value === "string" ? JSON.parse(value) : value;
            try {
                await run("up");
                await run("up");

                const stored: Array<Record<string, unknown>> =
                    await dataSource.query(
                        `SELECT "id", "profile", "entityConfig", "upgradeIssues", "data", "jwt" FROM "trust_list" ORDER BY "id"`,
                    );
                expect(
                    stored.map((row) => ({
                        id: row.id,
                        profile: row.profile,
                        entityConfig: read(row.entityConfig),
                        issues: (
                            read(row.upgradeIssues) as Array<{ code: string }>
                        ).map((issue) => issue.code),
                        data: read(row.data),
                        jwt: row.jwt,
                    })),
                ).toEqual([
                    {
                        id: "eaa",
                        profile: "eaa-providers",
                        entityConfig: [entity(), entity()],
                        issues: ["TRUST_LIST_SCHEME_MISSING"],
                        data: { LoTE: { id: "eaa" } },
                        jwt: "eaa-jwt",
                    },
                    {
                        id: "mixed",
                        profile: "eaa-providers",
                        // Kept, so the operator sees which entity was which.
                        entityConfig: [entity("wallet-provider"), entity()],
                        issues: [
                            "TRUST_LIST_SCHEME_MISSING",
                            "TRUST_LIST_PROFILE_MIXED",
                        ],
                        data: { LoTE: { id: "mixed" } },
                        jwt: "mixed-jwt",
                    },
                    {
                        id: "wallet",
                        profile: "wallet-providers",
                        entityConfig: [entity()],
                        issues: [
                            "TRUST_LIST_SCHEME_MISSING",
                            "TRUST_LIST_WALLET_SOLUTION_MISSING",
                        ],
                        data: { LoTE: { id: "wallet" } },
                        jwt: "wallet-jwt",
                    },
                ]);

                await run("down");
                const reverted: Array<Record<string, unknown>> =
                    await dataSource.query(
                        `SELECT * FROM "trust_list" ORDER BY "id"`,
                    );
                expect(
                    reverted.map((row) => [row.id, read(row.entityConfig)]),
                ).toEqual([
                    ["eaa", [entity(), entity()]],
                    ["mixed", [entity("wallet-provider"), entity()]],
                    ["wallet", [entity("wallet-provider")]],
                ]);
                expect(reverted[0]).not.toHaveProperty("profile");
                expect(reverted[0]).not.toHaveProperty("upgradeIssues");
            } finally {
                log.mockRestore();
                warn.mockRestore();
            }
        }

        describe("SQLite", () => {
            let dataSource: DataSource;
            let tmpDir: string;

            beforeAll(async () => {
                tmpDir = mkdtempSync(join(tmpdir(), "eudiplo-migration-test-"));
                dataSource = await new DataSource({
                    type: "better-sqlite3",
                    database: join(tmpDir, "test.db"),
                }).initialize();
                await seed(dataSource, "text");
            }, 30_000);

            afterAll(async () => {
                await dataSource?.destroy();
                if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
            });

            test("derives the profile, keeps the published list, is idempotent and reverts", async () => {
                await expectMigrated(dataSource);
            });
        });

        describeWithContainers("PostgreSQL", () => {
            let dataSource: DataSource;
            let postgresContainer: StartedPostgreSqlContainer;

            beforeAll(async () => {
                postgresContainer = await new PostgreSqlContainer(
                    "postgres:alpine",
                ).start();
                dataSource = await new DataSource({
                    type: "postgres",
                    url: postgresContainer.getConnectionUri(),
                }).initialize();
                await seed(dataSource, "json");
            }, 60_000);

            afterAll(async () => {
                await dataSource?.destroy();
                await postgresContainer?.stop();
            });

            test("derives the profile in json columns, is idempotent and reverts", async () => {
                await expectMigrated(dataSource);
            });
        });
    });

    describeNullableColumn(
        "AddCredentialStatusChanges1787560000000",
        new AddCredentialStatusChanges1787560000000(),
        {
            table: "status_mapping",
            column: "reference",
            entities: async () => {
                const [
                    { StatusMapping },
                    { StatusListEntity },
                    { BulkRevocationEntity },
                    { TenantEntity },
                    { ClientEntity },
                ] = await Promise.all([
                    import(
                        "../src/issuer/status-list/entities/status-mapping.entity.js"
                    ),
                    import(
                        "../src/issuer/status-list/entities/status-list.entity.js"
                    ),
                    import(
                        "../src/issuer/status-list/entities/bulk-revocation.entity.js"
                    ),
                    import("../src/auth/tenant/entities/tenant.entity.js"),
                    import("../src/auth/client/entities/client.entity.js"),
                ]);
                return [
                    StatusMapping,
                    StatusListEntity,
                    BulkRevocationEntity,
                    TenantEntity,
                    ClientEntity,
                ];
            },
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "status_list_entity" ("id", "tenantId", "elements", "stack", "bits", "version") VALUES ('list-1', 't', '[1]', '[]', 1, 1)`,
                `INSERT INTO "status_mapping" ("tenantId", "sessionId", "statusListId", "list", "index", "credentialConfigurationId") VALUES ('t', 's', 'list-1', 'https://issuer.example/list-1', 0, 'c')`,
            ],
            row: `"sessionId" = 's'`,
            afterUp: async (dataSource) => {
                const mappings = dataSource.getRepository("StatusMapping");
                const issuedAt = new Date("2026-03-01T10:15:30.250Z");
                await mappings.update(
                    { sessionId: "s" },
                    { issuedAt, statusReason: "fraud", keyChainId: "k" },
                );
                expect(
                    await mappings.findOneByOrFail({ sessionId: "s" }),
                ).toMatchObject({
                    issuedAt,
                    statusReason: "fraud",
                    keyChainId: "k",
                    statusComment: null,
                });
                expect(
                    await dataSource
                        .createQueryRunner()
                        .hasTable("bulk_revocation"),
                ).toBe(true);
            },
        },
    );

    describeNullableSessionColumn(
        "AddAccessKeyChainIdToSession1784900000000",
        new AddAccessKeyChainIdToSession1784900000000(),
        "accessKeyChainId",
    );

    describeNullableColumn(
        "AddStatusUpdatedAtToStatusMapping1785700000000",
        new AddStatusUpdatedAtToStatusMapping1785700000000(),
        {
            table: "status_mapping",
            column: "statusUpdatedAt",
            entities: async () => {
                const [
                    { StatusMapping },
                    { StatusListEntity },
                    { TenantEntity },
                    { ClientEntity },
                ] = await Promise.all([
                    import(
                        "../src/issuer/status-list/entities/status-mapping.entity.js"
                    ),
                    import(
                        "../src/issuer/status-list/entities/status-list.entity.js"
                    ),
                    import("../src/auth/tenant/entities/tenant.entity.js"),
                    import("../src/auth/client/entities/client.entity.js"),
                ]);
                return [
                    StatusMapping,
                    StatusListEntity,
                    TenantEntity,
                    ClientEntity,
                ];
            },
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "status_list_entity" ("id", "tenantId", "elements", "stack", "bits", "version") VALUES ('list-1', 't', '[1]', '[]', 1, 1)`,
                `INSERT INTO "status_mapping" ("tenantId", "sessionId", "statusListId", "list", "index", "credentialConfigurationId") VALUES ('t', 's', 'list-1', 'https://issuer.example/list-1', 0, 'c')`,
            ],
            row: `"sessionId" = 's'`,
            afterUp: async (dataSource) => {
                const mappings = dataSource.getRepository("StatusMapping");
                const changedAt = new Date("2026-03-01T10:15:30.250Z");
                await mappings.update(
                    { sessionId: "s" },
                    { statusUpdatedAt: changedAt },
                );
                expect(
                    (await mappings.findOneByOrFail({ sessionId: "s" }))
                        .statusUpdatedAt,
                ).toEqual(changedAt);
                // Stored as epoch milliseconds, independent of the process
                // time zone.
                const [row] = await dataSource.query(
                    `SELECT "statusUpdatedAt" FROM "status_mapping" WHERE "sessionId" = 's'`,
                );
                expect(row.statusUpdatedAt).not.toBeInstanceOf(Date);
                expect(Number(row.statusUpdatedAt)).toBe(changedAt.getTime());
            },
        },
    );

    describeNullableSessionColumn(
        "AddCancelReasonToSession1785100000000",
        new AddCancelReasonToSession1785100000000(),
        "cancelReason",
    );

    describe("AddWalletAttestationStatusCheckMode1785000000000", () => {
        const migration =
            new AddWalletAttestationStatusCheckMode1785000000000();
        const column = "walletAttestationStatusCheckMode";

        /** Issuance config schema from the entities, then the column removed again. */
        async function issuanceSchemaBefore(
            options:
                | { type: "better-sqlite3"; database: string }
                | { type: "postgres"; url: string },
        ): Promise<{
            dataSource: DataSource;
            driftAfterSynchronize: string[];
        }> {
            const [
                { Session },
                { SessionLogEntry },
                { TenantEntity },
                { ClientEntity },
                { IssuanceConfig },
            ] = await Promise.all([
                import("../src/session/entities/session.entity.js"),
                import("../src/session/entities/session-log-entry.entity.js"),
                import("../src/auth/tenant/entities/tenant.entity.js"),
                import("../src/auth/client/entities/client.entity.js"),
                import(
                    "../src/issuer/configuration/issuance/entities/issuance-config.entity.js"
                ),
            ]);
            const dataSource = new DataSource({
                ...options,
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
            const driftAfterSynchronize = await drift(dataSource);

            const queryRunner = dataSource.createQueryRunner();
            await migration.down(queryRunner);
            await queryRunner.release();
            await dataSource.query(
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
            );
            await dataSource.query(
                `INSERT INTO "issuance_config" ("tenantId", "authorizationServers") VALUES ('t', '[]')`,
            );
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
                (
                    await queryRunner.getTable("issuance_config")
                )?.findColumnByName(column),
            ).toBeUndefined();

            await migration.up(queryRunner);
            await migration.up(queryRunner);

            const added = (
                await queryRunner.getTable("issuance_config")
            )?.findColumnByName(column);
            expect(added?.isNullable).toBe(true);
            await expect(
                dataSource.query(
                    `SELECT "${column}" FROM "issuance_config" WHERE "tenantId" = 't'`,
                ),
            ).resolves.toEqual([{ [column]: null }]);
            // SQLite always rebuilds the table here; only the column order
            // differs, so the drift check is for PostgreSQL.
            if (dataSource.options.type === "postgres") {
                expect(await drift(dataSource)).toEqual(driftAfterSynchronize);
            }

            await migration.down(queryRunner);
            expect(
                (
                    await queryRunner.getTable("issuance_config")
                )?.findColumnByName(column),
            ).toBeUndefined();
            await queryRunner.release();
        }

        describe("SQLite", () => {
            let dataSource: DataSource;
            let driftAfterSynchronize: string[];
            let tmpDir: string;

            beforeAll(async () => {
                tmpDir = mkdtempSync(join(tmpdir(), "eudiplo-migration-test-"));
                ({ dataSource, driftAfterSynchronize } =
                    await issuanceSchemaBefore({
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
            let postgresContainer: StartedPostgreSqlContainer;

            beforeAll(async () => {
                postgresContainer = await new PostgreSqlContainer(
                    "postgres:alpine",
                ).start();
                ({ dataSource, driftAfterSynchronize } =
                    await issuanceSchemaBefore({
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

    describe("DropIssuanceSigningKeyId1785900000000", () => {
        const migration = new DropIssuanceSigningKeyId1785900000000();
        const table = "issuance_config";
        const column = "signingKeyId";
        const servers = [{ type: "built-in", id: "issuer-built-in" }];

        /** Issuance config schema from the entities, plus the 9.x column with a value. */
        async function issuanceSchemaBefore(
            options:
                | { type: "better-sqlite3"; database: string }
                | { type: "postgres"; url: string },
        ): Promise<{
            dataSource: DataSource;
            driftAfterSynchronize: string[];
        }> {
            const [
                { Session },
                { SessionLogEntry },
                { TenantEntity },
                { ClientEntity },
                { IssuanceConfig },
            ] = await Promise.all([
                import("../src/session/entities/session.entity.js"),
                import("../src/session/entities/session-log-entry.entity.js"),
                import("../src/auth/tenant/entities/tenant.entity.js"),
                import("../src/auth/client/entities/client.entity.js"),
                import(
                    "../src/issuer/configuration/issuance/entities/issuance-config.entity.js"
                ),
            ]);
            const dataSource = new DataSource({
                ...options,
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
            const driftAfterSynchronize = await drift(dataSource);

            const queryRunner = dataSource.createQueryRunner();
            await migration.down(queryRunner);
            await queryRunner.release();
            await dataSource.query(
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
            );
            await dataSource.query(
                `INSERT INTO "${table}" ("tenantId", "authorizationServers", "${column}") VALUES ('t', '${JSON.stringify(servers)}', 'credential-key')`,
            );
            return { dataSource, driftAfterSynchronize };
        }

        const drift = async (dataSource: DataSource) =>
            (await dataSource.driver.createSchemaBuilder().log()).upQueries
                .map((query) => query.query)
                .sort();

        async function expectDroppedAndReversible(
            dataSource: DataSource,
            driftAfterSynchronize: string[],
        ) {
            const queryRunner = dataSource.createQueryRunner();
            expect(
                (await queryRunner.getTable(table))?.findColumnByName(column),
            ).toBeDefined();

            await migration.up(queryRunner);
            await migration.up(queryRunner);

            expect(
                (await queryRunner.getTable(table))?.findColumnByName(column),
            ).toBeUndefined();
            // SQLite rebuilds the table; the other columns keep their values.
            const [row] = await dataSource.query(
                `SELECT "authorizationServers" FROM "${table}" WHERE "tenantId" = 't'`,
            );
            const stored = row.authorizationServers;
            expect(
                typeof stored === "string" ? JSON.parse(stored) : stored,
            ).toEqual(servers);
            if (dataSource.options.type === "postgres") {
                expect(await drift(dataSource)).toEqual(driftAfterSynchronize);
            }

            await migration.down(queryRunner);
            expect(
                (await queryRunner.getTable(table))?.findColumnByName(column)
                    ?.isNullable,
            ).toBe(true);
            await queryRunner.release();
        }

        describe("SQLite", () => {
            let dataSource: DataSource;
            let driftAfterSynchronize: string[];
            let tmpDir: string;

            beforeAll(async () => {
                tmpDir = mkdtempSync(join(tmpdir(), "eudiplo-migration-test-"));
                ({ dataSource, driftAfterSynchronize } =
                    await issuanceSchemaBefore({
                        type: "better-sqlite3",
                        database: join(tmpDir, "test.db"),
                    }));
            }, 30_000);

            afterAll(async () => {
                await dataSource?.destroy();
                if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
            });

            test("drops the column, keeps the rows, is idempotent and reversible", async () => {
                await expectDroppedAndReversible(
                    dataSource,
                    driftAfterSynchronize,
                );
            });
        });

        describeWithContainers("PostgreSQL", () => {
            let dataSource: DataSource;
            let driftAfterSynchronize: string[];
            let postgresContainer: StartedPostgreSqlContainer;

            beforeAll(async () => {
                postgresContainer = await new PostgreSqlContainer(
                    "postgres:alpine",
                ).start();
                ({ dataSource, driftAfterSynchronize } =
                    await issuanceSchemaBefore({
                        type: "postgres",
                        url: postgresContainer.getConnectionUri(),
                    }));
            }, 60_000);

            afterAll(async () => {
                await dataSource?.destroy();
                await postgresContainer?.stop();
            });

            test("drops the column, keeps the rows, is idempotent and reversible", async () => {
                await expectDroppedAndReversible(
                    dataSource,
                    driftAfterSynchronize,
                );
            });
        });
    });

    describe("AddRelyingPartyContactToRegistrarConfig1785200000000", () => {
        const migration =
            new AddRelyingPartyContactToRegistrarConfig1785200000000();
        const table = "registrar_config_entity";
        const column = "relyingPartyContact";
        let dataSource: DataSource;
        let tmpDir: string;

        beforeAll(async () => {
            tmpDir = mkdtempSync(join(tmpdir(), "eudiplo-migration-test-"));
            const { TenantEntity } = await import(
                "../src/auth/tenant/entities/tenant.entity.js"
            );
            const { ClientEntity } = await import(
                "../src/auth/client/entities/client.entity.js"
            );
            dataSource = new DataSource({
                type: "better-sqlite3",
                database: join(tmpDir, "test.db"),
                entities: [TenantEntity, ClientEntity],
                synchronize: true,
                logging: false,
            });
            await dataSource.initialize();
            // The entity is gone; the later migration's down() creates the
            // 9.x table, which this migration then changes.
            const queryRunner = dataSource.createQueryRunner();
            await new RemoveSandboxRegistrar1786500000000().down(queryRunner);
            await migration.down(queryRunner);
            await queryRunner.release();
            await dataSource.query(
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
            );
            await dataSource.query(
                `INSERT INTO "${table}" ("tenantId", "registrarUrl", "oidcUrl", "clientId", "username", "password") VALUES ('t', 'https://registrar.example', 'https://auth.example', 'c', 'u', 'p')`,
            );
        }, 30_000);

        afterAll(async () => {
            await dataSource?.destroy();
            if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
        });

        test("adds a nullable column on SQLite, keeps the rows, is idempotent and reversible", async () => {
            const queryRunner = dataSource.createQueryRunner();
            expect(
                (await queryRunner.getTable(table))?.findColumnByName(column),
            ).toBeUndefined();

            await migration.up(queryRunner);
            await migration.up(queryRunner);

            expect(
                (await queryRunner.getTable(table))?.findColumnByName(column)
                    ?.isNullable,
            ).toBe(true);
            await expect(
                dataSource.query(
                    `SELECT "${column}" FROM "${table}" WHERE "tenantId" = 't'`,
                ),
            ).resolves.toEqual([{ [column]: null }]);

            await migration.down(queryRunner);
            expect(
                (await queryRunner.getTable(table))?.findColumnByName(column),
            ).toBeUndefined();
            await queryRunner.release();
        });
    });

    describe("RemoveSandboxRegistrar1786500000000", () => {
        const migration = new RemoveSandboxRegistrar1786500000000();
        const now = Math.floor(Date.now() / 1000);
        const unsigned = (payload: Record<string, unknown>) =>
            `e30.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.`;
        const valid = unsigned({ exp: now + 3600 });
        const expired = unsigned({ exp: now - 3600 });
        const purpose = [{ lang: "en", content: "Age check" }];
        const servers = [{ type: "built-in", id: "issuer-built-in" }];

        /** The schema from the entities, then the 10.0 pre-release state with data. */
        async function schemaBefore(
            options:
                | { type: "better-sqlite3"; database: string }
                | { type: "postgres"; url: string },
        ): Promise<{
            dataSource: DataSource;
            driftAfterSynchronize: string[];
        }> {
            const [
                { Session },
                { SessionLogEntry },
                { TenantEntity },
                { ClientEntity },
                { IssuanceConfig },
                { PresentationConfig },
                { WebhookEndpointEntity },
            ] = await Promise.all([
                import("../src/session/entities/session.entity.js"),
                import("../src/session/entities/session-log-entry.entity.js"),
                import("../src/auth/tenant/entities/tenant.entity.js"),
                import("../src/auth/client/entities/client.entity.js"),
                import(
                    "../src/issuer/configuration/issuance/entities/issuance-config.entity.js"
                ),
                import(
                    "../src/verifier/presentations/entities/presentation-config.entity.js"
                ),
                import(
                    "../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js"
                ),
            ]);
            const dataSource = new DataSource({
                ...options,
                entities: [
                    Session,
                    SessionLogEntry,
                    TenantEntity,
                    ClientEntity,
                    IssuanceConfig,
                    PresentationConfig,
                    WebhookEndpointEntity,
                ],
                synchronize: true,
                logging: false,
            });
            await dataSource.initialize();
            const driftAfterSynchronize = await drift(dataSource);

            const queryRunner = dataSource.createQueryRunner();
            await migration.down(queryRunner);
            await queryRunner.release();
            const json = (value: unknown) => `'${JSON.stringify(value)}'`;
            await dataSource.query(
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't'), ('u', 'u')`,
            );
            await dataSource.query(
                `INSERT INTO "registrar_config_entity" ("tenantId", "registrarUrl", "oidcUrl", "clientId", "username", "password") VALUES ('t', 'https://registrar.example', 'https://auth.example', 'c', 'u', 'p')`,
            );
            const presentation = (
                id: string,
                spec: unknown,
                cache: unknown = null,
            ) =>
                dataSource.query(
                    `INSERT INTO "presentation_config" ("id", "tenantId", "dcql_query", "registration_cert", "registrationCertCache") VALUES ('${id}', 't', '{"credentials":[]}', ${json(spec)}, ${cache === null ? "NULL" : json(cache)})`,
                );
            await presentation(
                "generated",
                {
                    body: {
                        purpose,
                        privacy_policy: "https://rp.example/privacy",
                        support_uri: "https://rp.example/support",
                    },
                },
                { jwt: valid, fingerprint: "f" },
            );
            await presentation("expired", { id: "cert-1" }, { jwt: expired });
            await presentation("imported", { jwt: valid, id: "ignored" });
            await dataSource.query(
                `INSERT INTO "issuance_config" ("tenantId", "authorizationServers", "registrationCertificate", "registrationCertificateCache") VALUES ('t', ${json(servers)}, ${json({ enabled: true, mode: "generate", renewal: "manual", jwt: "stale", supportUri: "https://issuer.example/support" })}, ${json({ jwt: valid, fingerprint: "f" })}), ('u', ${json(servers)}, ${json({ enabled: true, mode: "import", jwt: expired })}, NULL)`,
            );
            return { dataSource, driftAfterSynchronize };
        }

        const drift = async (dataSource: DataSource) =>
            (await dataSource.driver.createSchemaBuilder().log()).upQueries
                .map((query) => query.query)
                .sort();

        const parsed = (value: unknown) =>
            typeof value === "string" ? JSON.parse(value) : value;

        async function expectMigratedAndReversible(
            dataSource: DataSource,
            driftAfterSynchronize: string[],
        ) {
            const queryRunner = dataSource.createQueryRunner();
            await migration.up(queryRunner);
            await migration.up(queryRunner);

            expect(
                await queryRunner.getTable("registrar_config_entity"),
            ).toBeUndefined();
            expect(
                (
                    await queryRunner.getTable("presentation_config")
                )?.findColumnByName("registrationCertCache"),
            ).toBeUndefined();
            expect(
                (
                    await queryRunner.getTable("issuance_config")
                )?.findColumnByName("registrationCertificateCache"),
            ).toBeUndefined();

            const presentations = Object.fromEntries(
                (
                    await dataSource.query(
                        `SELECT "id", "registration_cert" FROM "presentation_config"`,
                    )
                ).map((row: { id: string; registration_cert: unknown }) => [
                    row.id,
                    parsed(row.registration_cert),
                ]),
            );
            expect(presentations).toEqual({
                generated: {
                    jwt: valid,
                    purpose,
                    privacy_policy: "https://rp.example/privacy",
                },
                expired: null,
                imported: { jwt: valid },
            });

            const issuance = Object.fromEntries(
                (
                    await dataSource.query(
                        `SELECT "tenantId", "registrationCertificate" FROM "issuance_config"`,
                    )
                ).map(
                    (row: {
                        tenantId: string;
                        registrationCertificate: unknown;
                    }) => [row.tenantId, parsed(row.registrationCertificate)],
                ),
            );
            expect(issuance).toEqual({
                t: {
                    enabled: true,
                    jwt: valid,
                    supportUri: "https://issuer.example/support",
                },
                u: { enabled: true, jwt: expired },
            });

            if (dataSource.options.type === "postgres") {
                expect(await drift(dataSource)).toEqual(driftAfterSynchronize);
            }

            await migration.down(queryRunner);
            expect(
                await queryRunner.getTable("registrar_config_entity"),
            ).toBeDefined();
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

            test("keeps valid generated certificates as JWTs, drops the caches and the registrar table, is idempotent and reversible", async () => {
                await expectMigratedAndReversible(
                    dataSource,
                    driftAfterSynchronize,
                );
            });
        });

        describeWithContainers("PostgreSQL", () => {
            let dataSource: DataSource;
            let driftAfterSynchronize: string[];
            let postgresContainer: StartedPostgreSqlContainer;

            beforeAll(async () => {
                postgresContainer = await new PostgreSqlContainer(
                    "postgres:alpine",
                ).start();
                ({ dataSource, driftAfterSynchronize } = await schemaBefore({
                    type: "postgres",
                    url: postgresContainer.getConnectionUri(),
                }));
            }, 60_000);

            afterAll(async () => {
                await dataSource?.destroy();
                await postgresContainer?.stop();
            });

            test("keeps valid generated certificates as JWTs, drops the caches and the registrar table, is idempotent and reversible", async () => {
                await expectMigratedAndReversible(
                    dataSource,
                    driftAfterSynchronize,
                );
            });
        });
    });
    describe("BackfillIssuanceWalletNonce1785300000000", () => {
        const migration = new BackfillIssuanceWalletNonce1785300000000();
        const issuance = "00000000-0000-4000-8000-000000000001";
        const presentation = "00000000-0000-4000-8000-000000000002";
        const withNonce = "00000000-0000-4000-8000-000000000003";
        /** Session of a wallet-initiated authorization request: no offer. */
        const walletInitiated = "00000000-0000-4000-8000-000000000004";

        async function sessionsBefore(
            options:
                | { type: "better-sqlite3"; database: string }
                | { type: "postgres"; url: string },
        ): Promise<DataSource> {
            const [
                { Session },
                { SessionLogEntry },
                { TenantEntity },
                { ClientEntity },
            ] = await Promise.all([
                import("../src/session/entities/session.entity.js"),
                import("../src/session/entities/session-log-entry.entity.js"),
                import("../src/auth/tenant/entities/tenant.entity.js"),
                import("../src/auth/client/entities/client.entity.js"),
            ]);
            const dataSource = new DataSource({
                ...options,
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
            await dataSource.query(
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
            );
            for (const [id, requestId, walletNonce] of [
                [issuance, null, null],
                [presentation, "age-check", null],
                [withNonce, null, "random-nonce"],
                [walletInitiated, null, null],
            ]) {
                await dataSource.getRepository(Session).insert({
                    id: id as string,
                    tenantId: "t",
                    requestId: requestId ?? undefined,
                    walletNonce: walletNonce ?? undefined,
                } as never);
            }
            // The offer request is encrypted at rest; any value marks an offer.
            await dataSource.query(
                `UPDATE "session" SET "credentialPayload" = 'offer' WHERE "id" IN ('${issuance}', '${withNonce}')`,
            );
            return dataSource;
        }

        async function expectBackfilledAndReversible(dataSource: DataSource) {
            const nonces = async () =>
                Object.fromEntries(
                    (
                        (await dataSource.query(
                            `SELECT "id", "walletNonce" FROM "session"`,
                        )) as { id: string; walletNonce: string | null }[]
                    ).map((row) => [row.id, row.walletNonce]),
                );
            const queryRunner = dataSource.createQueryRunner();
            await migration.up(queryRunner);
            await migration.up(queryRunner);
            // Only offers without a wallet reference get their ID; presentation
            // and wallet-initiated sessions are never found by it.
            expect(await nonces()).toEqual({
                [issuance]: issuance,
                [presentation]: null,
                [withNonce]: "random-nonce",
                [walletInitiated]: null,
            });

            await migration.down(queryRunner);
            expect(await nonces()).toEqual({
                [issuance]: null,
                [presentation]: null,
                [withNonce]: "random-nonce",
                [walletInitiated]: null,
            });
            await queryRunner.release();
        }

        describe("SQLite", () => {
            let dataSource: DataSource;
            let tmpDir: string;

            beforeAll(async () => {
                tmpDir = mkdtempSync(join(tmpdir(), "eudiplo-migration-test-"));
                dataSource = await sessionsBefore({
                    type: "better-sqlite3",
                    database: join(tmpDir, "test.db"),
                });
            }, 30_000);

            afterAll(async () => {
                await dataSource?.destroy();
                if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
            });

            test("gives issuance sessions their ID as wallet reference, is idempotent and reversible", async () => {
                await expectBackfilledAndReversible(dataSource);
            });
        });

        describeWithContainers("PostgreSQL", () => {
            let dataSource: DataSource;
            let postgresContainer: StartedPostgreSqlContainer;

            beforeAll(async () => {
                postgresContainer = await new PostgreSqlContainer(
                    "postgres:alpine",
                ).start();
                dataSource = await sessionsBefore({
                    type: "postgres",
                    url: postgresContainer.getConnectionUri(),
                });
            }, 60_000);

            afterAll(async () => {
                await dataSource?.destroy();
                await postgresContainer?.stop();
            });

            test("gives issuance sessions their ID as wallet reference, is idempotent and reversible", async () => {
                await expectBackfilledAndReversible(dataSource);
            });
        });
    });

    describe("SeparatePresentationWalletReferences1785400000000", () => {
        const migration =
            new SeparatePresentationWalletReferences1785400000000();
        const iso = "00000000-0000-4000-8000-000000000011";
        const isoWithNonce = "00000000-0000-4000-8000-000000000012";
        const oid4vp = "00000000-0000-4000-8000-000000000013";
        const authSession = "00000000-0000-4000-8000-000000000014";
        const authSessionRow = "00000000-0000-4000-8000-000000000015";

        async function sessionsBefore(
            options:
                | { type: "better-sqlite3"; database: string }
                | { type: "postgres"; url: string },
        ): Promise<DataSource> {
            const [
                { Session },
                { SessionLogEntry },
                { TenantEntity },
                { ClientEntity },
                { InteractiveAuthSessionEntity },
            ] = await Promise.all([
                import("../src/session/entities/session.entity.js"),
                import("../src/session/entities/session-log-entry.entity.js"),
                import("../src/auth/tenant/entities/tenant.entity.js"),
                import("../src/auth/client/entities/client.entity.js"),
                import(
                    "../src/issuer/issuance/oid4vci/entities/interactive-auth-session.entity.js"
                ),
            ]);
            const dataSource = new DataSource({
                ...options,
                entities: [
                    Session,
                    SessionLogEntry,
                    TenantEntity,
                    ClientEntity,
                    InteractiveAuthSessionEntity,
                ],
                synchronize: true,
                logging: false,
            });
            await dataSource.initialize();
            const queryRunner = dataSource.createQueryRunner();
            await queryRunner.dropColumn(
                "interactive_auth_session",
                "presentationSessionId",
            );
            await queryRunner.release();
            await dataSource.query(
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
            );
            for (const [id, dcApiProtocol, walletNonce] of [
                [iso, "iso-18013-7", null],
                [isoWithNonce, "iso-18013-7", "random-nonce"],
                [oid4vp, null, null],
            ]) {
                await dataSource.getRepository(Session).insert({
                    id: id as string,
                    tenantId: "t",
                    requestId: "age-check",
                    dcApiProtocol: dcApiProtocol ?? undefined,
                    walletNonce: walletNonce ?? undefined,
                } as never);
            }
            await dataSource.query(
                `INSERT INTO "interactive_auth_session" ("id", "authSession", "tenantId", "clientId", "interactionTypesSupported", "status", "currentStepIndex", "expiresAt", "createdAt", "updatedAt") VALUES ('${authSessionRow}', '${authSession}', 't', 'wallet', 'openid4vp_presentation', 'pending', 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
            );
            return dataSource;
        }

        async function expectBackfilledAndReversible(dataSource: DataSource) {
            const nonces = async () =>
                Object.fromEntries(
                    (
                        (await dataSource.query(
                            `SELECT "id", "walletNonce" FROM "session"`,
                        )) as { id: string; walletNonce: string | null }[]
                    ).map((row) => [row.id, row.walletNonce]),
                );
            const queryRunner = dataSource.createQueryRunner();
            await migration.up(queryRunner);
            await migration.up(queryRunner);
            // Only ISO 18013-7 sessions without a wallet nonce get their ID.
            expect(await nonces()).toEqual({
                [iso]: iso,
                [isoWithNonce]: "random-nonce",
                [oid4vp]: null,
            });
            // The verifier session of an open step has the auth_session as ID.
            expect(
                await dataSource.query(
                    `SELECT "presentationSessionId" FROM "interactive_auth_session"`,
                ),
            ).toEqual([{ presentationSessionId: authSession }]);

            await migration.down(queryRunner);
            expect(await nonces()).toEqual({
                [iso]: null,
                [isoWithNonce]: "random-nonce",
                [oid4vp]: null,
            });
            expect(
                (
                    await queryRunner.getTable("interactive_auth_session")
                )?.findColumnByName("presentationSessionId"),
            ).toBeUndefined();
            await queryRunner.release();
        }

        describe("SQLite", () => {
            let dataSource: DataSource;
            let tmpDir: string;

            beforeAll(async () => {
                tmpDir = mkdtempSync(join(tmpdir(), "eudiplo-migration-test-"));
                dataSource = await sessionsBefore({
                    type: "better-sqlite3",
                    database: join(tmpDir, "test.db"),
                });
            }, 30_000);

            afterAll(async () => {
                await dataSource?.destroy();
                if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
            });

            test("backfills ISO 18013-7 nonces and step session IDs, is idempotent and reversible", async () => {
                await expectBackfilledAndReversible(dataSource);
            });
        });

        describeWithContainers("PostgreSQL", () => {
            let dataSource: DataSource;
            let postgresContainer: StartedPostgreSqlContainer;

            beforeAll(async () => {
                postgresContainer = await new PostgreSqlContainer(
                    "postgres:alpine",
                ).start();
                dataSource = await sessionsBefore({
                    type: "postgres",
                    url: postgresContainer.getConnectionUri(),
                });
            }, 60_000);

            afterAll(async () => {
                await dataSource?.destroy();
                await postgresContainer?.stop();
            });

            test("backfills ISO 18013-7 nonces and step session IDs, is idempotent and reversible", async () => {
                await expectBackfilledAndReversible(dataSource);
            });
        });
    });

    describe("AddFederationTrustAnchor1785500000000", () => {
        const migration = new AddFederationTrustAnchor1785500000000();
        const table = "federation_trust_anchor_entity";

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
                { FederationTrustAnchorEntity },
            ] = await Promise.all([
                import("../src/auth/tenant/entities/tenant.entity.js"),
                import("../src/auth/client/entities/client.entity.js"),
                import(
                    "../src/trust/federation-trust-anchor/entities/federation-trust-anchor.entity.js"
                ),
            ]);
            const dataSource = new DataSource({
                ...options,
                entities: [
                    TenantEntity,
                    ClientEntity,
                    FederationTrustAnchorEntity,
                ],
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

        const drift = async (dataSource: DataSource) =>
            (await dataSource.driver.createSchemaBuilder().log()).upQueries
                .map((query) => query.query)
                .sort();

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
            const insert = (tenantId: string, id: string) =>
                dataSource.query(
                    `INSERT INTO "${table}" ("id", "tenantId", "entityId", "jwks") VALUES ('${id}', '${tenantId}', 'https://ta.example', '{"keys":[]}')`,
                );
            await insert("t", "a");
            // An entity ID once per tenant; another tenant may register it.
            await expect(insert("t", "b")).rejects.toThrow();
            await insert("u", "a");
            // Deleting a tenant deletes its trust anchors.
            await dataSource.query(
                `DELETE FROM "tenant_entity" WHERE "id" = 'u'`,
            );
            await expect(
                dataSource.query(
                    `SELECT "tenantId", "id", "description" FROM "${table}"`,
                ),
            ).resolves.toEqual([{ tenantId: "t", id: "a", description: null }]);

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
            let postgresContainer: StartedPostgreSqlContainer;

            beforeAll(async () => {
                postgresContainer = await new PostgreSqlContainer(
                    "postgres:alpine",
                ).start();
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

    describe("AddLegalHold1787700000000", () => {
        const migration = new AddLegalHold1787700000000();
        const table = "legal_hold";

        /** Schema from the entities, then the new table dropped again. */
        async function schemaBefore(
            options:
                | { type: "better-sqlite3"; database: string }
                | { type: "postgres"; url: string },
        ): Promise<{
            dataSource: DataSource;
            driftAfterSynchronize: string[];
        }> {
            const [{ TenantEntity }, { ClientEntity }, { LegalHold }] =
                await Promise.all([
                    import("../src/auth/tenant/entities/tenant.entity.js"),
                    import("../src/auth/client/entities/client.entity.js"),
                    import("../src/session/entities/legal-hold.entity.js"),
                ]);
            const dataSource = new DataSource({
                ...options,
                entities: [TenantEntity, ClientEntity, LegalHold],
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

        const drift = async (dataSource: DataSource) =>
            (await dataSource.driver.createSchemaBuilder().log()).upQueries
                .map((query) => query.query)
                .sort();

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
            const insert = (tenantId: string, id: string) =>
                dataSource.query(
                    `INSERT INTO "${table}" ("id", "tenantId", "reference", "reason", "createdBy") VALUES ('${id}', '${tenantId}', 'case', 'reason', '{"type":"client"}')`,
                );
            await insert("t", "00000000-0000-4000-8000-000000000001");
            await insert("u", "00000000-0000-4000-8000-000000000002");
            // Deleting a tenant deletes its holds.
            await dataSource.query(
                `DELETE FROM "tenant_entity" WHERE "id" = 'u'`,
            );
            const rows: { tenantId: string; sessionId: string | null }[] =
                await dataSource.query(
                    `SELECT "tenantId", "sessionId" FROM "${table}"`,
                );
            expect(rows).toEqual([{ tenantId: "t", sessionId: null }]);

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
            let postgresContainer: StartedPostgreSqlContainer;

            beforeAll(async () => {
                postgresContainer = await new PostgreSqlContainer(
                    "postgres:alpine",
                ).start();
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
                    import("../src/auth/tenant/entities/tenant.entity.js"),
                    import("../src/auth/client/entities/client.entity.js"),
                    import(
                        "../src/platform/secrets/tenant-secrets/entities/tenant-secret.entity.js"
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
            let postgresContainer: StartedPostgreSqlContainer;

            beforeAll(async () => {
                postgresContainer = await new PostgreSqlContainer(
                    "postgres:alpine",
                ).start();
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
                    import("../src/auth/tenant/entities/tenant.entity.js"),
                    import("../src/auth/client/entities/client.entity.js"),
                    import(
                        "../src/platform/secrets/tenant-secrets/entities/tenant-secret.entity.js"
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
            let postgresContainer: StartedPostgreSqlContainer;

            beforeAll(async () => {
                postgresContainer = await new PostgreSqlContainer(
                    "postgres:alpine",
                ).start();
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
                import("../src/auth/tenant/entities/tenant.entity.js"),
                import("../src/auth/client/entities/client.entity.js"),
                import(
                    "../src/crypto/key/entities/tenant-kms-config.entity.js"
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
            let postgresContainer: StartedPostgreSqlContainer;

            beforeAll(async () => {
                postgresContainer = await new PostgreSqlContainer(
                    "postgres:alpine",
                ).start();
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

    describe("AddTrustListSequenceNumber1786100000000", () => {
        const migration = new AddTrustListSequenceNumber1786100000000();
        const table = "trust_list_sequence_number";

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
                { TrustListSequenceNumberEntity },
            ] = await Promise.all([
                import("../src/auth/tenant/entities/tenant.entity.js"),
                import("../src/auth/client/entities/client.entity.js"),
                import(
                    "../src/trust/entities/trust-list-sequence-number.entity.js"
                ),
            ]);
            const dataSource = new DataSource({
                ...options,
                entities: [
                    TenantEntity,
                    ClientEntity,
                    TrustListSequenceNumberEntity,
                ],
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

        const drift = async (dataSource: DataSource) =>
            (await dataSource.driver.createSchemaBuilder().log()).upQueries
                .map((query) => query.query)
                .sort();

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
            const insert = (tenantId: string, sequenceNumber: number) =>
                dataSource.query(
                    `INSERT INTO "${table}" ("tenantId", "url", "sequenceNumber") VALUES ('${tenantId}', 'https://trust.example/list', ${sequenceNumber})`,
                );
            // Numbers beyond 32 bits fit.
            await insert("t", 2 ** 40);
            // One number per tenant and URL; another tenant has its own.
            await expect(insert("t", 1)).rejects.toThrow();
            await insert("u", 1);
            // Deleting a tenant deletes its numbers.
            await dataSource.query(
                `DELETE FROM "tenant_entity" WHERE "id" = 'u'`,
            );
            const rows = await dataSource.query(
                `SELECT "tenantId", "sequenceNumber" FROM "${table}"`,
            );
            expect(
                rows.map(
                    (row: { tenantId: string; sequenceNumber: unknown }) => [
                        row.tenantId,
                        Number(row.sequenceNumber),
                    ],
                ),
            ).toEqual([["t", 2 ** 40]]);

            // The adapter on this database: only raises numbers, reads them
            // back as numbers, and forgets one tenant only.
            const [
                { TrustListSequenceNumberEntity },
                { TypeOrmAcceptedTrustListSequenceNumbers },
            ] = await Promise.all([
                import(
                    "../src/trust/entities/trust-list-sequence-number.entity.js"
                ),
                import(
                    "../src/trust/adapters/typeorm-accepted-trust-list-sequence-numbers.js"
                ),
            ]);
            await dataSource.query(
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('u', 'u')`,
            );
            const numbers = new TypeOrmAcceptedTrustListSequenceNumbers(
                dataSource.getRepository(TrustListSequenceNumberEntity),
            );
            const other = "https://trust.example/other";
            await numbers.record("u", other, 5);
            await numbers.record("u", other, 4);
            await Promise.all([
                numbers.record("u", other, 6),
                numbers.record("u", other, 7),
            ]);
            await expect(numbers.highest("u", other)).resolves.toBe(7);
            await expect(
                numbers.highest("t", "https://trust.example/list"),
            ).resolves.toBe(2 ** 40);
            await numbers.forgetTenant("u");
            await expect(numbers.highest("u", other)).resolves.toBeUndefined();
            await expect(
                numbers.highest("t", "https://trust.example/list"),
            ).resolves.toBe(2 ** 40);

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
            let postgresContainer: StartedPostgreSqlContainer;

            beforeAll(async () => {
                postgresContainer = await new PostgreSqlContainer(
                    "postgres:alpine",
                ).start();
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

    describe("AddOauthBindingsToSession1782000000000 and ChangeSessionOauthBindingsToTimestamp1784400000000", () => {
        describeWithContainers("PostgreSQL", () => {
            let dataSource: DataSource;
            let postgresContainer: StartedPostgreSqlContainer;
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
                    import("../src/session/entities/session.entity.js"),
                    import(
                        "../src/session/entities/session-log-entry.entity.js"
                    ),
                    import("../src/auth/tenant/entities/tenant.entity.js"),
                    import("../src/auth/client/entities/client.entity.js"),
                ]);
                postgresContainer = await new PostgreSqlContainer(
                    "postgres:alpine",
                ).start();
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
                    "../src/session/entities/session.entity.js"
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

    // The same contract runs on SQLite in the unit tests.
    describeWithContainers("Secret migrations on PostgreSQL", () => {
        let postgresContainer: StartedPostgreSqlContainer;

        beforeAll(async () => {
            postgresContainer = await new PostgreSqlContainer(
                "postgres:alpine",
            ).start();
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
    });
    describe("AddDefaultAccessKeyChainIdToTenant1785600000000 and MoveDefaultAccessKeyChainIntoDefaultKeyChains1785800000000", () => {
        const add = new AddDefaultAccessKeyChainIdToTenant1785600000000();
        const move =
            new MoveDefaultAccessKeyChainIntoDefaultKeyChains1785800000000();
        const table = "tenant_entity";
        const legacy = "defaultAccessKeyChainId";
        const map = "defaultKeyChains";

        /** Tenant schema from the entities, then both migrations undone. */
        async function tenantSchemaBefore(
            options:
                | { type: "better-sqlite3"; database: string }
                | { type: "postgres"; url: string },
        ): Promise<{
            dataSource: DataSource;
            driftAfterSynchronize: string[];
        }> {
            const [
                { Session },
                { SessionLogEntry },
                { TenantEntity },
                { ClientEntity },
            ] = await Promise.all([
                import("../src/session/entities/session.entity.js"),
                import("../src/session/entities/session-log-entry.entity.js"),
                import("../src/auth/tenant/entities/tenant.entity.js"),
                import("../src/auth/client/entities/client.entity.js"),
            ]);
            const dataSource = new DataSource({
                ...options,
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
            const driftAfterSynchronize = await drift(dataSource);

            const queryRunner = dataSource.createQueryRunner();
            await move.down(queryRunner);
            await add.down(queryRunner);
            await queryRunner.release();
            await dataSource.query(
                `INSERT INTO "${table}" ("id", "name") VALUES ('t', 't'), ('u', 'u')`,
            );
            return { dataSource, driftAfterSynchronize };
        }

        const drift = async (dataSource: DataSource) =>
            (await dataSource.driver.createSchemaBuilder().log()).upQueries
                .map((query) => query.query)
                .sort();

        const parse = (value: unknown) =>
            typeof value === "string" ? JSON.parse(value) : value;

        async function expectMovedAndReversible(
            dataSource: DataSource,
            driftAfterSynchronize: string[],
        ) {
            const queryRunner = dataSource.createQueryRunner();
            const column = async (name: string) =>
                (await queryRunner.getTable(table))?.findColumnByName(name);
            expect(await column(legacy)).toBeUndefined();
            expect(await column(map)).toBeUndefined();

            await add.up(queryRunner);
            await add.up(queryRunner);
            expect((await column(legacy))?.isNullable).toBe(true);
            await dataSource.query(
                `UPDATE "${table}" SET "${legacy}" = 'access-1' WHERE "id" = 't'`,
            );

            await move.up(queryRunner);
            await move.up(queryRunner);
            expect(await column(legacy)).toBeUndefined();
            expect((await column(map))?.isNullable).toBe(true);
            const rows: Array<{ id: string; map: unknown }> =
                await dataSource.query(
                    `SELECT "id", "${map}" AS "map" FROM "${table}" ORDER BY "id"`,
                );
            expect(rows.map((row) => [row.id, parse(row.map)])).toEqual([
                ["t", { access: "access-1" }],
                ["u", null],
            ]);
            // SQLite always rebuilds the table here; only the column order
            // differs, so the drift check is for PostgreSQL.
            if (dataSource.options.type === "postgres") {
                expect(await drift(dataSource)).toEqual(driftAfterSynchronize);
            }

            // A map without an access entry leaves the column empty.
            await dataSource.query(
                `UPDATE "${table}" SET "${map}" = '{}' WHERE "id" = 'u'`,
            );
            await move.down(queryRunner);
            await move.down(queryRunner);
            expect(await column(map)).toBeUndefined();
            await expect(
                dataSource.query(
                    `SELECT "${legacy}" AS "legacy" FROM "${table}" WHERE "id" = 'u'`,
                ),
            ).resolves.toEqual([{ legacy: null }]);
            await expect(
                dataSource.query(
                    `SELECT "${legacy}" AS "legacy" FROM "${table}" WHERE "id" = 't'`,
                ),
            ).resolves.toEqual([{ legacy: "access-1" }]);
            await add.down(queryRunner);
            expect(await column(legacy)).toBeUndefined();
            await queryRunner.release();
        }

        describe("SQLite", () => {
            let dataSource: DataSource;
            let driftAfterSynchronize: string[];
            let tmpDir: string;

            beforeAll(async () => {
                tmpDir = mkdtempSync(join(tmpdir(), "eudiplo-migration-test-"));
                ({ dataSource, driftAfterSynchronize } =
                    await tenantSchemaBefore({
                        type: "better-sqlite3",
                        database: join(tmpDir, "test.db"),
                    }));
            }, 30_000);

            afterAll(async () => {
                await dataSource?.destroy();
                if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
            });

            test("adds the column, moves its value into the map, is idempotent and reversible", async () => {
                await expectMovedAndReversible(
                    dataSource,
                    driftAfterSynchronize,
                );
            });
        });

        describeWithContainers("PostgreSQL", () => {
            let dataSource: DataSource;
            let driftAfterSynchronize: string[];
            let postgresContainer: StartedPostgreSqlContainer;

            beforeAll(async () => {
                postgresContainer = await new PostgreSqlContainer(
                    "postgres:alpine",
                ).start();
                ({ dataSource, driftAfterSynchronize } =
                    await tenantSchemaBefore({
                        type: "postgres",
                        url: postgresContainer.getConnectionUri(),
                    }));
            }, 60_000);

            afterAll(async () => {
                await dataSource?.destroy();
                await postgresContainer?.stop();
            });

            test("adds the column, moves its value into the map, is idempotent and reversible", async () => {
                await expectMovedAndReversible(
                    dataSource,
                    driftAfterSynchronize,
                );
            });
        });
    });
    describe("AllowDeferredTransactionWithoutHolderKey1786700000000", () => {
        const migration =
            new AllowDeferredTransactionWithoutHolderKey1786700000000();
        const BOUND = "00000000-0000-4000-8000-000000000001";
        const UNBOUND = "00000000-0000-4000-8000-000000000002";

        describeWithContainers("PostgreSQL", () => {
            let dataSource: DataSource;
            let driftAfterSynchronize: string[];
            let postgresContainer: StartedPostgreSqlContainer;
            const drift = async () =>
                (await dataSource.driver.createSchemaBuilder().log()).upQueries
                    .map((query) => query.query)
                    .sort();
            const holderCnf = async () =>
                (
                    await dataSource
                        .createQueryRunner()
                        .getTable("deferred_transaction_entity")
                )?.findColumnByName("holderCnf");
            const insert = (transactionId: string, cnf: string | null) =>
                dataSource.query(
                    `INSERT INTO "deferred_transaction_entity" ("transactionId", "tenantId", "sessionId", "credentialConfigurationId", "holderCnf", "status", "interval", "expiresAt") VALUES ($1, 't', '00000000-0000-4000-8000-000000000000', 'c', $2, 'pending', 5, now())`,
                    [transactionId, cnf],
                );

            beforeAll(async () => {
                const entities = await Promise.all([
                    import("../src/auth/tenant/entities/tenant.entity.js").then(
                        (m) => m.TenantEntity,
                    ),
                    import("../src/auth/client/entities/client.entity.js").then(
                        (m) => m.ClientEntity,
                    ),
                    import(
                        "../src/issuer/issuance/oid4vci/entities/deferred-transaction.entity.js"
                    ).then((m) => m.DeferredTransactionEntity),
                ]);
                postgresContainer = await new PostgreSqlContainer(
                    "postgres:alpine",
                ).start();
                dataSource = new DataSource({
                    type: "postgres",
                    url: postgresContainer.getConnectionUri(),
                    entities,
                    synchronize: true,
                    logging: false,
                });
                await dataSource.initialize();
                driftAfterSynchronize = await drift();
                await dataSource.query(
                    `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                );
                const queryRunner = dataSource.createQueryRunner();
                await migration.down(queryRunner);
                await queryRunner.release();
                await insert(BOUND, '{"kty":"EC"}');
            }, 60_000);

            afterAll(async () => {
                await dataSource?.destroy();
                await postgresContainer?.stop();
            });

            test("allows a null holder key idempotently, matching the entity, and is reversible", async () => {
                expect((await holderCnf())?.isNullable).toBe(false);
                const queryRunner = dataSource.createQueryRunner();

                await migration.up(queryRunner);
                await migration.up(queryRunner);

                expect(await drift()).toEqual(driftAfterSynchronize);
                await insert(UNBOUND, null);

                await migration.down(queryRunner);
                expect((await holderCnf())?.isNullable).toBe(false);
                expect(
                    await dataSource.query(
                        `SELECT "transactionId", "holderCnf" FROM "deferred_transaction_entity"`,
                    ),
                ).toEqual([{ transactionId: BOUND, holderCnf: { kty: "EC" } }]);
                await queryRunner.release();
            });
        });
    });
});

/**
 * Tests a migration that adds one nullable column to `session`: on SQLite and
 * PostgreSQL it keeps the rows, is idempotent and reversible.
 */
function describeNullableSessionColumn(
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
                import("../src/session/entities/session.entity.js"),
                import("../src/session/entities/session-log-entry.entity.js"),
                import("../src/auth/tenant/entities/tenant.entity.js"),
                import("../src/auth/client/entities/client.entity.js"),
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

function describeNullableColumn(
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
            let postgresContainer: StartedPostgreSqlContainer;

            beforeAll(async () => {
                postgresContainer = await new PostgreSqlContainer(
                    "postgres:alpine",
                ).start();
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
        describe("AddWalletUnitRevocation1786300000000", () => {
            const migration = new AddWalletUnitRevocation1786300000000();

            describeWithContainers("PostgreSQL", () => {
                let dataSource: DataSource;
                let driftAfterSynchronize: string[];
                let postgresContainer: StartedPostgreSqlContainer;
                const drift = async () =>
                    (
                        await dataSource.driver.createSchemaBuilder().log()
                    ).upQueries
                        .map((query) => query.query)
                        .sort();

                beforeAll(async () => {
                    const entities = await Promise.all([
                        import(
                            "../src/auth/tenant/entities/tenant.entity.js"
                        ).then((m) => m.TenantEntity),
                        import(
                            "../src/auth/client/entities/client.entity.js"
                        ).then((m) => m.ClientEntity),
                        import(
                            "../src/crypto/key/entities/key-chain.entity.js"
                        ).then((m) => m.KeyChainEntity),
                        import(
                            "../src/issuer/configuration/attribute-provider/entities/attribute-provider.entity.js"
                        ).then((m) => m.AttributeProviderEntity),
                        import(
                            "../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js"
                        ).then((m) => m.WebhookEndpointEntity),
                        import(
                            "../src/issuer/configuration/credentials/entities/credential.entity.js"
                        ).then((m) => m.CredentialConfig),
                        import(
                            "../src/issuer/issuance/oid4vci/entities/deferred-transaction.entity.js"
                        ).then((m) => m.DeferredTransactionEntity),
                        import(
                            "../src/issuer/status-list/entities/status-list.entity.js"
                        ).then((m) => m.StatusListEntity),
                        import(
                            "../src/issuer/status-list/entities/credential-wallet-unit.entity.js"
                        ).then((m) => m.CredentialWalletUnit),
                    ]);
                    postgresContainer = await new PostgreSqlContainer(
                        "postgres:alpine",
                    ).start();
                    dataSource = new DataSource({
                        type: "postgres",
                        url: postgresContainer.getConnectionUri(),
                        entities,
                        synchronize: true,
                        logging: false,
                    });
                    await dataSource.initialize();
                    driftAfterSynchronize = await drift();
                    const queryRunner = dataSource.createQueryRunner();
                    await migration.down(queryRunner);
                    await queryRunner.release();
                }, 60_000);

                afterAll(async () => {
                    await dataSource?.destroy();
                    await postgresContainer?.stop();
                });

                test("adds the columns and the table idempotently, matching the entities, and is reversible", async () => {
                    const queryRunner = dataSource.createQueryRunner();
                    expect(
                        await queryRunner.hasTable("credential_wallet_unit"),
                    ).toBe(false);

                    await migration.up(queryRunner);
                    await migration.up(queryRunner);
                    // The entity has the primary key column and the
                    // identifier list columns added later.
                    await new AddWalletInstanceRevocation1786800000000().up(
                        queryRunner,
                    );
                    await new FollowWalletUnitIdentifierLists1789000000000().up(
                        queryRunner,
                    );

                    expect(await drift()).toEqual(driftAfterSynchronize);

                    await migration.down(queryRunner);
                    expect(
                        await queryRunner.hasTable("credential_wallet_unit"),
                    ).toBe(false);
                    expect(
                        (
                            await queryRunner.getTable("credential_config")
                        )?.findColumnByName("revokeWithWalletUnit"),
                    ).toBeUndefined();
                    await queryRunner.release();
                });
            });
        });
        describe("AddWalletInstanceRevocation1786800000000", () => {
            const migration = new AddWalletInstanceRevocation1786800000000();

            describeWithContainers("PostgreSQL", () => {
                let dataSource: DataSource;
                let driftAfterSynchronize: string[];
                let postgresContainer: StartedPostgreSqlContainer;
                const drift = async () =>
                    (
                        await dataSource.driver.createSchemaBuilder().log()
                    ).upQueries
                        .map((query) => query.query)
                        .sort();

                beforeAll(async () => {
                    const entities = await Promise.all([
                        import(
                            "../src/auth/tenant/entities/tenant.entity.js"
                        ).then((m) => m.TenantEntity),
                        import(
                            "../src/auth/client/entities/client.entity.js"
                        ).then((m) => m.ClientEntity),
                        import(
                            "../src/crypto/key/entities/key-chain.entity.js"
                        ).then((m) => m.KeyChainEntity),
                        import(
                            "../src/issuer/status-list/entities/status-list.entity.js"
                        ).then((m) => m.StatusListEntity),
                        import(
                            "../src/issuer/status-list/entities/credential-wallet-unit.entity.js"
                        ).then((m) => m.CredentialWalletUnit),
                        import(
                            "../src/session/entities/session.entity.js"
                        ).then((m) => m.Session),
                    ]);
                    postgresContainer = await new PostgreSqlContainer(
                        "postgres:alpine",
                    ).start();
                    dataSource = new DataSource({
                        type: "postgres",
                        url: postgresContainer.getConnectionUri(),
                        entities,
                        synchronize: true,
                        logging: false,
                    });
                    await dataSource.initialize();
                    driftAfterSynchronize = await drift();
                    const queryRunner = dataSource.createQueryRunner();
                    await migration.down(queryRunner);
                    // A record written by 10.x, before the column existed.
                    await queryRunner.query(
                        `SET session_replication_role = replica`,
                    );
                    await queryRunner.query(
                        `INSERT INTO "credential_wallet_unit" ("tenantId", "statusListId", "index", "sessionId", "credentialConfigurationId", "walletUnitStatusUri", "walletUnitStatusIdx", "walletUnitCertificates") VALUES ('t', 'l', 4, 's', 'pid', 'https://wp.example/ka', 7, '["leaf"]')`,
                    );
                    await queryRunner.query(
                        `SET session_replication_role = DEFAULT`,
                    );
                    await queryRunner.release();
                }, 60_000);

                afterAll(async () => {
                    await dataSource?.destroy();
                    await postgresContainer?.stop();
                });

                test("adds attestationKind to the primary key and walletInstanceStatus idempotently, keeps records, matches the entities, and is reversible", async () => {
                    const queryRunner = dataSource.createQueryRunner();

                    await migration.up(queryRunner);
                    await migration.up(queryRunner);

                    expect(await drift()).toEqual(driftAfterSynchronize);
                    const table = await queryRunner.getTable(
                        "credential_wallet_unit",
                    );
                    expect(
                        table?.primaryColumns.map((column) => column.name),
                    ).toEqual(
                        expect.arrayContaining([
                            "tenantId",
                            "statusListId",
                            "index",
                            "attestationKind",
                        ]),
                    );
                    expect(
                        await queryRunner.query(
                            `SELECT "index", "attestationKind" FROM "credential_wallet_unit"`,
                        ),
                    ).toEqual([{ index: 4, attestationKind: "key" }]);

                    await migration.down(queryRunner);
                    expect(
                        (
                            await queryRunner.getTable("credential_wallet_unit")
                        )?.findColumnByName("attestationKind"),
                    ).toBeUndefined();
                    expect(
                        (
                            await queryRunner.getTable("session")
                        )?.findColumnByName("walletInstanceStatus"),
                    ).toBeUndefined();
                    await queryRunner.release();
                });
            });
        });
        describe("FollowWalletUnitIdentifierLists1789000000000", () => {
            const migration =
                new FollowWalletUnitIdentifierLists1789000000000();

            describeWithContainers("PostgreSQL", () => {
                let dataSource: DataSource;
                let driftAfterSynchronize: string[];
                let postgresContainer: StartedPostgreSqlContainer;
                const drift = async () =>
                    (
                        await dataSource.driver.createSchemaBuilder().log()
                    ).upQueries
                        .map((query) => query.query)
                        .sort();
                const column = async (name: string) =>
                    (
                        await dataSource
                            .createQueryRunner()
                            .getTable("credential_wallet_unit")
                    )?.findColumnByName(name);

                beforeAll(async () => {
                    const entities = await Promise.all([
                        import(
                            "../src/auth/tenant/entities/tenant.entity.js"
                        ).then((m) => m.TenantEntity),
                        import(
                            "../src/auth/client/entities/client.entity.js"
                        ).then((m) => m.ClientEntity),
                        import(
                            "../src/crypto/key/entities/key-chain.entity.js"
                        ).then((m) => m.KeyChainEntity),
                        import(
                            "../src/issuer/status-list/entities/status-list.entity.js"
                        ).then((m) => m.StatusListEntity),
                        import(
                            "../src/issuer/status-list/entities/credential-wallet-unit.entity.js"
                        ).then((m) => m.CredentialWalletUnit),
                    ]);
                    postgresContainer = await new PostgreSqlContainer(
                        "postgres:alpine",
                    ).start();
                    dataSource = new DataSource({
                        type: "postgres",
                        url: postgresContainer.getConnectionUri(),
                        entities,
                        synchronize: true,
                        logging: false,
                    });
                    await dataSource.initialize();
                    driftAfterSynchronize = await drift();
                    const queryRunner = dataSource.createQueryRunner();
                    await migration.down(queryRunner);
                    // A record written by 10.x, before the columns existed.
                    await queryRunner.query(
                        `SET session_replication_role = replica`,
                    );
                    await queryRunner.query(
                        `INSERT INTO "credential_wallet_unit" ("tenantId", "statusListId", "index", "attestationKind", "sessionId", "credentialConfigurationId", "walletUnitStatusUri", "walletUnitStatusIdx", "walletUnitCertificates") VALUES ('t', 'l', 4, 'key', 's', 'pid', 'https://wp.example/ka', 7, '["leaf"]')`,
                    );
                    await queryRunner.query(
                        `SET session_replication_role = DEFAULT`,
                    );
                    await queryRunner.release();
                }, 60_000);

                afterAll(async () => {
                    await dataSource?.destroy();
                    await postgresContainer?.stop();
                });

                test("makes the status list entry optional and adds the identifier list entry idempotently, keeps records, matches the entities, and is reversible", async () => {
                    const queryRunner = dataSource.createQueryRunner();
                    expect(
                        (await column("walletUnitStatusIdx"))?.isNullable,
                    ).toBe(false);

                    await migration.up(queryRunner);
                    await migration.up(queryRunner);

                    expect(await drift()).toEqual(driftAfterSynchronize);
                    for (const name of [
                        "walletUnitStatusUri",
                        "walletUnitStatusIdx",
                        "walletUnitIdentifierListUri",
                        "walletUnitIdentifierListId",
                    ]) {
                        expect((await column(name))?.isNullable).toBe(true);
                    }
                    // The status list columns keep their type and data.
                    expect((await column("walletUnitStatusIdx"))?.type).toBe(
                        "integer",
                    );
                    expect(
                        await queryRunner.query(
                            `SELECT "index", "walletUnitStatusUri", "walletUnitStatusIdx", "walletUnitIdentifierListUri" FROM "credential_wallet_unit"`,
                        ),
                    ).toEqual([
                        {
                            index: 4,
                            walletUnitStatusUri: "https://wp.example/ka",
                            walletUnitStatusIdx: 7,
                            walletUnitIdentifierListUri: null,
                        },
                    ]);

                    // A record that follows an identifier list only.
                    await queryRunner.query(
                        `SET session_replication_role = replica`,
                    );
                    await queryRunner.query(
                        `INSERT INTO "credential_wallet_unit" ("tenantId", "statusListId", "index", "attestationKind", "sessionId", "credentialConfigurationId", "walletUnitIdentifierListUri", "walletUnitIdentifierListId", "walletUnitCertificates") VALUES ('t', 'l', 5, 'key', 's', 'pid', 'https://wp.example/ids', 'AQI', '["leaf"]')`,
                    );
                    await queryRunner.query(
                        `SET session_replication_role = DEFAULT`,
                    );

                    await migration.down(queryRunner);
                    await migration.down(queryRunner);
                    expect(
                        (await column("walletUnitStatusUri"))?.isNullable,
                    ).toBe(false);
                    expect(
                        await column("walletUnitIdentifierListUri"),
                    ).toBeUndefined();
                    expect(
                        await queryRunner.query(
                            `SELECT "index" FROM "credential_wallet_unit"`,
                        ),
                    ).toEqual([{ index: 4 }]);
                    await queryRunner.release();
                });
            });
        });
        describe("AddOidcProvider1786400000000", () => {
            const migration = new AddOidcProvider1786400000000();

            describeWithContainers("PostgreSQL", () => {
                let dataSource: DataSource;
                let driftAfterSynchronize: string[];
                let postgresContainer: StartedPostgreSqlContainer;
                const drift = async () =>
                    (
                        await dataSource.driver.createSchemaBuilder().log()
                    ).upQueries
                        .map((query) => query.query)
                        .sort();

                beforeAll(async () => {
                    const entities = await Promise.all([
                        import(
                            "../src/auth/tenant/entities/tenant.entity.js"
                        ).then((m) => m.TenantEntity),
                        import(
                            "../src/auth/client/entities/client.entity.js"
                        ).then((m) => m.ClientEntity),
                        import(
                            "../src/verifier/oidc-provider/entities/oidc-client.entity.js"
                        ).then((m) => m.OidcClientEntity),
                        import(
                            "../src/verifier/oidc-provider/entities/oidc-sign-in.entity.js"
                        ).then((m) => m.OidcSignInEntity),
                    ]);
                    postgresContainer = await new PostgreSqlContainer(
                        "postgres:alpine",
                    ).start();
                    dataSource = new DataSource({
                        type: "postgres",
                        url: postgresContainer.getConnectionUri(),
                        entities,
                        synchronize: true,
                        logging: false,
                    });
                    await dataSource.initialize();
                    driftAfterSynchronize = await drift();
                    const queryRunner = dataSource.createQueryRunner();
                    await migration.down(queryRunner);
                    await queryRunner.release();
                }, 60_000);

                afterAll(async () => {
                    await dataSource?.destroy();
                    await postgresContainer?.stop();
                });

                test("creates both tables idempotently, matching the entities, and is reversible", async () => {
                    const queryRunner = dataSource.createQueryRunner();
                    expect(await queryRunner.hasTable("oidc_client")).toBe(
                        false,
                    );

                    await migration.up(queryRunner);
                    await migration.up(queryRunner);

                    expect(await drift()).toEqual(driftAfterSynchronize);

                    await migration.down(queryRunner);
                    expect(await queryRunner.hasTable("oidc_client")).toBe(
                        false,
                    );
                    expect(await queryRunner.hasTable("oidc_sign_in")).toBe(
                        false,
                    );
                    await queryRunner.release();
                });
            });
        });
    });
}
