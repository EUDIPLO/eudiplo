import "reflect-metadata";
import { join, resolve } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AllExceptionsFilter } from "../../src/all-exceptions.filter.js";
import { AppModule } from "../../src/app.module.js";
import { Role } from "../../src/auth/roles/role.enum.js";
import type { KeyChainImportDto } from "../../src/crypto/key/dto/key-chain-import.dto.js";
import type {
    ConfigBundle,
    ConfigImportPlan,
    ConfigResourceKind,
} from "../../src/platform/config-portability/config-resource.types.js";
import { createAppValidationPipe } from "../../src/shared/common/zod/zod-schema.util.js";
import {
    type BundleDocument,
    documentsBundle,
} from "../shared/config-bundle.js";
import { getTenantAdminToken, readConfig } from "../utils.js";

const fixtures = resolve(__dirname, "../fixtures/haip");

function presentationConfig(id: string, webhookEndpointId?: string) {
    return {
        id,
        description: `Presentation config ${id}`,
        allowUntrustedIssuers: true,
        ...(webhookEndpointId ? { webhookEndpointId } : {}),
        dcql_query: {
            credentials: [
                {
                    id: "pid",
                    format: "dc+sd-jwt",
                    meta: { vct_values: ["urn:eudi:pid:de:1"] },
                    claims: [{ path: ["given_name"] }],
                },
            ],
        },
    };
}

function webhookEndpoint(id: string) {
    return {
        id,
        name: `Endpoint ${id}`,
        url: "http://localhost:8790/events",
        auth: { type: "none" },
    };
}

/** A credential config with `overrides` on the PID fixture. */
function credentialConfig(id: string, overrides: Record<string, unknown>) {
    return {
        ...readConfig<Record<string, unknown>>(
            join(fixtures, "issuance/credentials/pid-no-key.json"),
        ),
        id,
        ...overrides,
    };
}

const presentationStep = (presentationConfigId: string) => ({
    iaeActions: [{ type: "openid4vp_presentation", presentationConfigId }],
});

const vpServer = (presentationConfigId: string, enabled = true) => ({
    id: "vp",
    type: "oid4vp",
    enabled,
    presentationConfigId,
});
const builtInServer = { id: "issuer-built-in", type: "built-in" };

const webhookDocument = (id: string): BundleDocument => ({
    kind: "WebhookEndpoint",
    id,
    path: `issuance/webhook-endpoints/${id}.json`,
    spec: webhookEndpoint(id),
});

/** `overrides` may clear a field with null, which leaving it out does not. */
const presentationDocument = (
    id: string,
    overrides: Record<string, unknown> = {},
): BundleDocument => ({
    kind: "PresentationConfig",
    id,
    path: `presentation/${id}.json`,
    spec: { ...presentationConfig(id), ...overrides },
});

const policyDocument = (
    requiredPresentationConfigId: string,
): BundleDocument => ({
    kind: "IssuancePolicy",
    id: "high",
    path: "issuance/policies/high.json",
    spec: {
        id: "high",
        oid: "1.3.6.1.4.1.99999.1",
        rules: { requiredPresentationConfigId },
    },
});

/** The plan item of the resource. */
const item = (result: ConfigImportPlan, kind: ConfigResourceKind, id: string) =>
    result.items.find((entry) => entry.kind === kind && entry.id === id);

async function createApp(): Promise<INestApplication<App>> {
    const moduleFixture = await Test.createTestingModule({
        imports: [AppModule],
    }).compile();
    const app = moduleFixture.createNestApplication<INestApplication<App>>();
    app.useGlobalPipes(createAppValidationPipe());
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    return app;
}

