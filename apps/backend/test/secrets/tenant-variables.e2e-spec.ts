import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import type { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AllExceptionsFilter } from "../../src/all-exceptions.filter.js";
import { ConfigFolderBundleService } from "../../src/platform/config-portability/config-folder-bundle.service.js";
import { documentsBundle } from "../shared/config-bundle.js";

/**
 * The `${VAR}` placeholders of tenant folder files may name only
 * `PUBLIC_URL` and the tenant's own variables, `EUDIPLO_<TENANT>__…`,
 * without a secret policy.
 */
describe("Tenant variables: placeholders of tenant folders", () => {
    let app: INestApplication;
    let runtimeFolder: string;
    const ownTenant = "variables-own";
    const otherTenant = "variables-other";
    const defaultTenant = "variables-default";
    const variables = {
        EUDIPLO_VARIABLES_OWN__HOOK_URL: "https://hooks.example.com/own",
        EUDIPLO_VARIABLES_OWN__HOOK_KEY: "own-hook-api-key",
        EUDIPLO_VARIABLES_OWN__BUNDLE_CLIENT_SECRET: "bundle-client-secret",
        EUDIPLO_VARIABLES_OWN__STORED_SECRET: "folder-stored-secret",
        EUDIPLO_VARIABLES_OWN__ENV_SECRET: "folder-env-secret",
        E2E_UNPREFIXED_URL: "https://hooks.example.com/unprefixed",
    };
    const keys = [
        "CONFIG_FOLDER",
        "CONFIG_IMPORT_MODE",
        "FOLDER",
        ...Object.keys(variables),
    ];
    const before = Object.fromEntries(
        keys.map((key) => [key, process.env[key]]),
    );

    const write = (path: string, document: unknown) => {
        mkdirSync(join(path, ".."), { recursive: true });
        writeFileSync(path, JSON.stringify(document));
    };
    const webhook = (id: string, spec: Record<string, unknown>) => ({
        $schema: schemaUrl("WebhookEndpoint"),
        metadata: { generation: 1 },
        spec: { id, name: id, auth: { type: "none" }, ...spec },
    });

    beforeAll(async () => {
        runtimeFolder = mkdtempSync(join(tmpdir(), "eudiplo-tenant-vars-"));
        const tenantFolder = (id: string, hook: Record<string, unknown>) => {
            const tenant = join(runtimeFolder, "config", id);
            write(join(tenant, "info.json"), {
                $schema: schemaUrl("Tenant"),
                metadata: { generation: 1 },
                spec: { name: id, description: "Tenant variables" },
            });
            write(join(tenant, "clients", "admin.json"), {
                $schema: schemaUrl("Client"),
                metadata: { generation: 1 },
                spec: {
                    clientId: `${id}-admin`,
                    secret: "variables-admin-secret",
                    roles: ["issuance:manage", "tenant:admin"],
                },
            });
            write(
                join(tenant, "webhook-endpoints", "hook.json"),
                webhook("hook", hook),
            );
        };
        tenantFolder(ownTenant, {
            url: "${EUDIPLO_VARIABLES_OWN__HOOK_URL}",
        });
        // A whole placeholder in a secret field is a secret reference.
        write(
            join(
                runtimeFolder,
                "config",
                ownTenant,
                "webhook-endpoints",
                "keyed.json",
            ),
            webhook("keyed", {
                url: "https://hooks.example.com/keyed",
                auth: {
                    type: "apiKey",
                    config: {
                        headerName: "x-api-key",
                        value: "${EUDIPLO_VARIABLES_OWN__HOOK_KEY}",
                    },
                },
            }),
        );
        // Secrets of the tenant, and an endpoint that names one of them.
        const secretFile = (id: string, source: Record<string, unknown>) =>
            write(
                join(
                    runtimeFolder,
                    "config",
                    ownTenant,
                    "secrets",
                    `${id}.json`,
                ),
                {
                    $schema: schemaUrl("Secret"),
                    metadata: { generation: 1 },
                    spec: {
                        id,
                        uses: ["WebhookEndpoint:auth.config.value"],
                        destinations: ["https://hooks.example.com"],
                        source,
                    },
                },
            );
        secretFile("stored-key", {
            type: "stored",
            value: "${EUDIPLO_VARIABLES_OWN__STORED_SECRET}",
        });
        secretFile("env-key", {
            type: "env",
            name: "EUDIPLO_VARIABLES_OWN__ENV_SECRET",
        });
        write(
            join(
                runtimeFolder,
                "config",
                ownTenant,
                "webhook-endpoints",
                "named.json",
            ),
            webhook("named", {
                url: "https://hooks.example.com/named",
                auth: {
                    type: "apiKey",
                    config: {
                        headerName: "x-api-key",
                        value: { secretRef: "stored-key" },
                    },
                },
            }),
        );
        // A secret field has no default: the tenant does not import.
        tenantFolder(defaultTenant, {
            url: "https://hooks.example.com/default",
            auth: {
                type: "apiKey",
                config: {
                    headerName: "x-api-key",
                    value: "${EUDIPLO_VARIABLES_DEFAULT__HOOK_KEY:fallback}",
                },
            },
        });
        // The same files, naming the other tenant's variable.
        tenantFolder(otherTenant, {
            url: "${EUDIPLO_VARIABLES_OWN__HOOK_URL}",
        });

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
        // As in production (bootstrap.ts): domain errors map to their status.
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

    const token = (tenant: string) =>
        request(app.getHttpServer())
            .post("/api/oauth2/token")
            .send({
                grant_type: "client_credentials",
                client_id: `${tenant}-admin`,
                client_secret: "variables-admin-secret",
            });

    it("imports a tenant folder whose files name its own variables", async () => {
        const issued = await token(ownTenant).expect(201);
        const response = await request(app.getHttpServer())
            .get("/issuer/webhook-endpoints/hook")
            .set("Authorization", `Bearer ${issued.body.access_token}`)
            .expect(200);
        expect(response.body.url).toBe(
            variables.EUDIPLO_VARIABLES_OWN__HOOK_URL,
        );
    });

    it("stores a whole placeholder in a secret field as a reference, never its value", async () => {
        const issued = await token(ownTenant).expect(201);
        const response = await request(app.getHttpServer())
            .get("/issuer/webhook-endpoints/keyed")
            .set("Authorization", `Bearer ${issued.body.access_token}`)
            .expect(200);
        expect(response.body.auth.config.value).toBe(
            "${env:EUDIPLO_VARIABLES_OWN__HOOK_KEY}",
        );
        expect(JSON.stringify(response.body)).not.toContain(
            variables.EUDIPLO_VARIABLES_OWN__HOOK_KEY,
        );
    });

    it("imports the secrets of a tenant folder before the endpoint that names one", async () => {
        const issued = await token(ownTenant).expect(201);
        const get = (path: string) =>
            request(app.getHttpServer())
                .get(path)
                .set("Authorization", `Bearer ${issued.body.access_token}`)
                .expect(200);

        const stored = await get("/secrets/stored-key");
        expect(stored.body).toMatchObject({
            source: { type: "stored" },
            destinations: ["https://hooks.example.com"],
            usedBy: [
                {
                    kind: "WebhookEndpoint",
                    id: "named",
                    description: "webhook endpoint 'named'",
                },
            ],
        });
        expect(JSON.stringify(stored.body)).not.toContain(
            variables.EUDIPLO_VARIABLES_OWN__STORED_SECRET,
        );
        // The whole placeholder was read once: the secret holds its value.
        const { TenantSecretService } = await import(
            "../../src/platform/secrets/tenant-secrets/tenant-secret.service.js"
        );
        expect(
            await app
                .get(TenantSecretService)
                .hasValue(
                    ownTenant,
                    "stored-key",
                    variables.EUDIPLO_VARIABLES_OWN__STORED_SECRET,
                ),
        ).toBe(true);

        // The folder manages the secret: the API does not change it.
        const refused = await request(app.getHttpServer())
            .delete("/secrets/env-key")
            .set("Authorization", `Bearer ${issued.body.access_token}`);
        expect(refused.status).toBe(409);
        expect(refused.body.message).toContain(
            "Secret 'env-key' is file-managed",
        );

        expect((await get("/secrets/env-key")).body.source).toEqual({
            type: "env",
            name: "EUDIPLO_VARIABLES_OWN__ENV_SECRET",
        });
        expect(
            (await get("/issuer/webhook-endpoints/named")).body.auth.config
                .value,
        ).toEqual({ secretRef: "stored-key" });
    });

    it("imports a client secret of an API bundle as a reference, not as its text", async () => {
        const issued = await token(ownTenant).expect(201);
        const auth = `Bearer ${issued.body.access_token}`;
        const placeholder = "${EUDIPLO_VARIABLES_OWN__BUNDLE_CLIENT_SECRET}";
        const bundle = documentsBundle(ownTenant, [
            {
                kind: "Client",
                id: "bundle-client",
                path: "clients/bundle-client.json",
                spec: {
                    clientId: "bundle-client",
                    secret: placeholder,
                    roles: ["issuance:offer"],
                },
            },
        ]);
        const plan = await request(app.getHttpServer())
            .post("/config-bundles/plan?mode=upsert")
            .set("Authorization", auth)
            .send(bundle)
            .expect(201);
        expect(plan.body.applicable).toBe(true);
        await request(app.getHttpServer())
            .post(
                `/config-bundles/import?mode=upsert&planFingerprint=${plan.body.planFingerprint}`,
            )
            .set("Authorization", auth)
            .send(bundle)
            .expect(201);
        const signIn = (secret: string) =>
            request(app.getHttpServer()).post("/api/oauth2/token").send({
                grant_type: "client_credentials",
                client_id: "bundle-client",
                client_secret: secret,
            });
        await signIn(
            variables.EUDIPLO_VARIABLES_OWN__BUNDLE_CLIENT_SECRET,
        ).expect(201);
        await signIn(placeholder).expect(401);
    });

    it("does not import a tenant folder with a default in a secret field", async () => {
        await token(defaultTenant).expect(401);
        await expect(
            app
                .get(ConfigFolderBundleService)
                .applyTenantFolder(defaultTenant, "upsert"),
        ).rejects.toMatchObject({
            message: expect.stringContaining(
                "${EUDIPLO_VARIABLES_DEFAULT__HOOK_KEY} in a secret field is read when it is used and has no default",
            ),
        });
    });

    it("does not import a tenant folder whose file names another tenant's variable", async () => {
        // As for any refused placeholder, the tenant's import fails, so
        // its client does not exist.
        await token(otherTenant).expect(401);
        await expect(
            app
                .get(ConfigFolderBundleService)
                .applyTenantFolder(otherTenant, "upsert"),
        ).rejects.toMatchObject({
            message: expect.stringContaining(
                "${EUDIPLO_VARIABLES_OWN__HOOK_URL} is not available to tenant 'variables-other'",
            ),
        });
    });

    it("refuses a variable without the EUDIPLO_ prefix, whatever it is called", async () => {
        const tenant = join(runtimeFolder, "config", otherTenant);
        write(
            join(tenant, "webhook-endpoints", "hook.json"),
            webhook("hook", { url: "${E2E_UNPREFIXED_URL}" }),
        );
        await expect(
            app
                .get(ConfigFolderBundleService)
                .applyTenantFolder(otherTenant, "upsert"),
        ).rejects.toMatchObject({
            message: expect.stringContaining(
                "Rename the variable, for example to EUDIPLO_VARIABLES_OTHER__E2E_UNPREFIXED_URL",
            ),
        });
    });

    it("refuses to create a tenant whose ID differs from an existing one only in '-' and '_'", async () => {
        const config = app.get(ConfigService);
        const bootstrap = await request(app.getHttpServer())
            .post("/api/oauth2/token")
            .send({
                grant_type: "client_credentials",
                client_id: config.getOrThrow<string>("AUTH_CLIENT_ID"),
                client_secret: config.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            })
            .expect(201);
        // variables_own maps to EUDIPLO_VARIABLES_OWN__, as variables-own does.
        const response = await request(app.getHttpServer())
            .post("/tenant")
            .set("Authorization", `Bearer ${bootstrap.body.access_token}`)
            .send({ id: "variables_own", name: "variables_own" })
            .expect(409);
        expect(JSON.stringify(response.body)).toContain(
            "maps to the same variable prefix as the tenant 'variables-own'",
        );
        const tenants = await request(app.getHttpServer())
            .get("/tenant")
            .set("Authorization", `Bearer ${bootstrap.body.access_token}`)
            .expect(200);
        expect(tenants.body.map((tenant: { id: string }) => tenant.id)).toEqual(
            expect.arrayContaining([ownTenant]),
        );
        expect(
            tenants.body.map((tenant: { id: string }) => tenant.id),
        ).not.toContain("variables_own");
        // The existing tenant keeps its variables.
        await app
            .get(ConfigFolderBundleService)
            .applyTenantFolder(ownTenant, "upsert");
    });
});
