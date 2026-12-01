import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConfigFolderBundleService } from "../../src/platform/config-portability/config-folder-bundle.service.js";
import { documentsBundle } from "../shared/config-bundle.js";

/**
 * Without a secret policy, the `${VAR}` placeholders of tenant folder files
 * may name only `PUBLIC_URL`: a variable of the operator, set or not, fails
 * the import of its tenant, and other tenants continue. The policy is turned
 * off with an empty SECRET_POLICY_FILE, so that the secret-policy.json in
 * CONFIG_FOLDER, which would allow the variable, is not read.
 */
describe("Tenant folder placeholders without a secret policy", () => {
    let app: INestApplication;
    let runtimeFolder: string;
    const publicTenant = "placeholders-public-url";
    const refusedTenant = "placeholders-operator-variable";
    const keys = [
        "CONFIG_FOLDER",
        "CONFIG_IMPORT_MODE",
        "FOLDER",
        "SECRET_POLICY_FILE",
        "E2E_X",
    ];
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

        writeFileSync(
            join(runtimeFolder, "config", "secret-policy.json"),
            JSON.stringify({ templates: { tenant: ["E2E_X"] } }),
        );

        // Set, so that only the rule refuses it.
        process.env.E2E_X = "https://hooks.example.com/operator";
        process.env.SECRET_POLICY_FILE = "";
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
                "webhook-endpoints/hook.json: ${E2E_X} is not available to tenants",
            ),
        });
    });

    it("does not load a tenant kms.json that names a variable of the operator, and shows no value", async () => {
        const file = join(runtimeFolder, "config", publicTenant, "kms.json");
        // Written after the startup import, as the operator would.
        writeFileSync(
            file,
            JSON.stringify({
                providers: [
                    {
                        id: "vault",
                        type: "vault",
                        vaultUrl: "https://vault.example.com",
                        vaultToken: "${E2E_X}",
                    },
                ],
            }),
        );
        try {
            const issued = await token(publicTenant).expect(201);
            const response = await request(app.getHttpServer())
                .get("/key-chain/providers/config")
                .set("Authorization", `Bearer ${issued.body.access_token}`)
                .expect(400);
            expect(JSON.stringify(response.body)).toContain(
                "${E2E_X} is not available to tenants",
            );
            expect(JSON.stringify(response.body)).not.toContain(
                process.env.E2E_X,
            );
        } finally {
            rmSync(file);
        }
    });

    it("blocks an export with a secret reference sent back to the API while no secret policy is set", async () => {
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
        const exported = await request(app.getHttpServer())
            .get("/config-bundles/resources/WebhookEndpoint/keyed/document")
            .set("Authorization", auth)
            .expect(200);
        const reference = exported.body.spec.auth.config.value;
        expect(reference).toBe(
            "${env:PLACEHOLDERS_PUBLIC_URL__WEBHOOKENDPOINT_KEYED_AUTH_CONFIG_VALUE}",
        );

        const plan = await request(app.getHttpServer())
            .post("/config-bundles/plan")
            .set("Authorization", auth)
            .send(
                documentsBundle(publicTenant, [
                    {
                        kind: "WebhookEndpoint",
                        id: "keyed",
                        path: "webhook-endpoints/keyed.json",
                        spec: exported.body.spec,
                        generation: exported.body.metadata.generation,
                    },
                ]),
            )
            .expect(201);
        // Stored as it is, the text of the reference would become the key.
        expect(plan.body.applicable).toBe(false);
        expect(plan.body.items[0].issues).toEqual([
            expect.objectContaining({
                code: "SECRET_REFERENCE_WITHOUT_POLICY",
                path: "/spec/auth/config/value",
                message:
                    "The env secret reference at /spec/auth/config/value is read only under a secret policy (SECRET_POLICY_FILE, or secret-policy.json in CONFIG_FOLDER). Set a secret policy that grants it, or replace it with the value.",
            }),
        ]);
        expect(JSON.stringify(plan.body)).not.toContain("literal-api-key");
        // Nor the text of the reference, which might have been a literal.
        expect(JSON.stringify(plan.body.issues)).not.toContain(reference);
    });
});
