import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { AddWalletAttestationStatusCheckMode1785000000000 } from "../../src/database/migrations/1785000000000-AddWalletAttestationStatusCheckMode.js";
import { BackfillIssuanceWalletNonce1785300000000 } from "../../src/database/migrations/1785300000000-BackfillIssuanceWalletNonce.js";
import { SeparatePresentationWalletReferences1785400000000 } from "../../src/database/migrations/1785400000000-SeparatePresentationWalletReferences.js";
import { DropIssuanceSigningKeyId1785900000000 } from "../../src/database/migrations/1785900000000-DropIssuanceSigningKeyId.js";
import { AddWalletUnitRevocation1786300000000 } from "../../src/database/migrations/1786300000000-AddWalletUnitRevocation.js";
import { AddOidcProvider1786400000000 } from "../../src/database/migrations/1786400000000-AddOidcProvider.js";
import { AllowDeferredTransactionWithoutHolderKey1786700000000 } from "../../src/database/migrations/1786700000000-AllowDeferredTransactionWithoutHolderKey.js";
import { AddWalletInstanceRevocation1786800000000 } from "../../src/database/migrations/1786800000000-AddWalletInstanceRevocation.js";
import { AddLegalHold1787700000000 } from "../../src/database/migrations/1787700000000-AddLegalHold.js";
import { FollowWalletUnitIdentifierLists1789000000000 } from "../../src/database/migrations/1789000000000-FollowWalletUnitIdentifierLists.js";
import { AddOidcSubjectKey1789300000000 } from "../../src/database/migrations/1789300000000-AddOidcSubjectKey.js";
import { AddOidcClientRequireSameDevice1789400000000 } from "../../src/database/migrations/1789400000000-AddOidcClientRequireSameDevice.js";
import { AddStatusListAllocationOrder1789500000000 } from "../../src/database/migrations/1789500000000-AddStatusListAllocationOrder.js";
import { CanonicalLegalHoldSessionIds1790410000000 } from "../../src/database/migrations/1790410000000-CanonicalLegalHoldSessionIds.js";
import { describeWithContainers } from "../container-runtime.js";
import {
    createPostgresDatabase,
    type PostgresDatabase,
    useSharedPostgres,
} from "./postgres.js";

// All PostgreSQL suites of this file share one container (./postgres.ts).
useSharedPostgres();

