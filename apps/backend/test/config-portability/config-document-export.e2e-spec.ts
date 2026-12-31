import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
    normalizeDocument,
    resourceId,
    schemaUrl,
} from "@eudiplo/config-format/config-format.js";
import { type INestApplication, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AuditLogService } from "../../src/audit-log/audit-log.service.js";
import { KEY_CHAIN_PRIVATE_KEY_EXPORT } from "../../src/crypto/key/domain/private-key-export.js";
import {
    KeyChainEntity,
    KeyUsage,
} from "../../src/crypto/key/entities/key-chain.entity.js";
import { WebhookEndpointEntity } from "../../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js";
import { TrustList } from "../../src/issuer/trust-list/entities/trust-list.entity.js";
import { ConfigBundleService } from "../../src/platform/config-portability/config-bundle.service.js";
import { ConfigFolderBundleService } from "../../src/platform/config-portability/config-folder-bundle.service.js";
import { PresentationConfig } from "../../src/verifier/presentations/entities/presentation-config.entity.js";

/** A client with tenant:admin, added to each tenant folder before startup. */
const adminSecret = "admin-secret";
/** Client IDs are unique across tenants. */
const adminClientId = (tenant: string) => `${tenant}-document-export-admin`;
/** The secrets of the fixture files, which exports name as placeholders. */
const fixtureSecrets: Record<string, string> = {
    [adminClientId("demo")]: adminSecret,
    [adminClientId("haip")]: adminSecret,
    "test-client": "test-client-secret",
    "haip-test-client": "test-client-secret",
    "presentation-test": "presentation-test-secret",
    notification: "foo-bar",
};
/**
 * The secret an export writes for the API key of haip's webhook endpoint,
 * which holds the key itself: an outbound field names the tenant's variable
 * only through a secret of the tenant.
 */
const hookSecretId = "webhookendpoint-notification-auth-config-value";
const hookVariable =
    "EUDIPLO_HAIP__WEBHOOKENDPOINT_NOTIFICATION_AUTH_CONFIG_VALUE";
const tenants = {
    demo: resolve(__dirname, "../../../../assets/config/demo"),
    haip: resolve(__dirname, "../fixtures/haip"),
};

/**
 * Every resource downloaded as a configuration document is a file the
 * startup import accepts as it is: a config folder made of the downloaded
 * files plans no change.
 */
