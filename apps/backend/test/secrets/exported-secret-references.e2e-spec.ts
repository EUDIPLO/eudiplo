import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { documentsBundle } from "../shared/config-bundle.js";

/**
 * Exports name secrets as references in the tenant's own namespace,
 * `${env:<TENANT>__…}`, which one grant of the secret policy covers. A
 * stored reference is exported as written.
 */
describe("Secret references written by exports", () => {
    let app: INestApplication;
    let runtimeFolder: string;
    let auth: string;
    const tenant = "exports-rt";
    const prefix = "EXPORTS_RT__";
    const adminSecret = "exports-admin-secret";
    const literals = {
        hook: "literal-hook-key",
        kms: "literal-vault-token",
        upstream: "literal-upstream-secret",
    };
    const keys = [
        "CONFIG_FOLDER",
        "CONFIG_IMPORT_MODE",
        "FOLDER",
        "SECRET_POLICY_FILE",
        "E2E_EXPORTS_HOOK",
    ];
    const before = Object.fromEntries(
        keys.map((key) => [key, process.env[key]]),
    );
    const exportedVariables = new Set<string>();
    const http = () => app.getHttpServer();

    const write = (path: string, document: unknown) => {
        mkdirSync(join(path, ".."), { recursive: true });
        writeFileSync(path, JSON.stringify(document));
    };

    beforeAll(async () => {
        runtimeFolder = mkdtempSync(join(tmpdir(), "eudiplo-exported-refs-"));
        const root = join(runtimeFolder, "config", tenant);
        write(join(root, "info.json"), {
            $schema: schemaUrl("Tenant"),
            metadata: { generation: 1 },
            spec: { name: tenant, description: "Exported references" },
        });
        write(join(root, "clients", "admin.json"), {
            $schema: schemaUrl("Client"),
            metadata: { generation: 1 },
            spec: {
                clientId: `${tenant}-admin`,
                secret: adminSecret,
                roles: ["tenant:admin"],
            },
        });
        const policyFile = join(runtimeFolder, "secret-policy.json");
        write(policyFile, {
            tenants: { [tenant]: { env: [`${prefix}*`, "E2E_EXPORTS_*"] } },
        });
        process.env.E2E_EXPORTS_HOOK = "value-of-the-stored-reference";
        Object.assign(process.env, {
            CONFIG_FOLDER: join(runtimeFolder, "config"),
            CONFIG_IMPORT_MODE: "create",
            FOLDER: runtimeFolder,
            SECRET_POLICY_FILE: policyFile,
        });
        const { AppModule } = await import("../../src/app.module.js");
        const moduleFixture = await Test.createTestingModule({
            imports: [AppModule],
        }).compile();
        app = moduleFixture.createNestApplication();
        await app.init();
        const issued = await request(http())
            .post("/api/oauth2/token")
            .send({
                grant_type: "client_credentials",
                client_id: `${tenant}-admin`,
                client_secret: adminSecret,
            })
            .expect(201);
        auth = `Bearer ${issued.body.access_token}`;
    }, 60_000);

    afterAll(async () => {
        await app?.close();
        rmSync(runtimeFolder, { recursive: true, force: true });
        for (const key of [...keys, ...exportedVariables]) {
            if (before[key] === undefined) delete process.env[key];
            else process.env[key] = before[key];
        }
    });

    const webhook = (id: string, value: string) => ({
        id,
        name: id,
        url: `https://hooks.example.com/${id}`,
        auth: { type: "apiKey", config: { headerName: "X-Key", value } },
    });
    const exportBundle = async () =>
        (
            await request(http())
                .get("/config-bundles/export")
                .set("Authorization", auth)
                .expect(200)
        ).body;
    const documentOf = (bundle: any, kind: string, id?: string) =>
        bundle.documents.find(
            (document: any) =>
                String(document.$schema).includes(`/${kind}`) &&
                (id === undefined ||
                    (document.spec.id ?? document.spec.clientId) === id),
        );

    it("writes a stored reference as it is, with no requirement", async () => {
        await request(http())
            .post("/issuer/webhook-endpoints")
            .set("Authorization", auth)
            .send(webhook("stored-ref", "${env:E2E_EXPORTS_HOOK}"))
            .expect(201);
        const bundle = await exportBundle();
        expect(
            documentOf(bundle, "WebhookEndpoint", "stored-ref").spec.auth.config
                .value,
        ).toBe("${env:E2E_EXPORTS_HOOK}");
        expect(
            bundle.manifest.requirements.filter(
                (requirement: any) => requirement.resource.id === "stored-ref",
            ),
        ).toEqual([]);
        expect(JSON.stringify(bundle)).not.toContain(
            "value-of-the-stored-reference",
        );
    });

    it("round-trips literal webhook, KMS and upstream secrets through references", async () => {
        await request(http())
            .post("/issuer/webhook-endpoints")
            .set("Authorization", auth)
            .send(webhook("literal", literals.hook))
            .expect(201);
        await request(http())
            .put("/key-chain/providers/config")
            .set("Authorization", auth)
            .send({
                providers: [
                    { id: "db", type: "db" },
                    {
                        id: "tenant-vault",
                        type: "vault",
                        vaultUrl: "https://vault.example.com",
                        vaultToken: literals.kms,
                    },
                ],
            })
            .expect(200);
        const current = await request(http())
            .get("/issuer/config")
            .set("Authorization", auth)
            .expect(200);
        await request(http())
            .post("/issuer/config")
            .set("Authorization", auth)
            .send({
                ...current.body,
                authorizationServers: [
                    {
                        id: "chained-auth",
                        type: "chained",
                        enabled: true,
                        upstream: {
                            issuer: "https://idp.example",
                            clientId: "eudiplo",
                            clientSecret: literals.upstream,
                            scopes: ["openid"],
                        },
                        requireDPoP: false,
                    },
                ],
            })
            .expect(201);

        const bundle = await exportBundle();
        expect(JSON.stringify(bundle)).not.toMatch(/literal-/);
        const references = {
            hook: documentOf(bundle, "WebhookEndpoint", "literal").spec.auth
                .config.value,
            kms: documentOf(bundle, "KmsConfig").spec.providers.find(
                (provider: any) => provider.id === "tenant-vault",
            ).vaultToken,
            upstream: documentOf(bundle, "IssuanceConfig").spec
                .authorizationServers[0].upstream.clientSecret,
        };
        expect(references).toEqual({
            hook: `\${env:${prefix}WEBHOOKENDPOINT_LITERAL_AUTH_CONFIG_VALUE}`,
            kms: `\${env:${prefix}KMSCONFIG_KMS_PROVIDERS_1_VAULTTOKEN}`,
            upstream: `\${env:${prefix}ISSUANCECONFIG_ISSUANCE_AUTHORIZATIONSERVERS_0_UPSTREAM_CLIENTSECRET}`,
        });
        // The operator sets the variables the export names.
        for (const [name, reference] of Object.entries(references)) {
            const variable = /^\$\{env:(\w+)\}$/.exec(reference)![1];
            exportedVariables.add(variable);
            process.env[variable] = literals[name as keyof typeof literals];
        }
        // And the admin client's, which plans unchanged while it holds the
        // secret the client has.
        const client = `${prefix}CLIENT_EXPORTS_RT_ADMIN_SECRET`;
        expect(documentOf(bundle, "Client").spec.secret).toBe(
            `\${env:${client}}`,
        );
        exportedVariables.add(client);
        process.env[client] = adminSecret;

        const plan = await request(http())
            .post("/config-bundles/plan")
            .set("Authorization", auth)
            .send(bundle)
            .expect(201);
        expect(plan.body.issues).toEqual([]);
        expect(plan.body.applicable).toBe(true);
        expect(JSON.stringify(plan.body)).not.toMatch(/literal-/);
        await request(http())
            .post("/config-bundles/import")
            .query({ planFingerprint: plan.body.planFingerprint })
            .set("Authorization", auth)
            .send(bundle)
            .expect(201);

        // The resources store the references now and export them as written.
        const again = await exportBundle();
        expect({
            hook: documentOf(again, "WebhookEndpoint", "literal").spec.auth
                .config.value,
            kms: documentOf(again, "KmsConfig").spec.providers.find(
                (provider: any) => provider.id === "tenant-vault",
            ).vaultToken,
            upstream: documentOf(again, "IssuanceConfig").spec
                .authorizationServers[0].upstream.clientSecret,
        }).toEqual(references);
        expect(
            again.manifest.requirements.filter(
                (requirement: any) => requirement.code === "SECRET_REQUIRED",
            ),
        ).toEqual([]);
    });

    it("skips an existing client in create mode without reading its refused reference", async () => {
        const plan = await request(http())
            .post("/config-bundles/plan")
            .query({ mode: "create" })
            .set("Authorization", auth)
            .send(
                documentsBundle(tenant, [
                    {
                        kind: "Client",
                        id: `${tenant}-admin`,
                        path: `clients/${tenant}-admin.json`,
                        spec: {
                            clientId: `${tenant}-admin`,
                            secret: "${env:E2E_NOT_GRANTED_SECRET}",
                            roles: ["tenant:admin"],
                        },
                    },
                ]),
            )
            .expect(201);
        expect(plan.body.applicable).toBe(true);
        expect(plan.body.items).toEqual([
            expect.objectContaining({ action: "skip" }),
        ]);
        expect(JSON.stringify(plan.body)).not.toContain(
            "SECRET_REFERENCE_REFUSED",
        );
    });
});
