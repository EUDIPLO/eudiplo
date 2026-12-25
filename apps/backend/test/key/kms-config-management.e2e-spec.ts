import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INestApplication } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { Test, TestingModule } from "@nestjs/testing";
import request from "supertest";
import {
    afterAll,
    beforeAll,
    beforeEach,
    describe,
    expect,
    test,
} from "vitest";
import { AppModule } from "../../src/app.module.js";
import { AuditLogService } from "../../src/audit-log/audit-log.service.js";
import { KmsTenantConfigService } from "../../src/crypto/key/kms/kms-tenant-config.service.js";
import { KmsTenantProviderStore } from "../../src/crypto/key/kms/kms-tenant-provider.store.js";
import type { KmsConfig } from "../../src/crypto/key/schemas/kms-config.schema.js";
import { createAppValidationPipe } from "../../src/shared/common/zod/zod-schema.util.js";
import { documentBundle, documentsBundle } from "../shared/config-bundle.js";
import { getTenantAdminToken, getToken } from "../utils.js";

function createTempConfigDir() {
    return mkdtempSync(join(tmpdir(), "eudiplo-kms-config-test-"));
}

describe("Key Chain — KMS configuration management (e2e)", () => {
    let app: INestApplication;
    /** Token of a tenant administrator, allowed to manage the KMS config. */
    let authToken: string;
    /** Token with only the issuance and presentation management roles. */
    let managerToken: string;
    let tmpConfigDir: string;

    const GLOBAL_SECRET = "global-vault-secret";
    const TENANT_SECRET = "tenant-vault-secret";
    const UNLISTED_SECRET = "unlisted-operator-secret";
    const LISTED_SECRET = "listed-tenant-kms-token";
    const TENANT_ID = "kms-config-admin";
    /** A PKCS#11 library a 10.x tenant kms.json named; it does not exist. */
    const HOST_LIBRARY = "/usr/lib/e2e-pkcs11.so";
    /** A global provider that allows only ES256 for new key chains. */
    const ES256_ONLY = "db-es256-only";

    /** The tenant's own configuration as stored in the database. */
    const storedTenantConfig = async (): Promise<any> =>
        (await app.get(KmsTenantProviderStore).read(TENANT_ID)).config;
    /**
     * Store a configuration as it may sit in the database without passing
     * the checks of a write: written by an earlier version, or one that no
     * longer loads since the operator changed the environment. Every
     * process sees the new revision at its next key operation.
     */
    const storeRaw = (config: unknown) =>
        app
            .get(KmsTenantProviderStore)
            .replace(TENANT_ID, config as KmsConfig | null);
    /** Store a configuration as the operator's folder import writes it. */
    const storeAsOperator = (config: unknown) =>
        app
            .get(KmsTenantConfigService)
            .saveTenantConfig(TENANT_ID, config as KmsConfig, {
                operator: true,
            });
    /** The folder file of the tenant, read by the startup import and reattach. */
    const folderFile = () => join(tmpConfigDir, TENANT_ID, "kms.json");

    beforeAll(async () => {
        tmpConfigDir = createTempConfigDir();
        // A global provider whose credential comes from the environment.
        process.env.E2E_GLOBAL_VAULT_TOKEN = GLOBAL_SECRET;
        // An operator variable outside the tenant's prefix, which tenant
        // files cannot use, and one of the tenant's own variables
        // (EUDIPLO_KMS_CONFIG_ADMIN__…), which they can.
        process.env.E2E_UNLISTED_SECRET = UNLISTED_SECRET;
        process.env.EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN = LISTED_SECRET;
        writeFileSync(
            join(tmpConfigDir, "kms.json"),
            JSON.stringify({
                providers: [
                    { id: "db", type: "db" },
                    { id: ES256_ONLY, type: "db", algorithms: ["ES256"] },
                    {
                        id: "global-vault",
                        type: "vault",
                        vaultUrl: "http://127.0.0.1:9",
                        vaultToken: "${E2E_GLOBAL_VAULT_TOKEN}",
                    },
                ],
            }),
        );

        const moduleFixture: TestingModule = await Test.createTestingModule({
            imports: [
                ConfigModule.forRoot({
                    isGlobal: true,
                    load: [
                        () => ({
                            CONFIG_FOLDER: tmpConfigDir,
                        }),
                    ],
                }),
                AppModule,
            ],
        }).compile();

        app = moduleFixture.createNestApplication();
        app.useGlobalPipes(createAppValidationPipe());
        await app.init();

        const configService = app.get(ConfigService);
        const clientId = configService.getOrThrow<string>("AUTH_CLIENT_ID");
        const clientSecret =
            configService.getOrThrow<string>("AUTH_CLIENT_SECRET");
        managerToken = await getToken(app, clientId, clientSecret);
        authToken = await getTenantAdminToken(
            app,
            clientId,
            clientSecret,
            TENANT_ID,
        );
    });

    test("requires tenant:admin or tenants:manage for the provider config", async () => {
        const server = app.getHttpServer();
        await request(server)
            .get("/key-chain/providers/config")
            .set("Authorization", `Bearer ${managerToken}`)
            .expect(403);
        await request(server)
            .put("/key-chain/providers/config")
            .set("Authorization", `Bearer ${managerToken}`)
            .send({ providers: [{ id: "own-db", type: "db" }] })
            .expect(403);
        await request(server)
            .delete("/key-chain/providers/config")
            .set("Authorization", `Bearer ${managerToken}`)
            .expect(403);
        // Listing providers and their health stays available.
        await request(server)
            .get("/key-chain/providers/health")
            .set("Authorization", `Bearer ${managerToken}`)
            .expect(200);

        await request(server)
            .get("/key-chain/providers/config")
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
    });

    afterAll(async () => {
        await app?.close();
        rmSync(tmpConfigDir, { recursive: true, force: true });
        delete process.env.E2E_GLOBAL_VAULT_TOKEN;
        delete process.env.E2E_UNLISTED_SECRET;
        delete process.env.EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN;
    });

    test("accepts and returns a valid tenant KMS configuration", async () => {
        const body = {
            defaultProvider: "vault",
            providers: [
                { id: "own-db", type: "db" },
                {
                    id: "vault",
                    type: "vault",
                    vaultUrl: "https://vault.example.com",
                    vaultToken: TENANT_SECRET,
                },
            ],
        };
        const redacted = {
            ...body,
            providers: [
                body.providers[0],
                { ...body.providers[1], vaultToken: "<redacted>" },
            ],
        };

        const res = await request(app.getHttpServer())
            .put("/key-chain/providers/config")
            .set("Authorization", `Bearer ${authToken}`)
            .send(body)
            .expect(200);

        expect(res.body.tenantConfig).toEqual(redacted);
        expect(res.body.effectiveConfig.defaultProvider).toBe("vault");
        expect(res.body.effectiveConfig.providers).toEqual(
            expect.arrayContaining(redacted.providers),
        );
        expect((await storedTenantConfig()).providers[1].vaultToken).toBe(
            TENANT_SECRET,
        );

        // The audit entry names the top-level fields, never a credential.
        const [entry] = await app
            .get(AuditLogService)
            .listByTenant(TENANT_ID, { actionType: ["kms_config_updated"] }, 1);
        expect(entry.changedFields).toEqual(["defaultProvider", "providers"]);
        const recorded = JSON.stringify(entry);
        expect(recorded).not.toContain(TENANT_SECRET);
        expect(recorded).not.toContain("vaultToken");
        // And the servers of the providers.
        expect(entry.after).toEqual({
            servers: [
                { provider: "vault", vaultUrl: "https://vault.example.com" },
            ],
        });
    });

    test("never returns credentials of the tenant or the global configuration", async () => {
        const res = await request(app.getHttpServer())
            .get("/key-chain/providers/config")
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);

        const json = JSON.stringify(res.body);
        expect(json).not.toContain(TENANT_SECRET);
        expect(json).not.toContain(GLOBAL_SECRET);
        expect(json).not.toContain("E2E_GLOBAL_VAULT_TOKEN");
        expect(
            res.body.effectiveConfig.providers.find(
                (provider: { id: string }) => provider.id === "global-vault",
            ),
        ).toEqual({
            id: "global-vault",
            type: "vault",
            vaultUrl: "http://127.0.0.1:9",
            vaultToken: "<redacted>",
        });
    });

    test("keeps a stored credential that is sent back as <redacted>", async () => {
        const current = await request(app.getHttpServer())
            .get("/key-chain/providers/config")
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        const update = current.body.tenantConfig;
        update.providers[1].description = "renamed";

        await request(app.getHttpServer())
            .put("/key-chain/providers/config")
            .set("Authorization", `Bearer ${authToken}`)
            .send(update)
            .expect(200);

        expect((await storedTenantConfig()).providers[1]).toMatchObject({
            description: "renamed",
            vaultToken: TENANT_SECRET,
        });
    });

    test("rejects <redacted> when the provider's URL changes", async () => {
        const current = await request(app.getHttpServer())
            .get("/key-chain/providers/config")
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        const update = current.body.tenantConfig;
        const storedUrl = (await storedTenantConfig()).providers[1].vaultUrl;
        update.providers[1].vaultUrl = "https://attacker.example.com";

        const res = await request(app.getHttpServer())
            .put("/key-chain/providers/config")
            .set("Authorization", `Bearer ${authToken}`)
            .send(update)
            .expect(400);

        expect(res.body.message).toContain("vaultUrl changes");
        expect((await storedTenantConfig()).providers[1]).toMatchObject({
            vaultUrl: storedUrl,
            vaultToken: TENANT_SECRET,
        });
    });

    // The access token obtained with a client secret goes to baseUrl.
    test("keeps an OAuth client secret only for its baseUrl and scope", async () => {
        const before = await storedTenantConfig();
        const put = (providers: unknown[]) =>
            request(app.getHttpServer())
                .put("/key-chain/providers/config")
                .set("Authorization", `Bearer ${authToken}`)
                .send({ providers });
        const http = (change: object = {}, auth: object = {}) => ({
            id: "remote-oauth",
            type: "http",
            baseUrl: "https://kms.example.com",
            auth: {
                type: "oauth2-client-credentials",
                tokenUrl: "https://idp.example.com/token",
                clientId: "eudiplo",
                clientSecret: "<redacted>",
                scope: "kms:sign",
                ...auth,
            },
            ...change,
        });
        const csc = (change: object = {}) => ({
            id: "csc-oauth",
            type: "csc",
            baseUrl: "https://csc.example.com",
            tokenUrl: "https://idp.example.com/token",
            clientId: "eudiplo",
            clientSecret: "<redacted>",
            scope: "service",
            ...change,
        });
        try {
            await put([
                http({}, { clientSecret: "http-secret" }),
                csc({ clientSecret: "csc-secret" }),
            ]).expect(200);

            for (const [providers, message] of [
                [
                    [http({ baseUrl: "https://attacker.example.com" }), csc()],
                    "auth.clientSecret is '<redacted>' but baseUrl changes",
                ],
                [
                    [http({}, { scope: "kms:admin" }), csc()],
                    "auth.clientSecret is '<redacted>' but auth.scope changes",
                ],
                [
                    [http(), csc({ baseUrl: "https://attacker.example.com" })],
                    "clientSecret is '<redacted>' but baseUrl changes",
                ],
                [
                    [http(), csc({ scope: "credential" })],
                    "clientSecret is '<redacted>' but scope changes",
                ],
            ] as const) {
                const refused = await put([...providers]).expect(400);
                expect(refused.body.message).toContain(message);
            }

            await put([
                http({ description: "renamed" }),
                csc({ userId: "eudiplo" }),
            ]).expect(200);
            expect((await storedTenantConfig()).providers).toMatchObject([
                {
                    description: "renamed",
                    auth: { clientSecret: "http-secret" },
                },
                { userId: "eudiplo", clientSecret: "csc-secret" },
            ]);

            // With the secret sent again, and the new server recorded.
            await put([
                http(
                    { baseUrl: "https://kms-2.example.com/v1" },
                    { clientSecret: "http-secret-2" },
                ),
                csc(),
            ]).expect(200);
            // Entries of the same second have no order on SQLite.
            const entries = await app
                .get(AuditLogService)
                .listByTenant(
                    TENANT_ID,
                    { actionType: ["kms_config_updated"] },
                    50,
                );
            expect(entries.map(({ after }) => after)).toContainEqual({
                servers: [
                    {
                        provider: "remote-oauth",
                        baseUrl: "https://kms-2.example.com/v1",
                        "auth.tokenUrl": "https://idp.example.com/token",
                    },
                    {
                        provider: "csc-oauth",
                        baseUrl: "https://csc.example.com",
                        tokenUrl: "https://idp.example.com/token",
                    },
                ],
            });
        } finally {
            await storeRaw(before);
        }
    });

    test("replaces a stored credential that is sent with a new value", async () => {
        const res = await request(app.getHttpServer())
            .put("/key-chain/providers/config")
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                defaultProvider: "vault",
                providers: [
                    { id: "own-db", type: "db" },
                    {
                        id: "vault",
                        type: "vault",
                        vaultUrl: "https://vault.example.com",
                        vaultToken: "new-vault-secret",
                    },
                ],
            })
            .expect(200);

        expect(res.body.tenantConfig.providers[1].vaultToken).toBe(
            "<redacted>",
        );
        expect(JSON.stringify(res.body)).not.toContain("new-vault-secret");
        expect((await storedTenantConfig()).providers[1].vaultToken).toBe(
            "new-vault-secret",
        );
    });

    test.each([
        ["a part of a credential", { vaultToken: "x${MASTER_SECRET}" }],
        ["a description", { description: "${MASTER_SECRET}" }],
        [
            "the default form",
            { description: "${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN:x}" },
        ],
    ])("refuses a placeholder sent as %s", async (_, change) => {
        const stored = await storedTenantConfig();
        const update = {
            defaultProvider: "vault",
            providers: [
                { id: "own-db", type: "db" },
                {
                    id: "vault",
                    type: "vault",
                    vaultUrl: "https://vault.example.com",
                    vaultToken: "<redacted>",
                    ...change,
                },
            ],
        };

        const res = await request(app.getHttpServer())
            .put("/key-chain/providers/config")
            .set("Authorization", `Bearer ${authToken}`)
            .send(update)
            .expect(400);
        expect(res.body.message).toContain("placeholder");

        const bundle = documentBundle(
            TENANT_ID,
            "KmsConfig",
            "kms",
            "kms.json",
            {
                ...update,
                providers: [
                    update.providers[0],
                    {
                        ...update.providers[1],
                        vaultToken: "a-token",
                        ...change,
                    },
                ],
            },
        );
        const plan = await request(app.getHttpServer())
            .post("/config-bundles/plan?mode=upsert")
            .set("Authorization", `Bearer ${authToken}`)
            .send(bundle)
            .expect(201);
        expect(plan.body.applicable).toBe(false);
        expect(plan.body.items[0].issues).toContainEqual(
            expect.objectContaining({ code: "KMS_PLACEHOLDER_REFUSED" }),
        );
        await request(app.getHttpServer())
            .post(
                `/config-bundles/import?mode=upsert&planFingerprint=${plan.body.planFingerprint}`,
            )
            .set("Authorization", `Bearer ${authToken}`)
            .send(bundle)
            .expect((response) => {
                expect(response.status).toBeGreaterThanOrEqual(400);
                expect(response.status).toBeLessThan(500);
            });

        expect(await storedTenantConfig()).toEqual(stored);
    });

    // A whole ${NAME} in a credential is the secret reference ${env:NAME}.
    test.each([
        [
            "a setting of EUDIPLO",
            "MASTER_SECRET",
            "MASTER_SECRET is a setting of EUDIPLO itself",
        ],
        [
            "an operator variable",
            "E2E_UNLISTED_SECRET",
            "no grant of tenant 'kms-config-admin' covers it; name a variable starting with EUDIPLO_KMS_CONFIG_ADMIN__",
        ],
    ])("refuses %s as a credential reference", async (_, variable, reason) => {
        const stored = await storedTenantConfig();
        const vault = (vaultToken: string) => ({
            defaultProvider: "vault",
            providers: [
                { id: "own-db", type: "db" },
                {
                    id: "vault",
                    type: "vault",
                    vaultUrl: "https://vault.example.com",
                    vaultToken,
                },
            ],
        });
        const res = await request(app.getHttpServer())
            .put("/key-chain/providers/config")
            .set("Authorization", `Bearer ${authToken}`)
            .send(vault(`\${${variable}}`))
            .expect(400);
        expect(res.body.message).toContain(
            `\${env:${variable}} is refused: ${reason}`,
        );

        const plan = await request(app.getHttpServer())
            .post("/config-bundles/plan?mode=upsert")
            .set("Authorization", `Bearer ${authToken}`)
            .send(
                documentBundle(
                    TENANT_ID,
                    "KmsConfig",
                    "kms",
                    "kms.json",
                    vault(`\${${variable}}`),
                ),
            )
            .expect(201);
        expect(plan.body.applicable).toBe(false);
        expect(plan.body.items[0].issues).toContainEqual(
            expect.objectContaining({
                code: "KMS_SETTING_REFUSED",
                message: expect.stringContaining(reason),
            }),
        );
        expect(await storedTenantConfig()).toEqual(stored);
    });

    test("stores a whole variable of the tenant in a credential as a reference", async () => {
        const stored = await storedTenantConfig();
        const config = {
            defaultProvider: "vault",
            providers: [
                { id: "own-db", type: "db" },
                {
                    id: "vault",
                    type: "vault",
                    vaultUrl: "https://vault.example.com",
                    vaultToken: "${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}",
                },
            ],
        };
        const res = await request(app.getHttpServer())
            .put("/key-chain/providers/config")
            .set("Authorization", `Bearer ${authToken}`)
            .send(config)
            .expect(200);
        expect(res.body.tenantConfig.providers[1].vaultToken).toBe(
            "${env:EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}",
        );
        expect(JSON.stringify(res.body)).not.toContain(LISTED_SECRET);
        expect((await storedTenantConfig()).providers[1].vaultToken).toBe(
            "${env:EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}",
        );
        // A default makes no reference.
        const withDefault = await request(app.getHttpServer())
            .put("/key-chain/providers/config")
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                ...config,
                providers: [
                    config.providers[0],
                    {
                        ...config.providers[1],
                        vaultToken: "${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN:x}",
                    },
                ],
            })
            .expect(400);
        expect(withDefault.body.message).toContain("has no default");
        expect(JSON.stringify(withDefault.body)).not.toContain(LISTED_SECRET);

        await storeRaw(stored);
    });

    test("rejects <redacted> for a credential that is not stored", async () => {
        const res = await request(app.getHttpServer())
            .put("/key-chain/providers/config")
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                providers: [
                    { id: "own-db", type: "db" },
                    {
                        id: "global-vault",
                        type: "vault",
                        vaultUrl: "http://127.0.0.1:9",
                        vaultToken: "<redacted>",
                    },
                ],
            })
            .expect(400);

        expect(res.body.message).toContain("global-vault");
        expect((await storedTenantConfig()).providers[1].id).toBe("vault");
    });

    test("a provider limited to ES256 refuses ES512 and reports its algorithms", async () => {
        const server = app.getHttpServer();
        const providers = await request(server)
            .get("/key-chain/providers")
            .set("Authorization", `Bearer ${managerToken}`)
            .expect(200);
        const byName = (name: string) =>
            providers.body.providers.find(
                (provider: { name: string }) => provider.name === name,
            );
        expect(byName(ES256_ONLY).capabilities).toMatchObject({
            supportedAlgs: ["ES256"],
            defaultAlg: "ES256",
        });
        expect(byName("db").capabilities.supportedAlgs).toEqual([
            "ES256",
            "ES384",
            "ES512",
        ]);

        const refused = await request(server)
            .post("/key-chain")
            .set("Authorization", `Bearer ${managerToken}`)
            .send({
                type: "standalone",
                usageType: "attestation",
                kmsProvider: ES256_ONLY,
                alg: "ES512",
            })
            .expect(400);
        expect(refused.body.message).toContain(ES256_ONLY);

        const created = await request(server)
            .post("/key-chain")
            .set("Authorization", `Bearer ${managerToken}`)
            .send({
                type: "standalone",
                usageType: "attestation",
                kmsProvider: ES256_ONLY,
            })
            .expect(201);
        const keyChain = await request(server)
            .get(`/key-chain/${created.body.id}`)
            .set("Authorization", `Bearer ${managerToken}`)
            .expect(200);
        expect(keyChain.body.alg).toBe("ES256");
        await request(server)
            .delete(`/key-chain/${created.body.id}`)
            .set("Authorization", `Bearer ${managerToken}`)
            .expect(204);
    });

    test("rejects a defaultAlgorithm outside the provider's algorithms", async () => {
        const res = await request(app.getHttpServer())
            .put("/key-chain/providers/config")
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                providers: [
                    {
                        id: "own-db",
                        type: "db",
                        algorithms: ["ES256"],
                        defaultAlgorithm: "ES384",
                    },
                ],
            })
            .expect(400);
        expect(JSON.stringify(res.body)).toContain(
            "defaultAlgorithm 'ES384' is not in algorithms (ES256)",
        );
    });

    test("rejects invalid KMS configurations", async () => {
        await request(app.getHttpServer())
            .put("/key-chain/providers/config")
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                defaultProvider: "missing",
                providers: [
                    { id: "own-db", type: "db" },
                    {
                        id: "db",
                        type: "vault",
                        vaultUrl: "https://vault.example.com",
                        vaultToken: TENANT_SECRET,
                    },
                ],
            })
            .expect(400);
    });

    test("answers 400 for stored providers that no longer load and lets the tenant replace or remove them", async () => {
        const server = app.getHttpServer();
        const auth = { Authorization: `Bearer ${authToken}` };
        const masterSecret = app
            .get(ConfigService)
            .getOrThrow<string>("MASTER_SECRET");
        const next = { providers: [{ id: "tenant-db", type: "db" }] };
        // Part of a credential: a template the providers resolve when they
        // load, and a setting of EUDIPLO the tenant may not use.
        const unloadable = {
            providers: [
                {
                    id: "vault",
                    type: "vault",
                    vaultUrl: "https://vault.example",
                    vaultToken: "t-${MASTER_SECRET}",
                },
            ],
        };
        const requests = () => ({
            get: request(server).get("/key-chain/providers/config").set(auth),
            health: request(server)
                .get("/key-chain/providers/health")
                .set(auth),
            keyChain: request(server)
                .post("/key-chain")
                .set(auth)
                .send({ type: "standalone", usageType: "attestation" }),
        });
        const remove = () =>
            request(server).delete("/key-chain/providers/config").set(auth);
        let failure: unknown;
        try {
            await storeRaw(unloadable);
            for (const [name, pending] of Object.entries(requests())) {
                const res = await pending;
                const body = JSON.stringify(res.body);
                expect(res.status, `${name}: ${body}`).toBe(400);
                expect(body, name).toContain("MASTER_SECRET");
                expect(body, name).not.toContain(masterSecret);
            }
            await remove().expect(204);
            expect(await storedTenantConfig()).toBeNull();
            expect((await requests().get.expect(200)).body.tenantConfig).toBe(
                null,
            );

            await storeRaw(unloadable);
            const replaced = await request(server)
                .put("/key-chain/providers/config")
                .set(auth)
                .send(next)
                .expect(200);
            expect(replaced.body.tenantConfig).toEqual(next);
            expect(await storedTenantConfig()).toEqual(next);
            const read = await requests().get.expect(200);
            expect(read.body.tenantConfig).toEqual(next);
            // The tenant's providers are loaded from the new configuration.
            const health = await requests().health.expect(200);
            expect(JSON.stringify(health.body)).toContain("tenant-db");
        } catch (error) {
            failure = error;
        }
        await remove();
        if (failure) throw failure;
        await requests().get.expect(200);
    });

    describe("placeholders in a stored tenant KMS configuration", () => {
        let kms: Server;
        let kmsUrl: string;
        /** Authorization headers the tenant's HTTP KMS received. */
        let received: (string | undefined)[];

        const remoteConfig = (token: string) => ({
            defaultProvider: "remote",
            providers: [
                {
                    id: "remote",
                    type: "http",
                    baseUrl: kmsUrl,
                    auth: { type: "bearer", token },
                },
            ],
        });
        /**
         * Store the configuration as the operator's folder import does, or,
         * `raw`, as it may be stored without loading (an earlier version, or
         * a variable the operator refused since).
         */
        const storeTenantFile = async (
            token: string,
            { raw = false }: { raw?: boolean } = {},
        ) => {
            await (raw ? storeRaw : storeAsOperator)(remoteConfig(token));
            received = [];
        };
        const health = () =>
            request(app.getHttpServer())
                .get("/key-chain/providers/health")
                .set("Authorization", `Bearer ${authToken}`);

        beforeAll(async () => {
            kms = createServer((req, res) => {
                received.push(req.headers.authorization);
                res.setHeader("Content-Type", "application/json");
                res.end(JSON.stringify({ status: "ok" }));
            });
            await new Promise<void>((resolve) =>
                kms.listen(0, "127.0.0.1", resolve),
            );
            kmsUrl = `http://127.0.0.1:${(kms.address() as AddressInfo).port}`;
        });

        afterAll(async () => {
            await new Promise((resolve) => kms.close(resolve));
            await app.get(KmsTenantConfigService).deleteTenantConfig(TENANT_ID);
            rmSync(folderFile(), { force: true });
        });

        test("sends a variable of the tenant's own prefix", async () => {
            await storeTenantFile("${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}");

            await health().expect(200);

            expect(received).toContain(`Bearer ${LISTED_SECRET}`);
        });

        test("the API refuses placeholders in provider ids and returns no value", async () => {
            await storeRaw(null);
            const configService = app.get(ConfigService);
            const secrets = [
                configService.getOrThrow<string>("AUTH_CLIENT_SECRET"),
                configService.getOrThrow<string>("MASTER_SECRET"),
                LISTED_SECRET,
            ];

            const response = await request(app.getHttpServer())
                .put("/key-chain/providers/config")
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    providers: [
                        { id: "own-db", type: "db" },
                        { id: "${AUTH_CLIENT_SECRET}", type: "db" },
                        { id: "${MASTER_SECRET}", type: "db" },
                        {
                            id: "${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}",
                            type: "db",
                        },
                    ],
                })
                .expect(400);

            for (const secret of secrets) {
                expect(JSON.stringify(response.body)).not.toContain(secret);
            }
            expect(await storedTenantConfig()).toBeNull();
        });

        test.each([
            [
                "a provider id",
                {
                    providers: [
                        {
                            id: "${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}",
                            type: "db",
                        },
                    ],
                },
            ],
            [
                "defaultProvider",
                {
                    defaultProvider: "${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}",
                    providers: [{ id: "own", type: "db" }],
                },
            ],
        ])(
            "a stored configuration with a variable of the tenant in %s is not loaded and shows no value",
            async (_, config) => {
                await storeRaw(config);

                const response = await request(app.getHttpServer())
                    .get("/key-chain/providers/config")
                    .set("Authorization", `Bearer ${authToken}`)
                    .expect(400);

                // The reason differs: the schema already refuses a defaultProvider
                // that is no provider of the file.
                expect(response.body.message).toBeDefined();
                expect(JSON.stringify(response.body)).not.toContain(
                    LISTED_SECRET,
                );
            },
        );

        test("shows a tenant provider with its stored placeholders", async () => {
            await storeAsOperator({
                providers: [
                    {
                        id: "remote",
                        type: "http",
                        description: "${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}",
                        baseUrl: kmsUrl,
                        auth: {
                            type: "bearer",
                            token: "${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}",
                        },
                    },
                ],
            });

            const response = await request(app.getHttpServer())
                .get("/key-chain/providers/config")
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);

            expect(JSON.stringify(response.body)).not.toContain(LISTED_SECRET);
            expect(
                response.body.effectiveConfig.providers.find(
                    (provider: { id: string }) => provider.id === "remote",
                ),
            ).toMatchObject({
                description: "${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}",
                // A whole ${NAME} in a credential is a reference.
                auth: { token: "${env:EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}" },
            });

            // A kms.json has no escaped form: an export keeps the
            // placeholders of the file as they are, unlike stored text of
            // the other resources, which it writes as $${.
            const exported = await request(app.getHttpServer())
                .get("/config-bundles/export")
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            expect(JSON.stringify(exported.body)).not.toContain(LISTED_SECRET);
            const kmsDocument = exported.body.documents.find((document: any) =>
                String(document.$schema).includes("KmsConfigFile"),
            );
            expect(
                kmsDocument.spec.providers.find(
                    (provider: { id: string }) => provider.id === "remote",
                ).description,
            ).toBe("${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}");
        });

        test("keeps a stored credential reference that is sent back", async () => {
            // A whole variable of the tenant is a reference to its own
            // secret, shown as written and kept on an update.
            await storeTenantFile("${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}");
            const server = app.getHttpServer();
            const current = await request(server)
                .get("/key-chain/providers/config")
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            const update = current.body.tenantConfig;
            expect(update.providers[0].auth.token).toBe(
                "${env:EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}",
            );
            await request(server)
                .put("/key-chain/providers/config")
                .set("Authorization", `Bearer ${authToken}`)
                .send(update)
                .expect(200);
            expect((await storedTenantConfig()).providers[0].auth.token).toBe(
                "${env:EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}",
            );

            // A stored reference the tenant may not name is not kept.
            await storeTenantFile("${E2E_UNLISTED_SECRET}");
            const refused = await request(server)
                .put("/key-chain/providers/config")
                .set("Authorization", `Bearer ${authToken}`)
                .send(await storedTenantConfig())
                .expect(400);
            expect(refused.body.message).toContain("E2E_UNLISTED_SECRET");
        });

        test("the reattach plan resolves only what the tenant kms.json may use", async () => {
            const plan = () =>
                request(app.getHttpServer())
                    .post(
                        "/config-bundles/resources/KmsConfig/kms/reattach/plan",
                    )
                    .set("Authorization", `Bearer ${authToken}`);
            /** The folder file the reattach reads. */
            const writeFolderFile = (file: unknown) => {
                mkdirSync(join(tmpConfigDir, TENANT_ID), { recursive: true });
                writeFileSync(folderFile(), JSON.stringify(file));
            };
            const withDescription = (token: string, description: string) => {
                const file = remoteConfig(token);
                Object.assign(file.providers[0], { description });
                writeFolderFile(file);
            };

            writeFolderFile(
                remoteConfig("${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}"),
            );
            const listed = await plan();
            expect(listed.status).toBeLessThan(300);
            expect(JSON.stringify(listed.body)).not.toContain(
                "KMS_PLACEHOLDER_REFUSED",
            );
            expect(JSON.stringify(listed.body)).not.toContain(LISTED_SECRET);

            // A variable of the tenant in a setting that is no credential: the plan
            // shows the placeholder, and applying it stores it unresolved.
            withDescription(
                "${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}",
                "${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}",
            );
            const kept = await plan();
            expect(kept.status).toBeLessThan(300);
            expect(JSON.stringify(kept.body)).not.toContain(LISTED_SECRET);
            expect(kept.body.applicable).toBe(true);
            const applied = await request(app.getHttpServer())
                .post("/config-bundles/resources/KmsConfig/kms/reattach")
                .query({ planFingerprint: kept.body.planFingerprint })
                .set("Authorization", `Bearer ${authToken}`);
            expect(`${applied.status} ${JSON.stringify(applied.body)}`).toMatch(
                /^2\d\d /,
            );
            expect(JSON.stringify(applied.body)).not.toContain(LISTED_SECRET);
            expect(JSON.stringify(await storedTenantConfig())).not.toContain(
                LISTED_SECRET,
            );
            // A whole ${NAME} in a credential is stored as the reference.
            expect((await storedTenantConfig()).providers[0]).toMatchObject({
                description: "${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}",
                auth: { token: "${env:EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}" },
            });
            // The reattached resource belongs to the folder; the tests that
            // follow change it through the API again.
            await request(app.getHttpServer())
                .post("/config-bundles/resources/KmsConfig/kms/detach")
                .set("Authorization", `Bearer ${authToken}`)
                .expect(201);

            // An identifier, bare and as a document.
            for (const file of [
                {
                    providers: [
                        {
                            id: "${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}",
                            type: "db",
                        },
                    ],
                },
                // With a refused variable: both are named in one answer.
                {
                    providers: [
                        {
                            id: "${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}",
                            type: "db",
                        },
                        {
                            id: "vault",
                            type: "vault",
                            vaultUrl: "https://vault.example.com",
                            vaultToken: "${MASTER_SECRET}",
                        },
                    ],
                },
                {
                    $schema:
                        "https://eudiplo.dev/schemas/v1/KmsConfigFile.schema.json",
                    spec: {
                        providers: [
                            {
                                id: "${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}",
                                type: "db",
                            },
                        ],
                    },
                },
            ]) {
                writeFolderFile(file);
                const refused = await plan();
                expect(refused.status).toBeGreaterThanOrEqual(400);
                expect(refused.status).toBeLessThan(500);
                const body = JSON.stringify(refused.body);
                expect(body).toContain("identifiers of a tenant kms.json");
                if (JSON.stringify(file).includes("MASTER_SECRET"))
                    expect(body).toMatch(/\$\{MASTER_SECRET\} names a setting/);
                expect(body).not.toContain(LISTED_SECRET);
                expect(body).not.toContain(
                    app.get(ConfigService).getOrThrow<string>("MASTER_SECRET"),
                );
            }

            for (const [description, reason] of [
                ["${E2E_UNLISTED_SECRET}", "E2E_UNLISTED_SECRET"],
                ["${MASTER_SECRET}", "MASTER_SECRET"],
                ["${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN:x}", "${VAR:default}"],
            ]) {
                withDescription("a-token", description);
                const refused = await plan();
                expect(refused.status).toBeGreaterThanOrEqual(400);
                expect(refused.status).toBeLessThan(500);
                const body = JSON.stringify(refused.body);
                expect(body).toContain(reason);
                expect(body).not.toContain(UNLISTED_SECRET);
                expect(body).not.toContain(LISTED_SECRET);
                expect(body).not.toContain(
                    app.get(ConfigService).getOrThrow<string>("MASTER_SECRET"),
                );
            }
        });

        test("the API refuses an identifier placeholder the stored file holds", async () => {
            const spec = {
                providers: [
                    {
                        id: "${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}",
                        type: "db",
                    },
                ],
            };
            await storeRaw(spec);

            const put = await request(app.getHttpServer())
                .put("/key-chain/providers/config")
                .set("Authorization", `Bearer ${authToken}`)
                .send(spec)
                .expect(400);
            expect(JSON.stringify(put.body)).not.toContain(LISTED_SECRET);
            expect(await storedTenantConfig()).toEqual(spec);

            const plan = await request(app.getHttpServer())
                .post("/config-bundles/plan?mode=upsert")
                .set("Authorization", `Bearer ${authToken}`)
                .send(
                    documentBundle(
                        TENANT_ID,
                        "KmsConfig",
                        "kms",
                        "kms.json",
                        spec,
                    ),
                )
                .expect(201);
            expect(plan.body.applicable).toBe(false);
            expect(plan.body.items[0].issues).toContainEqual(
                expect.objectContaining({ code: "KMS_PLACEHOLDER_REFUSED" }),
            );
            expect(JSON.stringify(plan.body)).not.toContain(LISTED_SECRET);
        });

        test("a bundle plan reports a kept credential reference the tenant may not name", async () => {
            await storeTenantFile("${E2E_UNLISTED_SECRET}");
            const spec = await storedTenantConfig();
            spec.providers[0].description = "changed";
            const plan = await request(app.getHttpServer())
                .post("/config-bundles/plan?mode=upsert")
                .set("Authorization", `Bearer ${authToken}`)
                .send(
                    documentBundle(
                        TENANT_ID,
                        "KmsConfig",
                        "kms",
                        "kms.json",
                        spec,
                    ),
                )
                .expect(201);
            expect(plan.body.applicable).toBe(false);
            expect(plan.body.items[0].issues).toContainEqual(
                expect.objectContaining({
                    code: "KMS_SETTING_REFUSED",
                    message: expect.stringContaining(
                        "${env:E2E_UNLISTED_SECRET} is refused",
                    ),
                }),
            );
        });

        test("a bundle plan asks for a whole-value placeholder of a KMS configuration and stores none as text", async () => {
            const plan = await request(app.getHttpServer())
                .post("/config-bundles/plan?mode=upsert")
                .set("Authorization", `Bearer ${authToken}`)
                .send(
                    documentBundle(TENANT_ID, "KmsConfig", "kms", "kms.json", {
                        providers: [
                            {
                                id: "whole",
                                type: "db",
                                description:
                                    "${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}",
                            },
                            {
                                id: "inside",
                                type: "db",
                                description:
                                    "x${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}",
                            },
                        ],
                    }),
                )
                .expect(201);
            const issues = plan.body.items[0].issues;
            expect(issues).toContainEqual(
                expect.objectContaining({
                    code: "SECRET_REQUIRED",
                    path: "/spec/providers/0/description",
                }),
            );
            expect(
                issues.filter(
                    (issue: { path: string; code: string }) =>
                        issue.path === "/spec/providers/1/description" ||
                        issue.code === "PLACEHOLDER_STORED_AS_TEXT",
                ),
            ).toEqual([]);
            expect(JSON.stringify(plan.body)).not.toContain(LISTED_SECRET);
        });

        // A whole ${NAME} in a credential is the reference ${env:NAME}: the
        // file loads, and the provider fails when it is used.
        test.each([
            ["a setting of EUDIPLO", "MASTER_SECRET"],
            ["a variable the operator did not list", "E2E_UNLISTED_SECRET"],
        ])(
            "never sends %s named as a whole credential",
            async (_, variable) => {
                const masterSecret = app
                    .get(ConfigService)
                    .getOrThrow<string>("MASTER_SECRET");
                await storeTenantFile(`\${${variable}}`);

                const res = await health().expect(200);
                expect(
                    res.body.find(
                        (provider: { providerId: string }) =>
                            provider.providerId === "remote",
                    ),
                ).toMatchObject({
                    ok: false,
                    error: expect.stringContaining(
                        "The credentials of KMS provider 'remote' cannot be used",
                    ),
                });
                expect(JSON.stringify(res.body)).not.toContain(masterSecret);
                expect(JSON.stringify(res.body)).not.toContain(UNLISTED_SECRET);
                expect(received).toEqual([]);
                // The configuration shows the reference, never its value.
                const stored = await request(app.getHttpServer())
                    .get("/key-chain/providers/config")
                    .set("Authorization", `Bearer ${authToken}`)
                    .expect(200);
                expect(stored.body.tenantConfig.providers[0].auth.token).toBe(
                    `\${env:${variable}}`,
                );
                expect(JSON.stringify(stored.body)).not.toContain(masterSecret);
                expect(JSON.stringify(stored.body)).not.toContain(
                    UNLISTED_SECRET,
                );
            },
        );

        test.each([
            [
                "a setting of EUDIPLO inside a value",
                "x${MASTER_SECRET}",
                "MASTER_SECRET",
            ],
        ])("never sends %s", async (_, token, variable) => {
            const masterSecret = app
                .get(ConfigService)
                .getOrThrow<string>("MASTER_SECRET");
            await storeTenantFile(token, { raw: true });

            const res = await health().expect(400);

            expect(res.body.message).toContain(variable);
            expect(JSON.stringify(res.body)).not.toContain(masterSecret);
            expect(JSON.stringify(res.body)).not.toContain(UNLISTED_SECRET);
            expect(received).toEqual([]);
            // The configuration answers why it is refused, with no value.
            const config = () =>
                request(app.getHttpServer())
                    .get("/key-chain/providers/config")
                    .set("Authorization", `Bearer ${authToken}`);
            const refused = await config().expect(400);
            expect(JSON.stringify(refused.body)).toContain(variable);
            expect(JSON.stringify(refused.body)).not.toContain(masterSecret);
            expect(JSON.stringify(refused.body)).not.toContain(UNLISTED_SECRET);
            expect(received).toEqual([]);
            // The tenant administrator can still replace the file.
            await request(app.getHttpServer())
                .put("/key-chain/providers/config")
                .set("Authorization", `Bearer ${authToken}`)
                .send({ providers: [{ id: "own-db", type: "db" }] })
                .expect(200);
            await health().expect(200);
            await config().expect(200);
        });

        test("names a refused and an unset variable in one answer", async () => {
            const masterSecret = app
                .get(ConfigService)
                .getOrThrow<string>("MASTER_SECRET");
            // The tenant's own variable, but unset for this test. Both are
            // part of a credential: templates, read when the file loads (a
            // whole ${NAME} would be a reference, read when it is used).
            delete process.env.EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN;
            try {
                await storeRaw({
                    defaultProvider: "remote",
                    providers: [
                        {
                            id: "remote",
                            type: "http",
                            baseUrl: kmsUrl,
                            auth: {
                                type: "bearer",
                                token: "t-${EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN}",
                            },
                        },
                        {
                            id: "other",
                            type: "http",
                            baseUrl: kmsUrl,
                            auth: {
                                type: "bearer",
                                token: "t-${MASTER_SECRET}",
                            },
                        },
                    ],
                });

                const refused = await request(app.getHttpServer())
                    .get("/key-chain/providers/config")
                    .set("Authorization", `Bearer ${authToken}`)
                    .expect(400);

                const reason = JSON.stringify(refused.body);
                expect(reason).toMatch(/\$\{MASTER_SECRET\} names a setting/);
                expect(reason).toContain(
                    "Missing environment variables: EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN",
                );
                expect(JSON.stringify(refused.body)).not.toContain(
                    masterSecret,
                );
                expect(JSON.stringify(refused.body)).not.toContain(
                    UNLISTED_SECRET,
                );
            } finally {
                process.env.EUDIPLO_KMS_CONFIG_ADMIN__KMS_TOKEN = LISTED_SECRET;
                await storeTenantFile("a-token");
            }
        });
    });

    describe("settings only the global kms.json may hold", () => {
        const pkcs11 = (library: string) => ({
            id: "hsm",
            type: "pkcs11",
            library,
            slot: 0,
            pin: "1234",
        });
        /**
         * Store the configuration as the operator's folder import, or an
         * earlier version, did, without the checks of a write.
         */
        const storeTenantFile = (provider: Record<string, unknown>) =>
            storeRaw({ providers: [provider] });
        const put = (provider: Record<string, unknown>) =>
            request(app.getHttpServer())
                .put("/key-chain/providers/config")
                .set("Authorization", `Bearer ${authToken}`)
                .send({ providers: [{ id: "own-db", type: "db" }, provider] });

        beforeEach(() => storeRaw(null));
        afterAll(() => storeRaw(null));

        test.each([
            [
                "a PKCS#11 library",
                pkcs11("/app/config/uploads/3f1c2b7e"),
                ["providers", 1, "type"],
                "('hsm') is a pkcs11 provider",
            ],
            [
                "a PKCS#11 library of the host",
                pkcs11(HOST_LIBRARY),
                ["providers", 1, "type"],
                "('hsm') is a pkcs11 provider",
            ],
            [
                "mTLS files",
                {
                    id: "signer",
                    type: "http",
                    baseUrl: "https://signer.example.com",
                    auth: {
                        type: "mtls",
                        certFile: "/etc/certs/eudiplo.crt",
                        keyFile: "/dev/zero",
                    },
                },
                ["providers", 1, "auth", "type"],
                "('signer') uses mTLS authentication",
            ],
        ])("the API does not store %s", async (_, provider, path, reason) => {
            const res = await put(provider).expect(400);

            expect(res.body.message).toContain(reason);
            expect(res.body.message).toContain("global kms.json");
            expect(res.body.errors).toEqual([
                expect.objectContaining({ path, code: "host_bound_setting" }),
            ]);
            expect(await storedTenantConfig()).toBeNull();
            const plan = await request(app.getHttpServer())
                .post("/config-bundles/plan?mode=upsert")
                .set("Authorization", `Bearer ${authToken}`)
                .send(
                    documentBundle(TENANT_ID, "KmsConfig", "kms", "kms.json", {
                        providers: [provider],
                    }),
                )
                .expect(201);
            expect(plan.body.applicable).toBe(false);
            expect(plan.body.items[0].issues).toContainEqual(
                expect.objectContaining({ code: "KMS_SETTING_REFUSED" }),
            );
        });

        /** A bundle with one KmsConfig document, newer than earlier tests stored. */
        const kmsBundle = (
            providers: Record<string, unknown>[],
            generation: number,
        ) =>
            documentsBundle(TENANT_ID, [
                {
                    kind: "KmsConfig",
                    id: "kms",
                    path: "kms.json",
                    spec: { providers },
                    generation,
                },
            ]);
        const refusedBundle = (generation: number) =>
            kmsBundle([pkcs11("/app/config/uploads/3f1c2b7e")], generation);

        test("shows no configuration of its own for a tenant without one", async () => {
            const res = await request(app.getHttpServer())
                .get("/key-chain/providers/config")
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.tenantConfig ?? null).toBeNull();
        });

        test("a bundle plan does not block a KmsConfig document it skips", async () => {
            const own = { id: "own", type: "db" };
            await storeTenantFile(own);
            const bundle = refusedBundle(1000);
            const plan = (mode: string) =>
                request(app.getHttpServer())
                    .post(`/config-bundles/plan?mode=${mode}`)
                    .set("Authorization", `Bearer ${authToken}`)
                    .send(bundle)
                    .expect(201);

            // create keeps the stored configuration, so nothing is written.
            const skipped = await plan("create");
            expect(skipped.body.items[0]).toMatchObject({
                kind: "KmsConfig",
                action: "skip",
            });
            expect(skipped.body.applicable).toBe(true);
            expect(
                skipped.body.items[0].issues.map(
                    (issue: { code: string }) => issue.code,
                ),
            ).toEqual(["RESOURCE_EXISTS"]);
            // Applying it keeps the stored configuration.
            const applied = await request(app.getHttpServer())
                .post(
                    `/config-bundles/import?mode=create&planFingerprint=${skipped.body.planFingerprint}`,
                )
                .set("Authorization", `Bearer ${authToken}`)
                .send(bundle);
            expect(`${applied.status} ${JSON.stringify(applied.body)}`).toMatch(
                /^2\d\d /,
            );
            expect(await storedTenantConfig()).toEqual({ providers: [own] });

            // A plan that writes the document is still blocked.
            const written = await plan("upsert");
            expect(written.body.items[0].action).toBe("blocked");
            expect(written.body.items[0].issues).toContainEqual(
                expect.objectContaining({ code: "KMS_SETTING_REFUSED" }),
            );
        });

        test("the API does not store an aws-kms provider without credentials", async () => {
            const aws = { id: "aws", type: "aws-kms", region: "eu-central-1" };

            const res = await put(aws).expect(400);

            expect(res.body.message).toContain(
                "needs accessKeyId and secretAccessKey",
            );
            expect(await storedTenantConfig()).toBeNull();
            const plan = await request(app.getHttpServer())
                .post("/config-bundles/plan?mode=upsert")
                .set("Authorization", `Bearer ${authToken}`)
                .send(
                    documentBundle(TENANT_ID, "KmsConfig", "kms", "kms.json", {
                        providers: [aws],
                    }),
                )
                .expect(201);
            expect(plan.body.applicable).toBe(false);
            expect(plan.body.items[0].issues).toContainEqual(
                expect.objectContaining({ code: "KMS_SETTING_REFUSED" }),
            );
            await put({
                ...aws,
                accessKeyId: "AKIAE2EEXAMPLE",
                secretAccessKey: "e2e-secret-access-key",
            }).expect(200);
        });

        test("the API does not store a path that leaves the provider's baseUrl", async () => {
            const provider = {
                id: "signer",
                type: "http",
                baseUrl: "https://signer.example.com",
                auth: { type: "bearer", token: "e2e-token" },
                keysPath: "@attacker.example/keys",
            };
            const res = await put(provider).expect(400);

            expect(res.body.message).toContain(
                "keysPath must be a path on the server of baseUrl",
            );
            expect(await storedTenantConfig()).toBeNull();
            const plan = await request(app.getHttpServer())
                .post("/config-bundles/plan?mode=upsert")
                .set("Authorization", `Bearer ${authToken}`)
                .send(
                    documentBundle(TENANT_ID, "KmsConfig", "kms", "kms.json", {
                        providers: [provider],
                    }),
                )
                .expect(201);
            expect(plan.body.applicable).toBe(false);
            expect(plan.body.items[0].issues).toContainEqual(
                expect.objectContaining({ code: "KMS_SETTING_REFUSED" }),
            );
        });

        test.each([
            ["a PKCS#11 provider", pkcs11(HOST_LIBRARY)],
            [
                "an aws-kms provider without credentials",
                { id: "hsm", type: "aws-kms", region: "eu-central-1" },
            ],
        ])(
            "a stored %s from before 11.0 fails its key operations, and only those",
            async (_, provider) => {
                const server = app.getHttpServer();
                const auth = { Authorization: `Bearer ${authToken}` };
                // A key chain on the tenant's provider 'hsm', then the provider
                // as a 10.x kms.json held it.
                await storeRaw({ providers: [{ id: "hsm", type: "db" }] });
                const created = await request(server)
                    .post("/key-chain")
                    .set(auth)
                    .send({
                        type: "standalone",
                        usageType: "attestation",
                        kmsProvider: "hsm",
                    })
                    .expect(201);
                const keyChainId: string = created.body.id;
                // What the one-time import stores (unit-tested in
                // kms-tenant-config.service.spec.ts), or a pre-11.0 row.
                await storeRaw({
                    providers: [provider, { id: "own-db", type: "db" }],
                });

                const rotated = await request(server)
                    .post(`/key-chain/${keyChainId}/rotate`)
                    .set(auth)
                    .expect(400);
                expect(rotated.body.message).toMatch(
                    new RegExp(
                        `^KMS provider 'hsm' of tenant '${TENANT_ID}' .*the operator adds a provider with the same id 'hsm' to the global kms\\.json, lists only '${TENANT_ID}' in its tenants, and then removes the provider from the tenant's KMS configuration`,
                    ),
                );
                // The tenant's other providers keep working.
                const health = await request(server)
                    .get("/key-chain/providers/health")
                    .set(auth)
                    .expect(200);
                expect(
                    health.body.map(
                        (entry: { providerId: string }) => entry.providerId,
                    ),
                ).not.toContain("hsm");
                await request(server)
                    .post("/key-chain")
                    .set(auth)
                    .send({
                        type: "standalone",
                        usageType: "attestation",
                        kmsProvider: "own-db",
                    })
                    .expect(201);
                const config = await request(server)
                    .get("/key-chain/providers/config")
                    .set(auth)
                    .expect(200);
                expect(config.body.tenantConfig.providers[0].id).toBe("hsm");

                // Sent back as GET shows it, it is kept; changed, it is refused.
                await request(server)
                    .put("/key-chain/providers/config")
                    .set(auth)
                    .send(config.body.tenantConfig)
                    .expect(200);
                await request(server)
                    .put("/key-chain/providers/config")
                    .set(auth)
                    .send({
                        providers: [
                            {
                                ...config.body.tenantConfig.providers[0],
                                description: "changed",
                            },
                            { id: "own-db", type: "db" },
                        ],
                    })
                    .expect(400);

                // While the key chain uses it, it goes only once the operator
                // assigns a global provider 'hsm' to this tenant alone, which
                // then takes the key chain over.
                const kept = await request(server)
                    .put("/key-chain/providers/config")
                    .set(auth)
                    .send({ providers: [{ id: "own-db", type: "db" }] })
                    .expect(409);
                expect(kept.body.message).toContain(
                    `whose tenants list only '${TENANT_ID}'`,
                );
                await request(server)
                    .delete(`/key-chain/${keyChainId}`)
                    .set(auth)
                    .expect((response) =>
                        expect(response.status).toBeLessThan(300),
                    );
                await request(server)
                    .put("/key-chain/providers/config")
                    .set(auth)
                    .send({ providers: [{ id: "own-db", type: "db" }] })
                    .expect(200);
            },
        );

        // Last: it leaves KmsConfig/kms detached from the bundle source.
        test("a bundle plan does not block a detached KmsConfig document it skips", async () => {
            const own = { id: "own", type: "db" };
            await storeTenantFile(own);
            const server = app.getHttpServer();
            const auth = { Authorization: `Bearer ${authToken}` };
            const valid = kmsBundle([own], 2000);
            const imported = await request(server)
                .post("/config-bundles/plan?mode=upsert")
                .set(auth)
                .send(valid)
                .expect(201);
            await request(server)
                .post(
                    `/config-bundles/import?mode=upsert&planFingerprint=${imported.body.planFingerprint}`,
                )
                .set(auth)
                .send(valid)
                .expect((response) =>
                    expect(response.status).toBeLessThan(300),
                );
            await request(server)
                .post("/config-bundles/resources/KmsConfig/kms/detach")
                .set(auth)
                .expect(201);

            const plan = await request(server)
                .post("/config-bundles/plan?mode=upsert")
                .set(auth)
                .send(refusedBundle(3000))
                .expect(201);

            expect(plan.body.items[0].action).toBe("skip");
            expect(
                plan.body.items[0].issues.map(
                    (issue: { code: string }) => issue.code,
                ),
            ).toEqual(["RESOURCE_DETACHED"]);
            expect(plan.body.applicable).toBe(true);
        });
    });

    test("records a reset of the tenant KMS configuration", async () => {
        await request(app.getHttpServer())
            .delete("/key-chain/providers/config")
            .set("Authorization", `Bearer ${authToken}`)
            .expect(204);
        const entries = await app
            .get(AuditLogService)
            .listByTenant(TENANT_ID, { actionType: ["kms_config_reset"] }, 1);
        expect(entries).toEqual([
            expect.objectContaining({ actionType: "kms_config_reset" }),
        ]);
    });
});