describe("Migration tests: issuance-and-presentation", () => {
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
            let postgresContainer: PostgresDatabase;

            beforeAll(async () => {
                postgresContainer = await createPostgresDatabase();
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
            let postgresContainer: PostgresDatabase;

            beforeAll(async () => {
                postgresContainer = await createPostgresDatabase();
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
                import("../../src/session/entities/session.entity.js"),
                import(
                    "../../src/session/entities/session-log-entry.entity.js"
                ),
                import("../../src/auth/tenant/entities/tenant.entity.js"),
                import("../../src/auth/client/entities/client.entity.js"),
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
            let postgresContainer: PostgresDatabase;

            beforeAll(async () => {
                postgresContainer = await createPostgresDatabase();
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
                import("../../src/session/entities/session.entity.js"),
                import(
                    "../../src/session/entities/session-log-entry.entity.js"
                ),
                import("../../src/auth/tenant/entities/tenant.entity.js"),
                import("../../src/auth/client/entities/client.entity.js"),
                import(
                    "../../src/issuer/issuance/oid4vci/entities/interactive-auth-session.entity.js"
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
            let postgresContainer: PostgresDatabase;

            beforeAll(async () => {
                postgresContainer = await createPostgresDatabase();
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
                    import("../../src/auth/tenant/entities/tenant.entity.js"),
                    import("../../src/auth/client/entities/client.entity.js"),
                    import("../../src/session/entities/legal-hold.entity.js"),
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

    describe("CanonicalLegalHoldSessionIds1790410000000", () => {
        const ID = "0f8b1c2e-5a6d-4e7f-8a9b-0c1d2e3f4a5b";
        /** Stored session IDs by the number of their hold. */
        const STORED = [
            ID,
            ID.toUpperCase(),
            `{${ID}}`,
            `{${ID.toUpperCase()}}`,
            ID.replaceAll("-", ""),
            ID.replaceAll("-", "").replace(/(.{4})(?=.)/g, "$1-"),
            // No UUID, which only a database edited by hand has: left alone.
            "no-uuid",
            null,
        ];

        /** Runs the migration twice; returns the stored IDs and its log. */
        async function migrated(
            options:
                | { type: "better-sqlite3"; database: string }
                | { type: "postgres"; url: string },
        ): Promise<{ stored: (string | null)[]; logged: string[] }> {
            const log = vi.spyOn(console, "log").mockImplementation(() => {});
            const dataSource = await new DataSource({
                ...options,
                logging: false,
            }).initialize();
            const queryRunner = dataSource.createQueryRunner();
            const migration = new CanonicalLegalHoldSessionIds1790410000000();
            try {
                // Nothing to correct before the table exists.
                await migration.up(queryRunner);
                await dataSource.query(
                    `CREATE TABLE "tenant_entity" ("id" varchar PRIMARY KEY)`,
                );
                await dataSource.query(
                    `INSERT INTO "tenant_entity" ("id") VALUES ('t')`,
                );
                await new AddLegalHold1787700000000().up(queryRunner);
                for (const [n, sessionId] of STORED.entries()) {
                    await dataSource.query(
                        `INSERT INTO "legal_hold" ("id", "tenantId", "sessionId", "reference", "reason", "createdBy") VALUES ('00000000-0000-4000-8000-00000000000${n}', 't', ${sessionId === null ? "NULL, 'CASE-{1}'" : `'${sessionId}', NULL`}, 'reason', '{"type":"client"}')`,
                    );
                }

                await migration.up(queryRunner);
                await migration.up(queryRunner);
                await migration.down();

                const rows: {
                    sessionId: string | null;
                    reference: string | null;
                }[] = await dataSource.query(
                    `SELECT "sessionId", "reference" FROM "legal_hold" ORDER BY "id"`,
                );
                expect(rows.at(-1)?.reference).toBe("CASE-{1}");
                return {
                    stored: rows.map((row) => row.sessionId),
                    logged: log.mock.calls
                        .map(([message]) => String(message))
                        .filter((message) => message.includes("legal hold")),
                };
            } finally {
                log.mockRestore();
                await queryRunner.release();
                await dataSource.destroy();
            }
        }

        test("SQLite: leaves every hold as it is", async () => {
            expect(
                await migrated({
                    type: "better-sqlite3",
                    database: ":memory:",
                }),
            ).toEqual({ stored: STORED, logged: [] });
        });

        describeWithContainers("PostgreSQL", () => {
            let database: PostgresDatabase;

            beforeAll(async () => {
                database = await createPostgresDatabase();
            }, 60_000);

            afterAll(async () => {
                await database?.stop();
            });

            test("gives stored session IDs the canonical spelling", async () => {
                expect(
                    await migrated({
                        type: "postgres",
                        url: database.getConnectionUri(),
                    }),
                ).toEqual({
                    stored: [ID, ID, ID, ID, ID, ID, "no-uuid", null],
                    // Once: the second run finds nothing to correct.
                    logged: [
                        expect.stringContaining(
                            "[Migration] Corrected the session ID of 5 legal hold(s)",
                        ),
                    ],
                });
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
            let postgresContainer: PostgresDatabase;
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
                    import(
                        "../../src/auth/tenant/entities/tenant.entity.js"
                    ).then((m) => m.TenantEntity),
                    import(
                        "../../src/auth/client/entities/client.entity.js"
                    ).then((m) => m.ClientEntity),
                    import(
                        "../../src/issuer/issuance/oid4vci/entities/deferred-transaction.entity.js"
                    ).then((m) => m.DeferredTransactionEntity),
                ]);
                postgresContainer = await createPostgresDatabase();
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

    describe("AddWalletUnitRevocation1786300000000", () => {
        const migration = new AddWalletUnitRevocation1786300000000();

        describeWithContainers("PostgreSQL", () => {
            let dataSource: DataSource;
            let driftAfterSynchronize: string[];
            let postgresContainer: PostgresDatabase;
            const drift = async () =>
                (await dataSource.driver.createSchemaBuilder().log()).upQueries
                    .map((query) => query.query)
                    .sort();

            beforeAll(async () => {
                const entities = await Promise.all([
                    import(
                        "../../src/auth/tenant/entities/tenant.entity.js"
                    ).then((m) => m.TenantEntity),
                    import(
                        "../../src/auth/client/entities/client.entity.js"
                    ).then((m) => m.ClientEntity),
                    import(
                        "../../src/crypto/key/entities/key-chain.entity.js"
                    ).then((m) => m.KeyChainEntity),
                    import(
                        "../../src/issuer/configuration/attribute-provider/entities/attribute-provider.entity.js"
                    ).then((m) => m.AttributeProviderEntity),
                    import(
                        "../../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js"
                    ).then((m) => m.WebhookEndpointEntity),
                    import(
                        "../../src/issuer/configuration/credentials/entities/credential.entity.js"
                    ).then((m) => m.CredentialConfig),
                    import(
                        "../../src/issuer/issuance/oid4vci/entities/deferred-transaction.entity.js"
                    ).then((m) => m.DeferredTransactionEntity),
                    import(
                        "../../src/issuer/status-list/entities/status-list.entity.js"
                    ).then((m) => m.StatusListEntity),
                    import(
                        "../../src/issuer/status-list/entities/credential-wallet-unit.entity.js"
                    ).then((m) => m.CredentialWalletUnit),
                ]);
                postgresContainer = await createPostgresDatabase();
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
            let postgresContainer: PostgresDatabase;
            const drift = async () =>
                (await dataSource.driver.createSchemaBuilder().log()).upQueries
                    .map((query) => query.query)
                    .sort();

            beforeAll(async () => {
                const entities = await Promise.all([
                    import(
                        "../../src/auth/tenant/entities/tenant.entity.js"
                    ).then((m) => m.TenantEntity),
                    import(
                        "../../src/auth/client/entities/client.entity.js"
                    ).then((m) => m.ClientEntity),
                    import(
                        "../../src/crypto/key/entities/key-chain.entity.js"
                    ).then((m) => m.KeyChainEntity),
                    import(
                        "../../src/issuer/status-list/entities/status-list.entity.js"
                    ).then((m) => m.StatusListEntity),
                    import(
                        "../../src/issuer/status-list/entities/credential-wallet-unit.entity.js"
                    ).then((m) => m.CredentialWalletUnit),
                    import("../../src/session/entities/session.entity.js").then(
                        (m) => m.Session,
                    ),
                ]);
                postgresContainer = await createPostgresDatabase();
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
                    (await queryRunner.getTable("session"))?.findColumnByName(
                        "walletInstanceStatus",
                    ),
                ).toBeUndefined();
                await queryRunner.release();
            });
        });
    });
    describe("FollowWalletUnitIdentifierLists1789000000000", () => {
        const migration = new FollowWalletUnitIdentifierLists1789000000000();

        describeWithContainers("PostgreSQL", () => {
            let dataSource: DataSource;
            let driftAfterSynchronize: string[];
            let postgresContainer: PostgresDatabase;
            const drift = async () =>
                (await dataSource.driver.createSchemaBuilder().log()).upQueries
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
                        "../../src/auth/tenant/entities/tenant.entity.js"
                    ).then((m) => m.TenantEntity),
                    import(
                        "../../src/auth/client/entities/client.entity.js"
                    ).then((m) => m.ClientEntity),
                    import(
                        "../../src/crypto/key/entities/key-chain.entity.js"
                    ).then((m) => m.KeyChainEntity),
                    import(
                        "../../src/issuer/status-list/entities/status-list.entity.js"
                    ).then((m) => m.StatusListEntity),
                    import(
                        "../../src/issuer/status-list/entities/credential-wallet-unit.entity.js"
                    ).then((m) => m.CredentialWalletUnit),
                ]);
                postgresContainer = await createPostgresDatabase();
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
                expect((await column("walletUnitStatusIdx"))?.isNullable).toBe(
                    false,
                );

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
                expect((await column("walletUnitStatusUri"))?.isNullable).toBe(
                    false,
                );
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
            let postgresContainer: PostgresDatabase;
            const drift = async () =>
                (await dataSource.driver.createSchemaBuilder().log()).upQueries
                    .map((query) => query.query)
                    .sort();

            beforeAll(async () => {
                const entities = await Promise.all([
                    import(
                        "../../src/auth/tenant/entities/tenant.entity.js"
                    ).then((m) => m.TenantEntity),
                    import(
                        "../../src/auth/client/entities/client.entity.js"
                    ).then((m) => m.ClientEntity),
                    import(
                        "../../src/verifier/oidc-provider/entities/oidc-client.entity.js"
                    ).then((m) => m.OidcClientEntity),
                    import(
                        "../../src/verifier/oidc-provider/entities/oidc-sign-in.entity.js"
                    ).then((m) => m.OidcSignInEntity),
                ]);
                postgresContainer = await createPostgresDatabase();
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
                expect(await queryRunner.hasTable("oidc_client")).toBe(false);

                await migration.up(queryRunner);
                await migration.up(queryRunner);
                // The subject key columns come with a later migration.
                await new AddOidcSubjectKey1789300000000().up(queryRunner);
                // The later column, so the tables match the entities again.
                const requireSameDevice =
                    new AddOidcClientRequireSameDevice1789400000000();
                await requireSameDevice.up(queryRunner);
                await requireSameDevice.up(queryRunner);

                expect(await drift()).toEqual(driftAfterSynchronize);

                await requireSameDevice.down(queryRunner);
                expect(
                    (
                        await queryRunner.getTable("oidc_client")
                    )?.findColumnByName("requireSameDevice"),
                ).toBeUndefined();
                await migration.down(queryRunner);
                expect(await queryRunner.hasTable("oidc_client")).toBe(false);
                expect(await queryRunner.hasTable("oidc_sign_in")).toBe(false);
                await queryRunner.release();
            });
        });
    });

    describe("AddStatusListAllocationOrder1789500000000", () => {
        const migration = new AddStatusListAllocationOrder1789500000000();

        describeWithContainers("PostgreSQL", () => {
            let dataSource: DataSource;
            let driftAfterSynchronize: string[];
            let postgresContainer: PostgresDatabase;
            const drift = async () =>
                (await dataSource.driver.createSchemaBuilder().log()).upQueries
                    .map((query) => query.query)
                    .sort();
            const stored = async () =>
                dataSource.query(
                    `SELECT "id", "stack", "allocationOrder", "freeCount" FROM "status_list_entity" ORDER BY "id"`,
                );

            beforeAll(async () => {
                const entities = await Promise.all([
                    import(
                        "../../src/auth/tenant/entities/tenant.entity.js"
                    ).then((m) => m.TenantEntity),
                    import(
                        "../../src/auth/client/entities/client.entity.js"
                    ).then((m) => m.ClientEntity),
                    import(
                        "../../src/issuer/status-list/entities/status-list.entity.js"
                    ).then((m) => m.StatusListEntity),
                ]);
                postgresContainer = await createPostgresDatabase();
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
                // The schema of the release before: no count, and `stack`
                // holds exactly the free indexes.
                await queryRunner.dropColumns("status_list_entity", [
                    "freeCount",
                    "allocationOrder",
                ]);
                await queryRunner.query(
                    `INSERT INTO "tenant_entity" ("id", "name", "status") VALUES ('t', 'T', 'active')`,
                );
                for (const [id, stack] of [
                    ["full", "[4,1,3]"],
                    ["used-up", "[]"],
                ]) {
                    await queryRunner.query(
                        `INSERT INTO "status_list_entity" ("id", "tenantId", "elements", "stack", "bits", "version") VALUES ($1, 't', '[0,0,0,0,0]', $2, 1, 1)`,
                        [id, stack],
                    );
                }
                await queryRunner.release();
            }, 60_000);

            afterAll(async () => {
                if (dataSource?.isInitialized) await dataSource.destroy();
                await postgresContainer?.stop();
            });

            test("moves and counts the free indexes, matches the entity and is idempotent", async () => {
                const queryRunner = dataSource.createQueryRunner();

                await migration.up(queryRunner);
                await migration.up(queryRunner);

                expect(await drift()).toEqual(driftAfterSynchronize);
                expect(await stored()).toEqual([
                    {
                        id: "full",
                        stack: [],
                        allocationOrder: [4, 1, 3],
                        freeCount: 3,
                    },
                    {
                        id: "used-up",
                        stack: [],
                        allocationOrder: [],
                        freeCount: 0,
                    },
                ]);
                await queryRunner.release();
            });

            test("reverting puts only the free indexes back", async () => {
                const queryRunner = dataSource.createQueryRunner();
                // This release handed out index 3: the count went down, the
                // stored order stayed.
                await queryRunner.query(
                    `UPDATE "status_list_entity" SET "freeCount" = 2 WHERE "id" = 'full'`,
                );

                await migration.down(queryRunner);
                await migration.down(queryRunner);

                const table = await queryRunner.getTable("status_list_entity");
                expect(table?.findColumnByName("freeCount")).toBeUndefined();
                expect(
                    table?.findColumnByName("allocationOrder"),
                ).toBeUndefined();
                expect(
                    await dataSource.query(
                        `SELECT "id", "stack" FROM "status_list_entity" ORDER BY "id"`,
                    ),
                ).toEqual([
                    { id: "full", stack: [4, 1] },
                    { id: "used-up", stack: [] },
                ]);
                await queryRunner.release();
            });
        });
    });
});
