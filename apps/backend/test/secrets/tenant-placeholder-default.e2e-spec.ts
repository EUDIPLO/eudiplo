import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { KmsTenantProviderStore } from "../../src/crypto/key/kms/kms-tenant-provider.store.js";
import type { KmsConfig } from "../../src/crypto/key/schemas/kms-config.schema.js";
import { ConfigFolderBundleService } from "../../src/platform/config-portability/config-folder-bundle.service.js";
import { documentsBundle } from "../shared/config-bundle.js";

/**
 * Without a secret policy, the `${VAR}` placeholders of tenant folder files
 * may name only `PUBLIC_URL` and the tenant's own variables: a variable of
 * the operator, set or not, fails the import of its tenant, and other
 * tenants continue. CONFIG_FOLDER has no secret-policy.json, so there is no
 * secret policy.
 */
describe("Tenant folder placeholders without a secret policy", () => {
    let app: INestApplication;
    let runtimeFolder: string;
    const publicTenant = "placeholders-public-url";
    const refusedTenant = "placeholders-operator-variable";
    const keys = ["CONFIG_FOLDER", "CONFIG_IMPORT_MODE", "FOLDER", "E2E_X"];
    const before = Object.fromEntries(
        keys.map((key) => [key, process.env[key]]),
    );

    const write = (path: string, document: unknown) => {
        mkdirSync(join(path, ".."), { recursive: true });
        writeFileSync(path, JSON.stringify(document));
    };

    beforeAll(async () => {
        runtimeFolder = mkdtempSync(join(tmpdir(), "eudiplo-placeholders-"));
        const tenantFolder = (id: string, url: string) => {
            const tenant = join(runtimeFolder, "config", id);
            write(join(tenant, "info.json"), {
                $schema: schemaUrl("Tenant"),
                metadata: { generation: 1 },
                spec: { name: id, description: "Placeholder default" },
            });
            write(join(tenant, "clients", "admin.json"), {
                $schema: schemaUrl("Client"),
                metadata: { generation: 1 },
                spec: {
                    clientId: `${id}-admin`,
                    secret: "placeholders-admin-secret",
                    roles: ["issuance:manage", "tenant:admin"],
                },
            });
            write(join(tenant, "webhook-endpoints", "hook.json"), {
                $schema: schemaUrl("WebhookEndpoint"),
                metadata: { generation: 1 },
                spec: { id: "hook", name: "hook", url, auth: { type: "none" } },
            });
        };
        // The same files, except for the variable named.
        tenantFolder(publicTenant, "${PUBLIC_URL}/hooks");
        tenantFolder(refusedTenant, "${E2E_X}");

        // Set, so that only the rule refuses it.
        process.env.E2E_X = "https://hooks.example.com/operator";
        Object.assign(process.env, {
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

    const token = (tenant: string) =>
        request(app.getHttpServer())
            .post("/api/oauth2/token")
            .send({
                grant_type: "client_credentials",
                client_id: `${tenant}-admin`,
                client_secret: "placeholders-admin-secret",
            });

    it("imports a tenant folder whose files name only PUBLIC_URL", async () => {
        const issued = await token(publicTenant).expect(201);
        const response = await request(app.getHttpServer())
            .get("/issuer/webhook-endpoints/hook")
            .set("Authorization", `Bearer ${issued.body.access_token}`)
            .expect(200);
        expect(response.body.url).toBe(`${process.env.PUBLIC_URL}/hooks`);
    });

    it("does not import a tenant folder whose file names a variable of the operator", async () => {
        await token(refusedTenant).expect(401);
        await expect(
            app
                .get(ConfigFolderBundleService)
                .applyTenantFolder(refusedTenant, "upsert"),
        ).rejects.toMatchObject({
            message: expect.stringContaining(
                "webhook-endpoints/hook.json: ${E2E_X} is not available to tenant 'placeholders-operator-variable'",
            ),
        });
    });

    it("does not store or load a tenant kms.json that names a variable of the operator, and shows no value", async () => {
        const file = join(runtimeFolder, "config", publicTenant, "kms.json");
        const config = {
            providers: [
                {
                    id: "vault",
                    type: "vault",
                    // A setting that is no credential: a template, read
                    // when the providers load. A whole ${NAME} in the
                    // credential would be a reference instead.
                    vaultUrl: "${E2E_X}",
                    vaultToken: "a-token",
                },
            ],
        };
        const refusal =
            "${E2E_X} is not available to tenant 'placeholders-public-url'";
        const store = app.get(KmsTenantProviderStore);
        const issued = await token(publicTenant).expect(201);
        const getConfig = () =>
            request(app.getHttpServer())
                .get("/key-chain/providers/config")
                .set("Authorization", `Bearer ${issued.body.access_token}`);
        // Written after the startup import, as the operator would, and
        // applied like the next startup import does.
        writeFileSync(file, JSON.stringify(config));
        try {
            const applied = await app
                .get(ConfigFolderBundleService)
                .applyTenantFolder(publicTenant, "upsert")
                .then(
                    (result) => JSON.stringify(result),
                    (error: Error) => error.message,
                );
            expect(applied).toContain(refusal);
            expect(applied).not.toContain(process.env.E2E_X);
            expect((await store.read(publicTenant)).config).toBeNull();
            await getConfig().expect(200);

            // Stored all the same (by an earlier version), it does not load.
            await store.replace(publicTenant, config as KmsConfig);
            const response = await getConfig().expect(400);
            expect(JSON.stringify(response.body)).toContain(refusal);
            expect(JSON.stringify(response.body)).not.toContain(
                process.env.E2E_X,
            );
        } finally {
            rmSync(file);
            await store.replace(publicTenant, null);
        }
    });

    it("accepts an export with a secret reference sent back to the API without a secret policy", async () => {
        const issued = await token(publicTenant).expect(201);
        const auth = `Bearer ${issued.body.access_token}`;
        await request(app.getHttpServer())
            .post("/issuer/webhook-endpoints")
            .set("Authorization", auth)
            .send({
                id: "keyed",
                name: "keyed",
                url: "https://hooks.example.com/keyed",
                auth: {
                    type: "apiKey",
                    config: { headerName: "X-Key", value: "literal-api-key" },
                },
            })
            .expect(201);
        // A single document names the secret the bundle export writes for
        // the API key, with the same ID.
        const secretId = "webhookendpoint-keyed-auth-config-value";
        const single = await request(app.getHttpServer())
            .get("/config-bundles/resources/WebhookEndpoint/keyed/document")
            .set("Authorization", auth)
            .expect(200);
        expect(single.body.spec.auth.config.value).toEqual({
            secretRef: secretId,
        });
        const bundle = await request(app.getHttpServer())
            .get("/config-bundles/export")
            .set("Authorization", auth)
            .expect(200);
        const documentOf = (kind: string, id: string) =>
            bundle.body.documents.find(
                (document: any) =>
                    String(document.$schema).includes(`/${kind}`) &&
                    document.spec.id === id,
            );
        const secret = documentOf("Secret", secretId);
        const variable =
            "EUDIPLO_PLACEHOLDERS_PUBLIC_URL__WEBHOOKENDPOINT_KEYED_AUTH_CONFIG_VALUE";
        expect(secret.spec.source).toEqual({
            type: "stored",
            value: `\${env:${variable}}`,
        });
        process.env[variable] = "literal-api-key";

        try {
            const plan = await request(app.getHttpServer())
                .post("/config-bundles/plan")
                .set("Authorization", auth)
                .send(
                    documentsBundle(publicTenant, [
                        {
                            kind: "Secret",
                            id: secretId,
                            path: `secrets/${secretId}.json`,
                            spec: secret.spec,
                        },
                        {
                            kind: "WebhookEndpoint",
                            id: "keyed",
                            path: "webhook-endpoints/keyed.json",
                            spec: single.body.spec,
                            generation: single.body.metadata.generation,
                        },
                    ]),
                )
                .expect(201);
            // The secret reads one of the tenant's own variables, which it may
            // name without a policy, and the endpoint names the secret.
            expect(plan.body.applicable).toBe(true);
            expect(plan.body.issues ?? []).toEqual([]);
            expect(JSON.stringify(plan.body)).not.toContain("literal-api-key");
        } finally {
            delete process.env[variable];
        }
    });
});