describe("deleting configuration that other configuration names", () => {
    let app: INestApplication<App>;

    /** Calls the API as a caller of `tenant` with `roles`. */
    async function caller(tenant: string, roles: Role[]) {
        const config = app.get(ConfigService);
        const auth = `Bearer ${await getTenantAdminToken(
            app,
            config.getOrThrow<string>("AUTH_CLIENT_ID"),
            config.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            tenant,
            roles,
        )}`;
        return withAuthorization(auth);
    }

    function withAuthorization(auth: string) {
        const send =
            (method: "get" | "post" | "patch" | "delete") =>
            (path: string, body?: object) =>
                request(app.getHttpServer())
                    [method](path)
                    .set("Authorization", auth)
                    .send(body);
        return {
            get: send("get"),
            post: send("post"),
            patch: send("patch"),
            delete: send("delete"),
        };
    }

    type Api = Awaited<ReturnType<typeof caller>>;

    /** A caller of the tenant of `admin` with only `roles`. */
    async function callerWith(admin: Api, clientId: string, roles: Role[]) {
        const created = await admin
            .post("/client", { clientId, roles })
            .expect(201);
        const token = await request(app.getHttpServer())
            .post("/api/oauth2/token")
            .send({
                grant_type: "client_credentials",
                client_id: clientId,
                client_secret: created.body.clientSecret,
            })
            .expect(201);
        return withAuthorization(`Bearer ${token.body.access_token}`);
    }

    async function plan(
        admin: Api,
        bundle: ConfigBundle,
        mode: "upsert" | "replace",
    ): Promise<ConfigImportPlan> {
        const response = await admin
            .post(`/config-bundles/plan?mode=${mode}`, bundle)
            .expect(201);
        return response.body;
    }

    const apply = (
        admin: Api,
        bundle: ConfigBundle,
        mode: "upsert" | "replace",
        { planFingerprint }: ConfigImportPlan,
    ) =>
        admin.post(
            `/config-bundles/import?mode=${mode}&confirmReplace=true&planFingerprint=${planFingerprint}`,
            bundle,
        );

    beforeAll(async () => {
        app = await createApp();
    });

    afterAll(async () => {
        await app?.close();
    });

    describe("DELETE /verifier/config/{id}", () => {
        let admin: Api;
        let verifier: Api;
        let oidcClientId: string;

        beforeAll(async () => {
            admin = await caller("delete-presentation-config", [
                Role.Issuances,
                Role.Presentations,
                Role.Keys,
                Role.Clients,
            ]);
            verifier = await callerWith(admin, "delete-pc-verifier", [
                Role.Presentations,
            ]);
            // Access signs the request of the offer below.
            for (const file of ["attestation", "access"])
                await admin
                    .post(
                        "/key-chain/import",
                        readConfig<KeyChainImportDto>(
                            join(fixtures, `key-chains/${file}.json`),
                        ),
                    )
                    .expect(201);
            for (const id of ["used", "free", "other"])
                await admin
                    .post("/verifier/config", presentationConfig(id))
                    .expect(201);
            const client = await admin
                .post("/verifier/oidc-clients", {
                    name: "Customer Portal",
                    redirectUris: ["https://rp.example.com/cb"],
                    scopes: [{ scope: "pid", presentationConfigId: "used" }],
                })
                .expect(201);
            oidcClientId = client.body.id;
            await admin
                .post("/issuer/config", {
                    authorizationServers: [
                        builtInServer,
                        // Disabled, but enabling it again needs the config.
                        vpServer("used", false),
                    ],
                })
                .expect(201);
            await admin
                .post(
                    "/issuer/credentials",
                    credentialConfig("step-card", presentationStep("used")),
                )
                .expect(201);
            await admin
                .post("/issuer/policies", {
                    id: "high",
                    description: "High assurance",
                    oid: "1.3.6.1.4.1.99999.1",
                    rules: { requiredPresentationConfigId: "used" },
                })
                .expect(201);
        });

        test("refuses with 409 and names every configuration", async () => {
            const response = await admin
                .delete("/verifier/config/used")
                .expect(409);

            // The members of PresentationConfigInUseDto.
            expect(response.body).toMatchObject({
                statusCode: 409,
                timestamp: expect.any(String),
                path: "/verifier/config/used",
                errorCode: "PRESENTATION_CONFIG_IN_USE",
            });
            expect(response.body.message).toBe(
                'Presentation config "used" is still used by 1 OpenID Connect client ("Customer Portal"), the issuance configuration (authorization servers), 1 credential config ("step-card") and 1 issuance policy ("high"). Remove these references before deleting the presentation config.',
            );
            expect(response.body.references).toHaveLength(4);
            expect(response.body.references).toEqual(
                expect.arrayContaining([
                    {
                        kind: "OidcClient",
                        id: oidcClientId,
                        description: "Customer Portal",
                    },
                    { kind: "IssuanceConfig" },
                    {
                        kind: "CredentialConfig",
                        id: "step-card",
                        description: "Personal ID",
                    },
                    {
                        kind: "IssuancePolicy",
                        id: "high",
                        description: "High assurance",
                    },
                ]),
            );
            await admin.get("/verifier/config/used").expect(200);
        });

        test("only counts issuance configuration for a caller who may not read it", async () => {
            const response = await verifier
                .delete("/verifier/config/used")
                .expect(409);

            expect(response.body.references).toEqual(
                expect.arrayContaining([
                    {
                        kind: "OidcClient",
                        id: oidcClientId,
                        description: "Customer Portal",
                    },
                    { kind: "IssuanceConfig" },
                    { kind: "CredentialConfig" },
                    { kind: "IssuancePolicy" },
                ]),
            );
            expect(response.body.message).toContain(
                "1 credential config (issuance:read shows which)",
            );
            expect(JSON.stringify(response.body)).not.toMatch(
                /step-card|Personal ID|"high"|High assurance/,
            );
        });

        test("deletes a config that no configuration names, also with a session", async () => {
            await admin
                .post("/verifier/offer", {
                    response_type: "uri",
                    requestId: "free",
                })
                .expect(201);

            await verifier.delete("/verifier/config/free").expect(204);
            await admin.get("/verifier/config/free").expect(404);
        });

        test("ignores configuration of other tenants", async () => {
            const other = await caller("delete-presentation-config-2", [
                Role.Presentations,
            ]);
            await other
                .post("/verifier/config", presentationConfig("used"))
                .expect(201);

            await other.delete("/verifier/config/used").expect(204);
        });

        test("deletes the config once the references are gone", async () => {
            await admin
                .delete(`/verifier/oidc-clients/${oidcClientId}`)
                .expect(204);
            await admin
                .post("/issuer/config", {
                    authorizationServers: [builtInServer, vpServer("other")],
                })
                .expect(201);
            await admin
                .patch(
                    "/issuer/credentials/step-card",
                    presentationStep("other"),
                )
                .expect(200);
            const remaining = await admin
                .delete("/verifier/config/used")
                .expect(409);
            expect(remaining.body.references).toEqual([
                {
                    kind: "IssuancePolicy",
                    id: "high",
                    description: "High assurance",
                },
            ]);

            // An earlier version of the policy still names it; not in force.
            await admin
                .patch("/issuer/policies/high", { rules: {} })
                .expect(200);

            await admin.delete("/verifier/config/used").expect(204);
        });

        test("answers 404 for an unknown config", async () => {
            await admin.delete("/verifier/config/missing").expect(404);
        });
    });

    describe("DELETE /issuer/webhook-endpoints/{id}", () => {
        let admin: Api;

        beforeAll(async () => {
            admin = await caller("delete-webhook-endpoint", [
                Role.Issuances,
                Role.Presentations,
                Role.Keys,
                Role.Clients,
            ]);
            await admin
                .post(
                    "/key-chain/import",
                    readConfig<KeyChainImportDto>(
                        join(fixtures, "key-chains/attestation.json"),
                    ),
                )
                .expect(201);
            for (const id of ["used", "offered"])
                await admin
                    .post("/issuer/webhook-endpoints", webhookEndpoint(id))
                    .expect(201);
            await admin
                .post("/verifier/config", presentationConfig("pid", "used"))
                .expect(201);
            await admin
                .post(
                    "/issuer/credentials",
                    credentialConfig("card", { webhookEndpointId: "used" }),
                )
                .expect(201);
            await admin
                .post("/issuer/config", {
                    authorizationServers: [builtInServer],
                })
                .expect(201);
        });

        test("refuses with 409 and names presentation and credential configs", async () => {
            const response = await admin
                .delete("/issuer/webhook-endpoints/used")
                .expect(409);

            // The members of WebhookEndpointInUseDto.
            expect(response.body).toMatchObject({
                statusCode: 409,
                timestamp: expect.any(String),
                path: "/issuer/webhook-endpoints/used",
                errorCode: "WEBHOOK_ENDPOINT_IN_USE",
            });
            expect(response.body.message).toBe(
                'Webhook endpoint "used" is still used by 1 presentation config ("pid") and 1 credential config ("card"). Remove these references before deleting the webhook endpoint.',
            );
            expect(response.body.references).toHaveLength(2);
            expect(response.body.references).toEqual(
                expect.arrayContaining([
                    {
                        kind: "PresentationConfig",
                        id: "pid",
                        description: "Presentation config pid",
                    },
                    {
                        kind: "CredentialConfig",
                        id: "card",
                        description: "Personal ID",
                    },
                ]),
            );
            await admin.get("/issuer/webhook-endpoints/used").expect(200);
        });

        test("still answers 403 when the caller does not manage a side that uses it", async () => {
            const verifier = await callerWith(admin, "delete-we-verifier", [
                Role.Presentations,
            ]);

            const response = await verifier
                .delete("/issuer/webhook-endpoints/used")
                .expect(403);

            expect(JSON.stringify(response.body)).not.toMatch(/"card"/);
        });

        test("ignores configuration of other tenants", async () => {
            const other = await caller("delete-webhook-endpoint-2", [
                Role.Issuances,
                Role.Presentations,
            ]);
            await other
                .post("/issuer/webhook-endpoints", webhookEndpoint("used"))
                .expect(201);

            await other.delete("/issuer/webhook-endpoints/used").expect(204);
            await admin.get("/issuer/webhook-endpoints/used").expect(200);
        });

        test("deletes an endpoint that only an offer names", async () => {
            await admin
                .post("/issuer/offer", {
                    response_type: "uri",
                    credentialConfigurationIds: ["card"],
                    flow: "pre_authorized_code",
                    webhookEndpointId: "offered",
                })
                .expect(201);

            await admin.delete("/issuer/webhook-endpoints/offered").expect(204);
        });

        test("deletes the endpoint once the references are gone", async () => {
            await admin
                .patch("/issuer/credentials/card", { webhookEndpointId: null })
                .expect(200);
            const remaining = await admin
                .delete("/issuer/webhook-endpoints/used")
                .expect(409);
            expect(remaining.body.references).toEqual([
                {
                    kind: "PresentationConfig",
                    id: "pid",
                    description: "Presentation config pid",
                },
            ]);

            await admin.delete("/verifier/config/pid").expect(204);
            await admin.delete("/issuer/webhook-endpoints/used").expect(204);
        });
    });

    describe("replace imports", () => {
        const tenant = "replace-delete-references";
        let admin: Api;

        const keptHook = webhookDocument("kept-hook");

        beforeAll(async () => {
            admin = await caller(tenant, [
                Role.Issuances,
                Role.Presentations,
                Role.Keys,
            ]);
            // The bundle source takes over these resources, so a replace
            // import without them deletes them.
            const takeOver = documentsBundle(tenant, [
                webhookDocument("hook"),
                keptHook,
                presentationDocument("dropped", {
                    webhookEndpointId: "hook",
                }),
                presentationDocument("kept"),
                policyDocument("dropped"),
            ]);
            const takeOverPlan = await plan(admin, takeOver, "upsert");
            expect(
                takeOverPlan.applicable,
                JSON.stringify(takeOverPlan.issues),
            ).toBe(true);
            await apply(admin, takeOver, "upsert", takeOverPlan).expect(201);
            // Outside any bundle.
            await admin
                .post("/verifier/oidc-clients", {
                    name: "Customer Portal",
                    redirectUris: ["https://rp.example.com/cb"],
                    scopes: [{ scope: "pid", presentationConfigId: "dropped" }],
                })
                .expect(201);
        });

        test("blocks deleting what surviving configuration names, also through a blocked delete", async () => {
            const bundle = documentsBundle(tenant, [
                keptHook,
                presentationDocument("kept"),
                policyDocument("dropped"),
            ]);

            const result = await plan(admin, bundle, "replace");

            expect(result.applicable).toBe(false);
            const dropped = item(result, "PresentationConfig", "dropped");
            expect(dropped?.action).toBe("blocked");
            expect(dropped?.issues).toEqual([
                {
                    severity: "error",
                    code: "PRESENTATION_CONFIG_IN_USE",
                    path: "/spec/id",
                    message:
                        'Presentation config "dropped" is left out of this import, so replace mode deletes it, but it is still used by 1 OpenID Connect client ("Customer Portal") and 1 issuance policy ("high"). Keep the presentation config in the bundle or folder, or remove these references.',
                    resource: { kind: "PresentationConfig", id: "dropped" },
                },
            ]);
            // The presentation config stays, so it keeps naming the endpoint.
            const endpoint = item(result, "WebhookEndpoint", "hook");
            expect(endpoint?.action).toBe("blocked");
            expect(endpoint?.issues).toEqual([
                {
                    severity: "error",
                    code: "WEBHOOK_ENDPOINT_IN_USE",
                    path: "/spec/id",
                    message:
                        'Webhook endpoint "hook" is left out of this import, so replace mode deletes it, but it is still used by 1 presentation config ("dropped"). Keep the webhook endpoint in the bundle or folder, or remove these references.',
                    resource: { kind: "WebhookEndpoint", id: "hook" },
                },
            ]);
            expect(result.issues).toEqual(
                expect.arrayContaining([
                    dropped?.issues[0],
                    endpoint?.issues[0],
                ]),
            );

            const applied = await apply(
                admin,
                bundle,
                "replace",
                result,
            ).expect(400);
            expect(applied.body.errorCode).toBe("CONFIG_APPLY_BLOCKED");
            await admin.get("/verifier/config/dropped").expect(200);
        });

        /** Removes the client that names "dropped" outside any bundle. */
        async function deleteOidcClients() {
            const clients = await admin
                .get("/verifier/oidc-clients")
                .expect(200);
            for (const client of clients.body)
                await admin
                    .delete(`/verifier/oidc-clients/${client.id}`)
                    .expect(204);
        }

        test("reads the documents of the import with their new content", async () => {
            await deleteOidcClients();

            const result = await plan(
                admin,
                documentsBundle(tenant, [
                    // The rewritten policy no longer names "dropped"; the
                    // rewritten "kept" now names the endpoint.
                    keptHook,
                    presentationDocument("kept", {
                        webhookEndpointId: "hook",
                    }),
                    policyDocument("kept"),
                ]),
                "replace",
            );

            expect(item(result, "PresentationConfig", "dropped")).toMatchObject(
                { action: "delete", issues: [] },
            );
            expect(item(result, "WebhookEndpoint", "hook")?.issues).toEqual([
                expect.objectContaining({
                    code: "WEBHOOK_ENDPOINT_IN_USE",
                    message: expect.stringContaining(
                        'still used by 1 presentation config ("kept").',
                    ),
                }),
            ]);
        });

        test("deletes resources together with the configuration that names them", async () => {
            await deleteOidcClients();
            const bundle = documentsBundle(tenant, [
                keptHook,
                presentationDocument("kept"),
            ]);

            // Deletes "dropped", the endpoint it names and the policy that
            // names it.
            const result = await plan(admin, bundle, "replace");

            expect(result.applicable, JSON.stringify(result.issues)).toBe(true);
            await apply(admin, bundle, "replace", result).expect(201);
            await admin.get("/verifier/config/dropped").expect(404);
            await admin.get("/issuer/webhook-endpoints/hook").expect(404);
            await admin.get("/issuer/policies/high").expect(404);
            await admin.get("/verifier/config/kept").expect(200);
        });

        test("counts a reference that a document leaves out, which the import keeps", async () => {
            const tenant = "replace-omitted-references";
            const admin = await caller(tenant, [
                Role.Issuances,
                Role.Presentations,
                Role.Keys,
            ]);
            await admin
                .post(
                    "/key-chain/import",
                    readConfig<KeyChainImportDto>(
                        join(fixtures, "key-chains/attestation.json"),
                    ),
                )
                .expect(201);
            const card = (
                overrides: Record<string, unknown>,
            ): BundleDocument => ({
                kind: "CredentialConfig",
                id: "card",
                path: "issuance/credentials/card.json",
                spec: credentialConfig("card", overrides),
            });
            const takeOver = documentsBundle(tenant, [
                webhookDocument("hook"),
                presentationDocument("result", { webhookEndpointId: "hook" }),
                presentationDocument("step"),
                card({
                    webhookEndpointId: "hook",
                    ...presentationStep("step"),
                }),
            ]);
            await apply(
                admin,
                takeOver,
                "upsert",
                await plan(admin, takeOver, "upsert"),
            ).expect(201);

            const omitted = await plan(
                admin,
                documentsBundle(tenant, [
                    presentationDocument("result"),
                    card({}),
                ]),
                "replace",
            );

            expect(omitted.applicable).toBe(false);
            expect(item(omitted, "WebhookEndpoint", "hook")).toMatchObject({
                action: "blocked",
                issues: [
                    {
                        code: "WEBHOOK_ENDPOINT_IN_USE",
                        message: expect.stringContaining(
                            'still used by 1 presentation config ("result") and 1 credential config ("card").',
                        ),
                    },
                ],
            });
            expect(item(omitted, "PresentationConfig", "step")).toMatchObject({
                action: "blocked",
                issues: [
                    {
                        code: "PRESENTATION_CONFIG_IN_USE",
                        message: expect.stringContaining(
                            'still used by 1 credential config ("card").',
                        ),
                    },
                ],
            });

            // Null clears the stored value, so nothing names them any more.
            const cleared = documentsBundle(tenant, [
                presentationDocument("result", { webhookEndpointId: null }),
                card({ webhookEndpointId: null, iaeActions: null }),
            ]);
            const result = await plan(admin, cleared, "replace");
            expect(result.applicable, JSON.stringify(result.issues)).toBe(true);
            await apply(admin, cleared, "replace", result).expect(201);
            await admin.get("/issuer/webhook-endpoints/hook").expect(404);
            await admin.get("/verifier/config/step").expect(404);
            const stored = await admin
                .get("/issuer/credentials/card")
                .expect(200);
            expect(stored.body.webhookEndpointId ?? null).toBeNull();
            expect(stored.body.iaeActions ?? null).toBeNull();
        });

        test("counts the oid4vp authorization server of an issuance configuration document", async () => {
            const tenant = "replace-issuance-config";
            const admin = await caller(tenant, [
                Role.Issuances,
                Role.Presentations,
                Role.Keys,
            ]);
            const issuance = (
                presentationConfigId: string,
            ): BundleDocument => ({
                kind: "IssuanceConfig",
                id: "issuance",
                path: "issuance/issuance.json",
                spec: {
                    authorizationServers: [
                        builtInServer,
                        vpServer(presentationConfigId),
                    ],
                    display: [],
                },
            });
            const takeOver = documentsBundle(tenant, [
                presentationDocument("dropped"),
                presentationDocument("kept"),
                issuance("dropped"),
            ]);
            const takeOverPlan = await plan(admin, takeOver, "upsert");
            expect(
                takeOverPlan.applicable,
                JSON.stringify(takeOverPlan.issues),
            ).toBe(true);
            await apply(admin, takeOver, "upsert", takeOverPlan).expect(201);

            const named = await plan(
                admin,
                documentsBundle(tenant, [
                    presentationDocument("kept"),
                    issuance("dropped"),
                ]),
                "replace",
            );

            expect(named.applicable).toBe(false);
            expect(item(named, "PresentationConfig", "dropped")).toMatchObject({
                action: "blocked",
                issues: [
                    {
                        code: "PRESENTATION_CONFIG_IN_USE",
                        message: expect.stringContaining(
                            "still used by the issuance configuration (authorization servers).",
                        ),
                    },
                ],
            });

            // The rewritten document replaces the stored reference, which
            // carries no ID.
            const rewritten = await plan(
                admin,
                documentsBundle(tenant, [
                    presentationDocument("kept"),
                    issuance("kept"),
                ]),
                "replace",
            );

            expect(
                item(rewritten, "PresentationConfig", "dropped"),
            ).toMatchObject({ action: "delete", issues: [] });
            expect(rewritten.applicable, JSON.stringify(rewritten.issues)).toBe(
                true,
            );
        });

        test("blocks deleting the presentation config of a policy whose delete is blocked", async () => {
            const tenant = "replace-blocked-policy";
            const admin = await caller(tenant, [
                Role.Issuances,
                Role.Presentations,
                Role.Keys,
            ]);
            await admin
                .post(
                    "/key-chain/import",
                    readConfig<KeyChainImportDto>(
                        join(fixtures, "key-chains/attestation.json"),
                    ),
                )
                .expect(201);
            const takeOver = documentsBundle(tenant, [
                presentationDocument("required"),
                policyDocument("required"),
            ]);
            await apply(
                admin,
                takeOver,
                "upsert",
                await plan(admin, takeOver, "upsert"),
            ).expect(201);
            // Outside any bundle, it keeps the policy in use.
            await admin
                .post(
                    "/issuer/credentials",
                    credentialConfig("card", {
                        policyId: "high",
                        ...presentationStep("required"),
                    }),
                )
                .expect(201);

            const result = await plan(
                admin,
                documentsBundle(tenant, [presentationDocument("other")]),
                "replace",
            );

            expect(item(result, "IssuancePolicy", "high")).toMatchObject({
                action: "blocked",
                issues: [{ code: "ISSUANCE_POLICY_VIOLATION" }],
            });
            expect(
                item(result, "PresentationConfig", "required"),
            ).toMatchObject({
                action: "blocked",
                issues: [
                    {
                        code: "PRESENTATION_CONFIG_IN_USE",
                        message: expect.stringContaining(
                            'still used by 1 credential config ("card") and 1 issuance policy ("high").',
                        ),
                    },
                ],
            });
        });
    });
});
