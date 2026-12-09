import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { AddRelyingPartyContactToRegistrarConfig1785200000000 } from "../../src/database/migrations/1785200000000-AddRelyingPartyContactToRegistrarConfig.js";
import { AddFederationTrustAnchor1785500000000 } from "../../src/database/migrations/1785500000000-AddFederationTrustAnchor.js";
import { AddTrustListSequenceNumber1786100000000 } from "../../src/database/migrations/1786100000000-AddTrustListSequenceNumber.js";
import { NormalizeTrustListEntityInfo1786200000000 } from "../../src/database/migrations/1786200000000-NormalizeTrustListEntityInfo.js";
import { RemoveSandboxRegistrar1786500000000 } from "../../src/database/migrations/1786500000000-RemoveSandboxRegistrar.js";
import { AddTrustListProfile1787250000000 } from "../../src/database/migrations/1787250000000-AddTrustListProfile.js";
import { describeWithContainers } from "../container-runtime.js";
import {
    createPostgresDatabase,
    type PostgresDatabase,
    useSharedPostgres,
} from "./postgres.js";

// All PostgreSQL suites of this file share one container (./postgres.ts).
useSharedPostgres();

describe("Migration tests: trust-and-registrar", () => {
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
            let postgresContainer: PostgresDatabase;

            beforeAll(async () => {
                postgresContainer = await createPostgresDatabase();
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
            let postgresContainer: PostgresDatabase;

            beforeAll(async () => {
                postgresContainer = await createPostgresDatabase();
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
                "../../src/auth/tenant/entities/tenant.entity.js"
            );
            const { ClientEntity } = await import(
                "../../src/auth/client/entities/client.entity.js"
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
                import("../../src/session/entities/session.entity.js"),
                import(
                    "../../src/session/entities/session-log-entry.entity.js"
                ),
                import("../../src/auth/tenant/entities/tenant.entity.js"),
                import("../../src/auth/client/entities/client.entity.js"),
                import(
                    "../../src/issuer/configuration/issuance/entities/issuance-config.entity.js"
                ),
                import(
                    "../../src/verifier/presentations/entities/presentation-config.entity.js"
                ),
                import(
                    "../../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js"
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

            test("keeps valid generated certificates as JWTs, drops the caches and the registrar table, is idempotent and reversible", async () => {
                await expectMigratedAndReversible(
                    dataSource,
                    driftAfterSynchronize,
                );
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
                import("../../src/auth/tenant/entities/tenant.entity.js"),
                import("../../src/auth/client/entities/client.entity.js"),
                import(
                    "../../src/trust/federation-trust-anchor/entities/federation-trust-anchor.entity.js"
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
                import("../../src/auth/tenant/entities/tenant.entity.js"),
                import("../../src/auth/client/entities/client.entity.js"),
                import(
                    "../../src/trust/entities/trust-list-sequence-number.entity.js"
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
                    "../../src/trust/entities/trust-list-sequence-number.entity.js"
                ),
                import(
                    "../../src/trust/adapters/typeorm-accepted-trust-list-sequence-numbers.js"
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
});