describe("single-resource configuration documents", () => {
    let app: INestApplication;
    let runtimeFolder: string;
    let configRoot: string;
    const overridden = [
        "CONFIG_FOLDER",
        "CONFIG_IMPORT_MODE",
        "FOLDER",
    ] as const;
    const originalEnvironment = Object.fromEntries(
        overridden.map((key) => [key, process.env[key]]),
    );
    const placeholders = new Set<string>();

    /** A token of a client of the tenant; not getToken from ../utils.js (see e2e-utils). */
    async function token(clientId: string, secret: string): Promise<string> {
        const response = await request(app.getHttpServer())
            .post("/api/oauth2/token")
            .send({
                grant_type: "client_credentials",
                client_id: clientId,
                client_secret: secret,
            })
            .expect(201);
        return `Bearer ${response.body.access_token}`;
    }

    /** A signing key chain of the demo tenant held in the database. */
    function signingKeyChain(): Promise<KeyChainEntity> {
        return app
            .get(DataSource)
            .getRepository(KeyChainEntity)
            .findOneByOrFail({
                tenantId: "demo",
                kmsProvider: "db",
                usage: KeyUsage.Sign,
            });
    }

    /** The `key_chain_exported` entry of the request with this ID. */
    async function keyExportEntry(requestId: string) {
        const entries = await app
            .get(AuditLogService)
            .listByTenant(
                "demo",
                { actionType: ["key_chain_exported"], requestId },
                10,
            );
        expect(entries).toHaveLength(1);
        return entries[0];
    }

    function download(auth: string, kind: string, id: string) {
        return request(app.getHttpServer())
            .get(
                `/config-bundles/resources/${kind}/${encodeURIComponent(id)}/document`,
            )
            .set("Authorization", auth);
    }

    beforeAll(async () => {
        runtimeFolder = mkdtempSync(join(tmpdir(), "eudiplo-document-export-"));
        configRoot = join(runtimeFolder, "config");
        for (const [tenant, source] of Object.entries(tenants)) {
            cpSync(source, join(configRoot, tenant), { recursive: true });
            writeFileSync(
                join(
                    configRoot,
                    tenant,
                    "clients",
                    "document-export-admin.json",
                ),
                JSON.stringify({
                    $schema: schemaUrl("Client"),
                    spec: {
                        clientId: adminClientId(tenant),
                        secret: adminSecret,
                        roles: ["tenant:admin"],
                    },
                }),
            );
        }
        process.env.CONFIG_FOLDER = configRoot;
        process.env.CONFIG_IMPORT_MODE = "create";
        process.env.FOLDER = runtimeFolder;
        // The downloaded documents name their secrets as env references
        // in each tenant's own namespace, `EUDIPLO_<TENANT>__*`, which that
        // tenant may name without a secret policy, and no other tenant.

        const { AppModule } = await import("../../src/app.module.js");
        const moduleFixture = await Test.createTestingModule({
            imports: [AppModule],
        }).compile();
        app = moduleFixture.createNestApplication();
        await app.init();
        // The round trips re-import key chains with their private keys; the
        // default is tested on its own below.
        app.get(ConfigService).set(KEY_CHAIN_PRIVATE_KEY_EXPORT, true);
    }, 30_000);

    afterAll(async () => {
        app?.get(ConfigService).set(KEY_CHAIN_PRIVATE_KEY_EXPORT, false);
        await app?.close();
        rmSync(runtimeFolder, { recursive: true, force: true });
        for (const key of [...overridden, ...placeholders]) {
            const value = originalEnvironment[key];
            if (value === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = value;
            }
        }
    });

    it.each(Object.keys(tenants))(
        "re-imports every resource of %s unchanged from its downloaded document",
        async (tenant) => {
            const tenantRoot = join(configRoot, tenant);
            const folder = app.get(ConfigFolderBundleService);
            const resources = folder.buildBundle(tenant, tenantRoot).manifest
                .resources;
            expect(resources.length).toBeGreaterThan(5);
            const auth = await token(adminClientId(tenant), adminSecret);
            const downloaded = new Map<string, Record<string, unknown>>();

            for (const resource of resources) {
                const response = await download(
                    auth,
                    resource.kind,
                    resource.id,
                ).expect(200);
                const document = response.body;
                expect(
                    Object.keys(document).filter(
                        (key) => !["$schema", "metadata", "spec"].includes(key),
                    ),
                ).toEqual([]);
                expect(document.$schema).toBe(schemaUrl(resource.kind));
                expect(normalizeDocument(document).kind).toBe(resource.kind);
                expect(resourceId(document)).toBe(resource.id);
                // Secrets are references; the test environment supplies them.
                expect(JSON.stringify(document)).not.toMatch(
                    /\$\{[A-Z0-9_]+\}/,
                );
                for (const [, name] of JSON.stringify(document).matchAll(
                    /\$\{env:([A-Z0-9_]+)\}/g,
                )) {
                    expect(
                        name.startsWith(`EUDIPLO_${tenant.toUpperCase()}__`),
                    ).toBe(true);
                    placeholders.add(name);
                    const secret = fixtureSecrets[resource.id];
                    expect(secret, `fixture secret of ${name}`).toBeDefined();
                    process.env[name] = secret;
                }
                downloaded.set(resource.path, document);
            }
            // A single document names the secret of an outbound field; the
            // bundle export carries that secret, which joins the files.
            const named = [...downloaded.values()].flatMap((document) =>
                [
                    ...JSON.stringify(document).matchAll(
                        /"secretRef":"([a-z0-9_-]+)"/g,
                    ),
                ].map(([, id]) => id),
            );
            if (named.length > 0) {
                const bundle = await request(app.getHttpServer())
                    .get("/config-bundles/export")
                    .set("Authorization", auth)
                    .expect(200);
                for (const id of named) {
                    const entry = bundle.body.manifest.resources.find(
                        (resource: { kind: string; id: string }) =>
                            resource.kind === "Secret" && resource.id === id,
                    );
                    const document = bundle.body.documents.find(
                        (candidate: { spec: { id?: string } }) =>
                            String((candidate as any).$schema).includes(
                                "/Secret",
                            ) && candidate.spec.id === id,
                    );
                    expect(entry, `exported secret ${id}`).toBeDefined();
                    expect(document.spec.source.value).toBe(
                        `\${env:${hookVariable}}`,
                    );
                    downloaded.set(entry.path, {
                        $schema: document.$schema,
                        metadata: document.metadata,
                        spec: document.spec,
                    });
                }
                process.env[hookVariable] = fixtureSecrets.notification;
                placeholders.add(hookVariable);
            }
            expect(named).toEqual(tenant === "haip" ? [hookSecretId] : []);

            // Only the downloaded files and the images they name remain.
            rmSync(tenantRoot, { recursive: true });
            cpSync(
                join(tenants[tenant as keyof typeof tenants], "images"),
                join(tenantRoot, "images"),
                { recursive: true },
            );
            for (const [path, document] of downloaded) {
                mkdirSync(dirname(join(tenantRoot, path)), { recursive: true });
                writeFileSync(
                    join(tenantRoot, path),
                    JSON.stringify(document, null, 2),
                );
            }

            const plan = await app
                .get(ConfigBundleService)
                .plan(
                    tenant,
                    folder.buildBundle(tenant, tenantRoot),
                    "upsert",
                    `folder:${tenantRoot}`,
                );
            expect(plan.issues).toEqual([]);
            // A client compares the value of its reference with the stored
            // hash. A webhook endpoint stored a literal API key, which the
            // secret that the export writes for it replaces once.
            expect(
                plan.items
                    .filter((item) => item.action !== "unchanged")
                    .map((item) => `${item.kind}/${item.id}: ${item.action}`)
                    .sort(),
            ).toEqual(
                tenant === "haip"
                    ? [
                          `Secret/${hookSecretId}: create`,
                          "WebhookEndpoint/notification: update",
                      ]
                    : [],
            );
            expect(JSON.stringify(plan)).not.toContain(adminSecret);
            expect(JSON.stringify(plan)).not.toContain("foo-bar");

            await folder.applyTenantFolder(tenant, "upsert");
            // The value of the reference is the client's secret now.
            await token(adminClientId(tenant), adminSecret);
            const again = await app
                .get(ConfigBundleService)
                .plan(
                    tenant,
                    folder.buildBundle(tenant, tenantRoot),
                    "upsert",
                    `folder:${tenantRoot}`,
                );
            expect(
                again.items.filter((item) => item.action !== "unchanged"),
            ).toEqual([]);
            // The export names the secret again, not its value.
            const hook = resources.find(
                (resource) => resource.kind === "WebhookEndpoint",
            );
            if (hook) {
                const exported = await download(
                    auth,
                    hook.kind,
                    hook.id,
                ).expect(200);
                expect(exported.body.spec.auth.config.value).toEqual({
                    secretRef: hookSecretId,
                });
                expect(JSON.stringify(exported.body)).not.toContain("foo-bar");
            }
        },
    );

    it("exports the events of a webhook endpoint, and a file with null events goes back to the default", async () => {
        const repository = app
            .get(DataSource)
            .getRepository(WebhookEndpointEntity);
        const auth = await token(adminClientId("haip"), adminSecret);
        await repository.update(
            { tenantId: "haip", id: "notification" },
            { events: ["presentation.result", "session.fetched"] },
        );

        const exported = await download(
            auth,
            "WebhookEndpoint",
            "notification",
        ).expect(200);
        expect(exported.body.$schema).toBe(schemaUrl("WebhookEndpoint"));
        expect(exported.body.spec.events).toEqual([
            "presentation.result",
            "session.fetched",
        ]);

        // The export names the API key's secret, which the folder holds
        // since the round trip above.
        expect(exported.body.spec.auth.config.value).toEqual({
            secretRef: hookSecretId,
        });
        process.env[hookVariable] = fixtureSecrets.notification;
        placeholders.add(hookVariable);
        // Like other fields, events a file leaves out keep their stored
        // value; null goes back to the default events.
        const path = join(
            configRoot,
            "haip",
            "webhook-endpoints",
            "notification.json",
        );
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(
            path,
            JSON.stringify(
                {
                    ...exported.body,
                    spec: { ...exported.body.spec, events: null },
                },
                null,
                2,
            ),
        );
        await app
            .get(ConfigFolderBundleService)
            .applyTenantFolder("haip", "upsert");

        expect(
            (
                await repository.findOneByOrFail({
                    tenantId: "haip",
                    id: "notification",
                })
            ).events,
        ).toBeNull();
    });

    it("does not let another tenant's folder read a tenant's exported secret", async () => {
        // haip's folder gets a client that names demo's exported reference.
        const name = `EUDIPLO_DEMO__CLIENT_${adminClientId("demo").toUpperCase().replaceAll("-", "_")}_SECRET`;
        // Set, as a round trip of demo would set it.
        process.env[name] = adminSecret;
        placeholders.add(name);
        const file = join(configRoot, "haip", "clients", "intruder.json");
        writeFileSync(
            file,
            JSON.stringify({
                $schema: schemaUrl("Client"),
                metadata: { generation: 1 },
                spec: {
                    clientId: "haip-intruder",
                    secret: `\${env:${name}}`,
                    roles: ["issuance:manage"],
                },
            }),
        );
        const logged = vi
            .spyOn(Logger.prototype, "error")
            .mockImplementation(() => undefined);
        try {
            const folder = app.get(ConfigFolderBundleService);
            const haipRoot = join(configRoot, "haip");
            // The plan already says why, and is not applicable.
            const plan = await app
                .get(ConfigBundleService)
                .plan(
                    "haip",
                    folder.buildBundle("haip", haipRoot),
                    "upsert",
                    `folder:${haipRoot}`,
                );
            expect(plan.applicable).toBe(false);
            const intruder = plan.items.find(
                (item) => item.id === "haip-intruder",
            );
            expect(intruder?.issues).toEqual([
                expect.objectContaining({
                    severity: "error",
                    code: "SECRET_REFERENCE_REFUSED",
                    path: "/spec/secret",
                    message: expect.stringContaining(
                        `Client 'haip-intruder': \${env:${name}} is refused`,
                    ),
                }),
            ]);
            expect(JSON.stringify(plan)).not.toContain(adminSecret);

            await expect(
                folder.applyTenantFolder("haip", "upsert"),
            ).rejects.toMatchObject({
                response: expect.objectContaining({
                    errorCode: "CONFIG_APPLY_BLOCKED",
                    plan: expect.objectContaining({
                        issues: expect.arrayContaining([
                            expect.objectContaining({
                                code: "SECRET_REFERENCE_REFUSED",
                                message: expect.stringContaining("is refused"),
                            }),
                        ]),
                    }),
                }),
            });
            const reasons = logged.mock.calls.map((call) => String(call[0]));
            expect(reasons.join("\n")).not.toContain(adminSecret);
            await request(app.getHttpServer())
                .post("/api/oauth2/token")
                .send({
                    grant_type: "client_credentials",
                    client_id: "haip-intruder",
                    client_secret: adminSecret,
                })
                .expect(401);
        } finally {
            logged.mockRestore();
            rmSync(file);
        }
    });

    it("keeps a plan current when a trust list is signed again", async () => {
        const service = app.get(ConfigBundleService);
        const bundle = await service.exportBundle("demo");
        const before = await service.plan("demo", bundle, "upsert");
        // A new signature of the list is no configuration change.
        await app
            .get(DataSource)
            .getRepository(TrustList)
            .update({ tenantId: "demo" }, { jwt: "eyJhbGciOiJub25lIn0.e30." });

        const after = await service.plan("demo", bundle, "upsert");
        expect(after.planFingerprint).toBe(before.planFingerprint);
    });

    it("keeps a plan current when a side is recorded on a webhook endpoint", async () => {
        const service = app.get(ConfigBundleService);
        const endpoints = app
            .get(DataSource)
            .getRepository(WebhookEndpointEntity);
        const { tenantId, id } = await endpoints.findOneByOrFail({});
        const bundle = await service.exportBundle(tenantId);
        const before = await service.plan(tenantId, bundle, "upsert");
        // What a credential offer that names the endpoint does.
        await endpoints.update({ tenantId, id }, { sides: ["issuance"] });
        try {
            const after = await service.plan(tenantId, bundle, "upsert");
            expect(after.planFingerprint).toBe(before.planFingerprint);
        } finally {
            await endpoints.update({ tenantId, id }, { sides: [] });
        }
    });

    it("exports allowUntrustedIssuers only when a presentation configuration opts in", async () => {
        const repository = app
            .get(DataSource)
            .getRepository(PresentationConfig);
        const [optedIn, without] = await repository.find({
            where: { tenantId: "demo" },
            order: { id: "ASC" },
            take: 2,
        });
        const auth = await token(adminClientId("demo"), adminSecret);
        await repository.update(
            { tenantId: "demo", id: optedIn.id },
            { allowUntrustedIssuers: true },
        );
        try {
            const exported = await download(
                auth,
                "PresentationConfig",
                optedIn.id,
            ).expect(200);
            expect(exported.body.spec.allowUntrustedIssuers).toBe(true);

            const plain = await download(
                auth,
                "PresentationConfig",
                without.id,
            ).expect(200);
            expect(plain.body.spec).not.toHaveProperty("allowUntrustedIssuers");
        } finally {
            await repository.update(
                { tenantId: "demo", id: optedIn.id },
                { allowUntrustedIssuers: false },
            );
        }
    });

    it("exports allowOverasking only when a presentation configuration opts in", async () => {
        const repository = app
            .get(DataSource)
            .getRepository(PresentationConfig);
        const [optedIn, without] = await repository.find({
            where: { tenantId: "demo" },
            order: { id: "ASC" },
            take: 2,
        });
        const auth = await token(adminClientId("demo"), adminSecret);
        await repository.update(
            { tenantId: "demo", id: optedIn.id },
            { allowOverasking: true },
        );
        try {
            const exported = await download(
                auth,
                "PresentationConfig",
                optedIn.id,
            ).expect(200);
            expect(exported.body.spec.allowOverasking).toBe(true);

            const plain = await download(
                auth,
                "PresentationConfig",
                without.id,
            ).expect(200);
            expect(plain.body.spec).not.toHaveProperty("allowOverasking");
        } finally {
            await repository.update(
                { tenantId: "demo", id: optedIn.id },
                { allowOverasking: false },
            );
        }
    });

    it("exports dropUnrequestedClaims only when a presentation configuration opts in", async () => {
        const repository = app
            .get(DataSource)
            .getRepository(PresentationConfig);
        const [optedIn, without] = await repository.find({
            where: { tenantId: "demo" },
            order: { id: "ASC" },
            take: 2,
        });
        const auth = await token(adminClientId("demo"), adminSecret);
        await repository.update(
            { tenantId: "demo", id: optedIn.id },
            { dropUnrequestedClaims: true },
        );
        try {
            const exported = await download(
                auth,
                "PresentationConfig",
                optedIn.id,
            ).expect(200);
            expect(exported.body.spec.dropUnrequestedClaims).toBe(true);

            const plain = await download(
                auth,
                "PresentationConfig",
                without.id,
            ).expect(200);
            expect(plain.body.spec).not.toHaveProperty("dropUnrequestedClaims");
        } finally {
            await repository.update(
                { tenantId: "demo", id: optedIn.id },
                { dropUnrequestedClaims: false },
            );
        }
    });

    it("leaves a stored redirectUri that an import refuses out of the export", async () => {
        const repository = app
            .get(DataSource)
            .getRepository(PresentationConfig);
        const [config] = await repository.find({
            where: { tenantId: "demo" },
            order: { id: "ASC" },
            take: 1,
        });
        const key = { tenantId: "demo", id: config.id };
        const auth = await token(adminClientId("demo"), adminSecret);
        const exportedRedirect = async (redirectUri: string) => {
            await repository.update(key, { redirectUri });
            const exported = await download(
                auth,
                "PresentationConfig",
                config.id,
            ).expect(200);
            return exported.body.spec.redirectUri;
        };
        try {
            const usable = "com.example.shop://done/{sessionId}";
            expect(await exportedRedirect(usable)).toBe(usable);
            // Stored before the URI was checked.
            expect(await exportedRedirect("/done")).toBeUndefined();
        } finally {
            await repository.update(key, { redirectUri: config.redirectUri });
        }
    });

    it("exports the allowed origins of a presentation configuration", async () => {
        const repository = app
            .get(DataSource)
            .getRepository(PresentationConfig);
        const [withOrigins, without] = await repository.find({
            where: { tenantId: "demo" },
            order: { id: "ASC" },
            take: 2,
        });
        const auth = await token(adminClientId("demo"), adminSecret);
        await repository.update(
            { tenantId: "demo", id: withOrigins.id },
            { allowedOrigins: ["https://shop.example"] },
        );
        try {
            const exported = await download(
                auth,
                "PresentationConfig",
                withOrigins.id,
            ).expect(200);
            expect(exported.body.$schema).toBe(schemaUrl("PresentationConfig"));
            expect(exported.body.spec.allowedOrigins).toEqual([
                "https://shop.example",
            ]);

            const plain = await download(
                auth,
                "PresentationConfig",
                without.id,
            ).expect(200);
            expect(plain.body.spec).not.toHaveProperty("allowedOrigins");
        } finally {
            await repository.update(
                { tenantId: "demo", id: withOrigins.id },
                { allowedOrigins: null },
            );
        }
    });

    it("asks for the private key of a key chain held in the database without KEY_CHAIN_PRIVATE_KEY_EXPORT", async () => {
        const settings = app.get(ConfigService);
        settings.set(KEY_CHAIN_PRIVATE_KEY_EXPORT, false);
        try {
            const keyChain = await signingKeyChain();
            const response = await download(
                await token(adminClientId("demo"), adminSecret),
                "KeyChain",
                keyChain.id,
            )
                .set("x-request-id", "document-without-key")
                .expect(200);

            expect(response.body.spec.keySource.type).toBe("required");
            expect(response.body.spec.keySource.publicJwk.x).toBeDefined();
            expect(JSON.stringify(response.body)).not.toMatch(/"d":/);
            // Recorded as an export of the key chain, without its private key.
            expect(await keyExportEntry("document-without-key")).toMatchObject({
                actorType: "client",
                after: { id: keyChain.id, privateKey: false },
            });
        } finally {
            settings.set(KEY_CHAIN_PRIVATE_KEY_EXPORT, true);
        }
    });

    it("keeps the private keys of a key chain held in the database with KEY_CHAIN_PRIVATE_KEY_EXPORT", async () => {
        const keyChain = await signingKeyChain();
        const response = await download(
            await token(adminClientId("demo"), adminSecret),
            "KeyChain",
            keyChain.id,
        )
            .set("x-request-id", "document-with-key")
            .expect(200);

        expect(response.body.spec.keySource.type).toBe("private-jwk");
        expect(response.body.spec.keySource.jwk.d).toBeDefined();
        // Recorded as an export of the key chain that held private keys,
        // without them.
        const entry = await keyExportEntry("document-with-key");
        expect(entry).toMatchObject({
            actorType: "client",
            after: { id: keyChain.id, privateKey: true },
        });
        expect(JSON.stringify(entry)).not.toContain(
            response.body.spec.keySource.jwk.d,
        );
    });

    it("needs tenant:admin for a key chain and a managing role for other kinds", async () => {
        const auth = await token("test-client", "test-client-secret");
        const keyChain = await signingKeyChain();

        await download(auth, "KeyChain", keyChain.id).expect(403);
        await download(auth, "KmsConfig", "kms").expect(403);
        const credential = await download(auth, "CredentialConfig", "pid")
            .expect(200)
            .then((response) => response.body);
        expect(credential.$schema).toBe(schemaUrl("CredentialConfig"));
    });

    it("answers unknown resources with 404 and unknown kinds with 400", async () => {
        const auth = await token(adminClientId("demo"), adminSecret);
        const encryption = await app
            .get(DataSource)
            .getRepository(KeyChainEntity)
            .findOneByOrFail({ tenantId: "demo", usage: KeyUsage.Encrypt });

        await download(auth, "CredentialConfig", "missing").expect(404);
        // Singletons have one fixed ID.
        await download(auth, "IssuanceConfig", "other").expect(404);
        await download(auth, "IssuanceConfig", "issuance").expect(200);
        // The encryption key chain is system-owned, not configuration.
        await download(auth, "KeyChain", encryption.id).expect(404);
        await download(auth, "Unknown", "x").expect(400);
    });
});
