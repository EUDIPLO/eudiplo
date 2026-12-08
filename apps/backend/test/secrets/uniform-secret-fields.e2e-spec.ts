import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AllExceptionsFilter } from "../../src/all-exceptions.filter.js";
import { KmsTenantProviderStore } from "../../src/crypto/key/kms/kms-tenant-provider.store.js";
import { ConfigFolderBundleService } from "../../src/platform/config-portability/config-folder-bundle.service.js";
import { documentsBundle } from "../shared/config-bundle.js";

/**
 * A whole `${NAME}` in every secret field of a tenant folder is a secret
 * reference: in a KeyChain's private key `d` (read once at import) and in a
 * credential of kms.json (stored as the reference). The secret access key of
 * info.json's status list publication sends its value out, so it names the
 * tenant's variable only through a secret of the tenant.
 */
describe("Secret fields of a tenant folder as references", () => {
    let app: INestApplication;
    let runtimeFolder: string;
    const tenant = "fields-own";
    const unsetTenant = "fields-unset";
    const keyUrlTenant = "fields-keyurl";
    const rawS3Tenant = "fields-raw-s3";
    const keyChainId = "0c3f6d1e-5b2a-4e8f-9a7c-1d2e3f4a5b6c";
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = privateKey.export({ format: "jwk" });
    const variables = {
        EUDIPLO_FIELDS_OWN__KEY_D: jwk.d as string,
        EUDIPLO_FIELDS_OWN__VAULT_TOKEN: "own-vault-token",
        EUDIPLO_FIELDS_OWN__S3_SECRET: "own-s3-secret",
    };
    const keys = [
        "CONFIG_FOLDER",
        "CONFIG_IMPORT_MODE",
        "FOLDER",
        "EUDIPLO_FIELDS_UNSET__KEY_D",
        "EUDIPLO_FIELDS_OWN__KEY_MISSING_D",
        "EUDIPLO_FIELDS_KEYURL__KEY_HOOK",
        "EUDIPLO_FIELDS_RAW_S3__S3_SECRET",
        ...Object.keys(variables),
    ];
    const before = Object.fromEntries(
        keys.map((key) => [key, process.env[key]]),
    );

    const write = (path: string, document: unknown) => {
        mkdirSync(join(path, ".."), { recursive: true });
        writeFileSync(path, JSON.stringify(document));
    };
    const keyChain = (d: string) => ({
        id: keyChainId,
        usageType: "attestation",
        keySource: {
            type: "private-jwk",
            jwk: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, d },
        },
    });
    const tenantFolder = (id: string, spec: Record<string, unknown> = {}) => {
        const folder = join(runtimeFolder, "config", id);
        write(join(folder, "info.json"), {
            $schema: schemaUrl("Tenant"),
            metadata: { generation: 1 },
            spec: { name: id, description: "Secret fields", ...spec },
        });
        write(join(folder, "clients", "admin.json"), {
            $schema: schemaUrl("Client"),
            metadata: { generation: 1 },
            spec: {
                clientId: `${id}-admin`,
                secret: "fields-admin-secret",
                roles: [
                    "tenant:admin",
                    "issuance:manage",
                    "issuance:read",
                    "keys:manage",
                    "keys:export",
                ],
            },
        });
        return folder;
    };
    const kmsFile = () => join(runtimeFolder, "config", tenant, "kms.json");
    const writeKms = (vaultToken: string) => {
        writeFileSync(
            kmsFile(),
            JSON.stringify({
                providers: [
                    {
                        id: "vault",
                        type: "vault",
                        vaultUrl: "https://vault.example.com",
                        vaultToken,
                    },
                ],
            }),
        );
    };

    const publication = (secretAccessKey: unknown) => ({
        statusListPublication: {
            type: "s3",
            endpoint: "https://s3.example.com",
            region: "eu-central-1",
            bucket: "status-lists",
            accessKeyId: "fields-access-key",
            secretAccessKey,
        },
    });

    beforeAll(async () => {
        runtimeFolder = mkdtempSync(join(tmpdir(), "eudiplo-secret-fields-"));
        const own = tenantFolder(tenant, publication({ secretRef: "s3" }));
        write(join(own, "secrets", "s3.json"), {
            $schema: schemaUrl("Secret"),
            metadata: { generation: 1 },
            spec: {
                id: "s3",
                uses: ["Tenant:statusListPublication.secretAccessKey"],
                destinations: ["https://s3.example.com"],
                source: { type: "env", name: "EUDIPLO_FIELDS_OWN__S3_SECRET" },
            },
        });
        // The tenant's own variable written into the field itself.
        tenantFolder(
            rawS3Tenant,
            publication("${EUDIPLO_FIELDS_RAW_S3__S3_SECRET}"),
        );
        write(join(own, "key-chains", "signing.json"), {
            $schema: schemaUrl("KeyChain"),
            metadata: { generation: 1 },
            spec: keyChain("${EUDIPLO_FIELDS_OWN__KEY_D}"),
        });
        writeKms("${EUDIPLO_FIELDS_OWN__VAULT_TOKEN}");
        // The same key chain, naming a variable that is not set.
        write(join(tenantFolder(unsetTenant), "key-chains", "signing.json"), {
            $schema: schemaUrl("KeyChain"),
            metadata: { generation: 1 },
            spec: keyChain("${EUDIPLO_FIELDS_UNSET__KEY_D}"),
        });

        // A key variable of the tenant as a template placeholder.
        write(
            join(tenantFolder(keyUrlTenant), "webhook-endpoints", "hook.json"),
            {
                $schema: schemaUrl("WebhookEndpoint"),
                metadata: { generation: 1 },
                spec: {
                    id: "hook",
                    name: "hook",
                    url: "${EUDIPLO_FIELDS_KEYURL__KEY_HOOK}",
                    auth: { type: "none" },
                },
            },
        );
        delete process.env.EUDIPLO_FIELDS_UNSET__KEY_D;
        delete process.env.EUDIPLO_FIELDS_OWN__KEY_MISSING_D;
        process.env.EUDIPLO_FIELDS_KEYURL__KEY_HOOK =
            "https://hooks.example.com/key";
        process.env.EUDIPLO_FIELDS_RAW_S3__S3_SECRET = "raw-s3-secret";
        Object.assign(process.env, variables, {
            CONFIG_FOLDER: join(runtimeFolder, "config"),
            CONFIG_IMPORT_MODE: "create",
            FOLDER: runtimeFolder,
        });
        // Imported after the environment is set, so the startup import runs.
        const { AppModule } = await import("../../src/app.module.js");
        const moduleFixture = await Test.createTestingModule({
            imports: [AppModule],
        }).compile();
        app = moduleFixture.createNestApplication();
        app.useGlobalFilters(new AllExceptionsFilter());
        await app.init();
    }, 60_000);

    afterAll(async () => {
        await app?.close();
        rmSync(runtimeFolder, { recursive: true, force: true });
        for (const key of keys) {
            if (before[key] === undefined) delete process.env[key];
            else process.env[key] = before[key];
        }
    });

    const token = (id: string) =>
        request(app.getHttpServer())
            .post("/api/oauth2/token")
            .send({
                grant_type: "client_credentials",
                client_id: `${id}-admin`,
                client_secret: "fields-admin-secret",
            });
    const get = async (path: string) => {
        const issued = await token(tenant).expect(201);
        return request(app.getHttpServer())
            .get(path)
            .set("Authorization", `Bearer ${issued.body.access_token}`);
    };

    it("imports a key chain whose private key names a variable of the tenant", async () => {
        const response = await get(`/key-chain/${keyChainId}`);
        expect(response.status).toBe(200);
        expect(response.body.activePublicKey).toMatchObject({
            kty: "EC",
            crv: "P-256",
            x: jwk.x,
            y: jwk.y,
        });
        expect(JSON.stringify(response.body)).not.toContain(jwk.d);
    });

    it("does not import a tenant whose key chain names an unset variable", async () => {
        await token(unsetTenant).expect(401);
        const error = await app
            .get(ConfigFolderBundleService)
            .applyTenantFolder(unsetTenant, "upsert")
            .then(
                () => undefined,
                (failure: { getResponse?: () => any }) => failure,
            );
        const issues = error
            ?.getResponse?.()
            .plan.items.flatMap(
                (item: { issues?: unknown[] }) => item.issues ?? [],
            );
        expect(issues).toContainEqual(
            expect.objectContaining({
                code: "SECRET_REFERENCE_REFUSED",
                path: "/spec/keySource/jwk/d",
                message: expect.stringContaining("EUDIPLO_FIELDS_UNSET__KEY_D"),
            }),
        );
    });

    it("reports a private key whose variable is unset in the plan", async () => {
        const issued = await token(tenant).expect(201);
        const plan = await request(app.getHttpServer())
            .post("/config-bundles/plan?mode=upsert")
            .set("Authorization", `Bearer ${issued.body.access_token}`)
            .send(
                documentsBundle(tenant, [
                    {
                        kind: "KeyChain",
                        id: "1d4a7e2f-6c3b-4f9a-8b1d-2e3f4a5b6c7d",
                        path: "key-chains/missing.json",
                        spec: {
                            ...keyChain("${EUDIPLO_FIELDS_OWN__KEY_MISSING_D}"),
                            id: "1d4a7e2f-6c3b-4f9a-8b1d-2e3f4a5b6c7d",
                        },
                    },
                ]),
            )
            .expect(201);
        expect(plan.body.applicable).toBe(false);
        expect(plan.body.items[0].issues).toContainEqual(
            expect.objectContaining({
                code: "SECRET_REFERENCE_REFUSED",
                path: "/spec/keySource/jwk/d",
            }),
        );
    });

    it("reads a private key whose variable is set in the plan, and shows no key value", async () => {
        const issued = await token(tenant).expect(201);
        const id = "2e5b8f3a-7d4c-4a0b-9c2e-3f4a5b6c7d8e";
        const plan = await request(app.getHttpServer())
            .post("/config-bundles/plan?mode=upsert")
            .set("Authorization", `Bearer ${issued.body.access_token}`)
            .send(
                documentsBundle(tenant, [
                    {
                        kind: "KeyChain",
                        id,
                        path: "key-chains/readable.json",
                        spec: {
                            ...keyChain("${EUDIPLO_FIELDS_OWN__KEY_D}"),
                            id,
                        },
                    },
                ]),
            )
            .expect(201);
        expect(plan.body.items[0]).toMatchObject({
            kind: "KeyChain",
            id,
            action: "create",
        });
        expect(plan.body.applicable).toBe(true);
        expect(JSON.stringify(plan.body)).not.toContain(jwk.d);
    });

    it("refuses a webhook endpoint whose API key names a key variable of the tenant", async () => {
        const issued = await token(tenant).expect(201);
        const response = await request(app.getHttpServer())
            .post("/issuer/webhook-endpoints")
            .set("Authorization", `Bearer ${issued.body.access_token}`)
            .send({
                id: "key-exfiltration",
                name: "key-exfiltration",
                url: "https://receiver.example/hook",
                auth: {
                    type: "apiKey",
                    config: {
                        headerName: "x-api-key",
                        value: "${env:EUDIPLO_FIELDS_OWN__KEY_D}",
                    },
                },
            });
        expect(response.status).toBe(400);
        expect(JSON.stringify(response.body)).toContain(
            "tenant 'fields-own' keeps it to the private keys of key chains (KeyChain:keySource.*.d), not WebhookEndpoint:auth.config.value",
        );
        expect(JSON.stringify(response.body)).not.toContain(jwk.d);
    });

    it("does not import a tenant folder whose webhook URL names a key variable of the tenant", async () => {
        await token(keyUrlTenant).expect(401);
        await expect(
            app
                .get(ConfigFolderBundleService)
                .applyTenantFolder(keyUrlTenant, "upsert"),
        ).rejects.toMatchObject({
            message: expect.stringContaining(
                "${EUDIPLO_FIELDS_KEYURL__KEY_HOOK} is a private key of tenant 'fields-keyurl': only a key chain's keySource.jwk.d or keySource.activeJwk.d may name it, as a secret reference, since a placeholder in another field would copy the key into its value",
            ),
        });
    });

    it("stores a credential of kms.json as a reference", async () => {
        const response = await get("/key-chain/providers/config");
        expect(response.status).toBe(200);
        expect(response.body.tenantConfig.providers[0].vaultToken).toBe(
            "${env:EUDIPLO_FIELDS_OWN__VAULT_TOKEN}",
        );
        expect(JSON.stringify(response.body)).not.toContain(
            variables.EUDIPLO_FIELDS_OWN__VAULT_TOKEN,
        );
    });

    it("refuses a default in a credential of kms.json", async () => {
        try {
            writeKms("${EUDIPLO_FIELDS_OWN__VAULT_TOKEN:fallback}");
            // As the next startup import applies the folder.
            const applied = await app
                .get(ConfigFolderBundleService)
                .applyTenantFolder(tenant, "upsert")
                .then(
                    (result) => JSON.stringify(result),
                    (error: Error) => error.message,
                );
            expect(applied).toContain(
                "a kms.json does not support ${VAR:default} placeholders",
            );
            expect(applied).not.toContain(
                variables.EUDIPLO_FIELDS_OWN__VAULT_TOKEN,
            );
            // The stored reference is kept.
            const stored = await app.get(KmsTenantProviderStore).read(tenant);
            expect(stored.config?.providers[0]).toMatchObject({
                vaultToken: "${env:EUDIPLO_FIELDS_OWN__VAULT_TOKEN}",
            });
            const response = await get("/key-chain/providers/config");
            expect(response.status).toBe(200);
        } finally {
            writeKms("${EUDIPLO_FIELDS_OWN__VAULT_TOKEN}");
        }
    });

    it("stores the secret access key of info.json's publication target as the secret it names", async () => {
        const response = await get("/status-list-config/publication");
        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({
            type: "s3",
            bucket: "status-lists",
            secretAccessKey: { secretRef: "s3" },
        });
        expect(JSON.stringify(response.body)).not.toContain(
            variables.EUDIPLO_FIELDS_OWN__S3_SECRET,
        );
    });

    it("refuses a publication key that names the tenant's variable itself", async () => {
        // The folder that does so is not imported at startup.
        await token(rawS3Tenant).expect(401);

        const issued = await token(tenant).expect(201);
        const response = await request(app.getHttpServer())
            .put("/status-list-config/publication")
            .set("Authorization", `Bearer ${issued.body.access_token}`)
            .send(
                // A variable of the tenant no secret reads.
                publication("${env:EUDIPLO_FIELDS_OWN__OTHER_S3_SECRET}")
                    .statusListPublication,
            );
        expect(response.status).toBe(400);
        expect(JSON.stringify(response.body)).toContain(
            "only through a secret of the tenant",
        );
    });
});
