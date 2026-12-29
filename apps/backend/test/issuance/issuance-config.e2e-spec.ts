import { resolve } from "node:path";
import { INestApplication } from "@nestjs/common";
import { getRepositoryToken } from "@nestjs/typeorm";
import request from "supertest";
import { App } from "supertest/types";
import { Agent, setGlobalDispatcher } from "undici";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { AttributeProviderService } from "../../src/issuer/configuration/attribute-provider/attribute-provider.service.js";
import { ATTRIBUTE_PROVIDER_REPOSITORY } from "../../src/issuer/configuration/attribute-provider/ports/attribute-provider.repository.js";
import { CREDENTIAL_CONFIGURATION_REPOSITORY } from "../../src/issuer/configuration/credentials/ports/credential-configuration.repository.js";
import { IssuanceDto } from "../../src/issuer/configuration/issuance/dto/issuance.dto.js";
import { IssuanceService } from "../../src/issuer/configuration/issuance/issuance.service.js";
import { WEBHOOK_ENDPOINT_REPOSITORY } from "../../src/issuer/configuration/webhook-endpoint/ports/webhook-endpoint.repository.js";
import { WebhookEndpointService } from "../../src/issuer/configuration/webhook-endpoint/webhook-endpoint.service.js";
import { PresentationConfig } from "../../src/verifier/presentations/entities/presentation-config.entity.js";
import {
    IssuanceTestContext,
    readConfig,
    setupIssuanceTestApp,
} from "../utils.js";

setGlobalDispatcher(
    new Agent({
        connect: {
            rejectUnauthorized: false,
        },
    }),
);

describe("Issuance - Configuration", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let ctx: IssuanceTestContext;

    beforeAll(async () => {
        ctx = await setupIssuanceTestApp({ exceptionFilter: true });
        app = ctx.app;
        authToken = ctx.authToken;
    });

    afterAll(async () => {
        await app?.close();
    });

    const chainedAuthorizationServer = {
        id: "chained-auth",
        type: "chained",
        enabled: true,
        upstream: {
            issuer: "https://auth.example.com/realms/test",
            clientId: "test-client",
            clientSecret: "test-secret",
        },
    };

    async function ensureBaselineConfig() {
        await request(app.getHttpServer())
            .post("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                batchSize: 1,
                authorizationServers: [chainedAuthorizationServer],
            })
            .expect(201);
    }

    test("get should create a default issuance config when none exists", async () => {
        const res = await request(app.getHttpServer())
            .get("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);

        expect(res.body.authorizationServers).toBeDefined();
        expect(res.body.authorizationServers).toHaveLength(1);
        expect(res.body.authorizationServers[0]).toMatchObject({
            type: "built-in",
        });
    });

    test("partial update should preserve existing config values", async () => {
        // Step 1: Ensure a valid baseline configuration exists
        await ensureBaselineConfig();

        // Step 2: Get the current configuration
        const initialRes = await request(app.getHttpServer())
            .get("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);

        const initialConfig = initialRes.body;
        expect(initialConfig.dPopRequired).toBeDefined();
        expect(initialConfig.display).toBeDefined();

        // Step 3: Update only one field (batchSize), leaving others undefined
        const partialUpdate: Partial<IssuanceDto> = {
            batchSize: 5,
        };

        await request(app.getHttpServer())
            .post("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send(partialUpdate)
            .expect(201);

        // Step 4: Verify that other fields were preserved
        const updatedRes = await request(app.getHttpServer())
            .get("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);

        const updatedConfig = updatedRes.body;

        // The updated field should have the new value
        expect(updatedConfig.batchSize).toBe(5);

        // Existing fields should be preserved (not overwritten with null/undefined)
        expect(updatedConfig.dPopRequired).toBe(initialConfig.dPopRequired);
        expect(updatedConfig.display).toEqual(initialConfig.display);
    });

    test("null authorizationServers should be rejected", async () => {
        // Step 1: Set up a configuration with a chained authorization server
        const setupConfig: Partial<IssuanceDto> = {
            batchSize: 10,
            authorizationServers: [chainedAuthorizationServer],
        };

        await request(app.getHttpServer())
            .post("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send(setupConfig)
            .expect(201);

        // Verify authorizationServers is set
        const setupRes = await request(app.getHttpServer())
            .get("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);

        expect(setupRes.body.authorizationServers).toBeDefined();
        expect(setupRes.body.authorizationServers).toHaveLength(1);
        expect(setupRes.body.authorizationServers[0].type).toBe("chained");

        // Step 2: Send an update with authorizationServers explicitly set to null
        const updateWithNull = {
            batchSize: 5,
            authorizationServers: null,
        };

        await request(app.getHttpServer())
            .post("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send(updateWithNull)
            .expect(400);
    });

    test("authorizationServers config should not be lost on partial update", async () => {
        // Step 1: Set up a configuration with authorizationServers
        const configWithChainedAs: Partial<IssuanceDto> = {
            batchSize: 1,
            authorizationServers: [chainedAuthorizationServer],
        };

        await request(app.getHttpServer())
            .post("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send(configWithChainedAs)
            .expect(201);

        // Verify authorizationServers is set
        const afterSetup = await request(app.getHttpServer())
            .get("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);

        expect(afterSetup.body.authorizationServers).toBeDefined();
        expect(afterSetup.body.authorizationServers).toHaveLength(1);
        expect(afterSetup.body.authorizationServers[0].type).toBe("chained");

        // Step 2: Update a different field, not mentioning authorizationServers at all
        const partialUpdate: Partial<IssuanceDto> = {
            batchSize: 2,
        };

        await request(app.getHttpServer())
            .post("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send(partialUpdate)
            .expect(201);

        // Step 3: Verify authorizationServers is still present
        const finalRes = await request(app.getHttpServer())
            .get("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);

        expect(finalRes.body.batchSize).toBe(2);
        expect(finalRes.body.authorizationServers).toBeDefined();
        expect(finalRes.body.authorizationServers[0].enabled).toBe(true);
        expect(finalRes.body.authorizationServers[0].upstream.issuer).toBe(
            "https://auth.example.com/realms/test",
        );
    });

    test("should reject creating or updating config when no authorization servers are configured", async () => {
        await request(app.getHttpServer())
            .post("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                batchSize: 5,
                authorizationServers: [],
            })
            .expect(400);
    });

    test("external authorization servers should accept explicit session binding config", async () => {
        await request(app.getHttpServer())
            .post("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                batchSize: 2,
                authorizationServers: [
                    {
                        type: "external",
                        id: "issuer-external",
                        issuer: "https://auth.example.com",
                        sessionBinding: {
                            method: "access_token_claim",
                            claim: "issuer_state",
                        },
                    },
                ],
            })
            .expect(201)
            .expect((res) => {
                expect(res.body.authorizationServers[0]).toMatchObject({
                    type: "external",
                    id: "issuer-external",
                    issuer: "https://auth.example.com",
                    sessionBinding: {
                        method: "access_token_claim",
                        claim: "issuer_state",
                    },
                });
            });
    });
    describe("request bodies are validated like configuration import", () => {
        test("a GET response can be sent back as it is", async () => {
            await ensureBaselineConfig();
            const current = await request(app.getHttpServer())
                .get("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            // tenantId, createdAt, updatedAt and nulls of unset fields included.
            expect(current.body.tenantId).toBeDefined();

            await request(app.getHttpServer())
                .post("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({ ...current.body, batchSize: 3 })
                .expect(201);

            const updated = await request(app.getHttpServer())
                .get("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            expect(updated.body.batchSize).toBe(3);
            expect(updated.body.authorizationServers).toEqual(
                current.body.authorizationServers,
            );
        });

        test("unknown or misspelled fields are rejected and nothing is stored", async () => {
            await ensureBaselineConfig();
            const res = await request(app.getHttpServer())
                .post("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({ batchSize: 4, dpopRequired: true })
                .expect(400);
            expect(res.body.errors).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({ code: "unrecognized_keys" }),
                ]),
            );

            const stored = await request(app.getHttpServer())
                .get("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            expect(stored.body.batchSize).toBe(1);
        });

        test("null clears an optional setting", async () => {
            await ensureBaselineConfig();
            for (const txCodeMaxAttempts of [5, null]) {
                await request(app.getHttpServer())
                    .post("/issuer/config")
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .send({ txCodeMaxAttempts })
                    .expect(201);
            }
            const stored = await request(app.getHttpServer())
                .get("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            expect(stored.body.txCodeMaxAttempts).toBeNull();
        });

        test("credential configurations reject misspelled fields and accept a GET response", async () => {
            const configs = await request(app.getHttpServer())
                .get("/issuer/credentials")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            const existing = await request(app.getHttpServer())
                .get(`/issuer/credentials/${configs.body[0].id}`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);

            // A copy of a GET response is accepted: the tenant fields are dropped.
            await request(app.getHttpServer())
                .post("/issuer/credentials")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({ ...existing.body, id: "validated-copy" })
                .expect(201);

            const typo = await request(app.getHttpServer())
                .post("/issuer/credentials")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    ...existing.body,
                    id: "validated-typo",
                    statusManagment: true,
                })
                .expect(400);
            expect(JSON.stringify(typo.body.errors)).toContain(
                "statusManagment",
            );

            await request(app.getHttpServer())
                .patch("/issuer/credentials/validated-copy")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({ descripton: "typo" })
                .expect(400);
            await request(app.getHttpServer())
                .patch("/issuer/credentials/validated-copy")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({ description: "patched" })
                .expect(200);
        });
    });

    describe("creates refuse a taken ID", () => {
        const api = () => request(app.getHttpServer());

        test("a credential configuration keeps its stored version", async () => {
            const existing = await api()
                .get("/issuer/credentials/citizen")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);

            const res = await api()
                .post("/issuer/credentials")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({ ...existing.body, description: "Replacement" })
                .expect(409);
            expect(res.body.message).toBe(
                "Credential configuration 'citizen' already exists. Choose another ID, or update the existing one.",
            );

            const stored = await api()
                .get("/issuer/credentials/citizen")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            expect(stored.body.description).toBe(existing.body.description);
        });

        test("a presentation configuration keeps its stored version", async () => {
            const existing = await api()
                .get("/verifier/config/pid")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);

            const res = await api()
                .post("/verifier/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    ...readConfig<Record<string, unknown>>(
                        resolve(
                            __dirname,
                            "../fixtures/haip/presentation/pid.json",
                        ),
                    ),
                    description: "Replacement",
                })
                .expect(409);
            expect(res.body.message).toBe(
                "Presentation configuration 'pid' already exists. Choose another ID, or update the existing one.",
            );

            const stored = await api()
                .get("/verifier/config/pid")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            expect(stored.body.description).toBe(existing.body.description);
            expect(stored.body.description).not.toBe("Replacement");
        });

        test.each([
            ["/issuer/webhook-endpoints", "Webhook endpoint"],
            ["/issuer/attribute-providers", "Attribute provider"],
        ])("%s keeps its stored version", async (path, resource) => {
            const body = {
                id: "taken-id",
                name: "Original",
                url: "https://endpoint.example.com/hook",
                auth: { type: "none" },
            };
            await api()
                .post(path)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send(body)
                .expect(201);

            const res = await api()
                .post(path)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({ ...body, name: "Replacement" })
                .expect(409);
            expect(res.body.message).toBe(
                `${resource} 'taken-id' already exists. Choose another ID, or update the existing one.`,
            );

            const stored = await api()
                .get(`${path}/taken-id`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            expect(stored.body.name).toBe("Original");
        });

        /**
         * Sends two creates of the same new ID at once, with the services'
         * early ID check answering "free" to both, as when both requests
         * check before either is stored: one is stored (201), the other
         * refused (409), and the stored resource is the one from the 201.
         * @param preCheck - The repository and method of the early check.
         */
        async function createConcurrently(
            path: string,
            bodies: [Record<string, unknown>, Record<string, unknown>],
            field: string,
            preCheck: [token: unknown, method: string],
        ) {
            const repository = app.get(preCheck[0] as string, {
                strict: false,
            });
            const check = vi
                .spyOn(repository, preCheck[1] as never)
                .mockResolvedValueOnce(false as never)
                .mockResolvedValueOnce(false as never);
            const responses = await Promise.all(
                bodies.map((body) =>
                    api()
                        .post(path)
                        .trustLocalhost()
                        .set("Authorization", `Bearer ${authToken}`)
                        .send(body)
                        .then((res) => res),
                ),
            );
            check.mockRestore();
            expect(responses.map((res) => res.status).sort()).toEqual([
                201, 409,
            ]);
            const loser = responses.find((r) => r.status === 409)!;
            expect(loser.body.message).toMatch(/already exists/);
            const winner = bodies[responses.findIndex((r) => r.status === 201)];
            const stored = await api()
                .get(`${path}/${String(bodies[0].id)}`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            expect(stored.body[field]).toBe(winner[field]);
        }

        test("two concurrent credential configuration creates store one", async () => {
            const existing = await api()
                .get("/issuer/credentials/citizen")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            const { tenantId: _tenantId, ...body } = existing.body;
            await createConcurrently(
                "/issuer/credentials",
                [
                    { ...body, id: "race-cred", description: "First" },
                    { ...body, id: "race-cred", description: "Second" },
                ],
                "description",
                [CREDENTIAL_CONFIGURATION_REPOSITORY, "existsForTenant"],
            );
        });

        test("two concurrent presentation configuration creates store one", async () => {
            const body = readConfig<Record<string, unknown>>(
                resolve(__dirname, "../fixtures/haip/presentation/pid.json"),
            );
            await createConcurrently(
                "/verifier/config",
                [
                    { ...body, id: "race-pid", description: "First" },
                    { ...body, id: "race-pid", description: "Second" },
                ],
                "description",
                [getRepositoryToken(PresentationConfig), "existsBy"],
            );
        });

        test.each([
            ["/issuer/webhook-endpoints", WEBHOOK_ENDPOINT_REPOSITORY],
            ["/issuer/attribute-providers", ATTRIBUTE_PROVIDER_REPOSITORY],
        ])("two concurrent %s creates store one", async (path, token) => {
            const body = {
                id: "race-id",
                url: "https://endpoint.example.com/hook",
                auth: { type: "none" },
            };
            await createConcurrently(
                path,
                [
                    { ...body, name: "First" },
                    { ...body, name: "Second" },
                ],
                "name",
                [token, "existsForTenant"],
            );
        });
    });

    describe("secrets are write-only", () => {
        const api = () => request(app.getHttpServer());

        test("upstream client secrets are returned redacted and kept when sent back", async () => {
            await ensureBaselineConfig();
            const current = await api()
                .get("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            expect(current.body.authorizationServers[0].upstream).toEqual({
                ...chainedAuthorizationServer.upstream,
                clientSecret: "<redacted>",
            });

            const saved = await api()
                .post("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send(current.body)
                .expect(201);
            expect(
                saved.body.authorizationServers[0].upstream.clientSecret,
            ).toBe("<redacted>");

            const stored = await app
                .get(IssuanceService)
                .getIssuanceConfiguration(current.body.tenantId);
            expect(stored.authorizationServers[0]).toMatchObject({
                upstream: { clientSecret: "test-secret" },
            });
        });

        test("a redacted secret for a new chained server is rejected", async () => {
            await ensureBaselineConfig();
            const res = await api()
                .post("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    authorizationServers: [
                        {
                            ...chainedAuthorizationServer,
                            id: "chained-new",
                            upstream: {
                                ...chainedAuthorizationServer.upstream,
                                clientSecret: "<redacted>",
                            },
                        },
                    ],
                })
                .expect(400);
            expect(res.body.message).toContain("no value is stored");
        });

        test.each([
            ["/issuer/webhook-endpoints", WebhookEndpointService],
            ["/issuer/attribute-providers", AttributeProviderService],
        ])(
            "%s returns the API key redacted and keeps it when sent back",
            async (path, Service) => {
                const created = await api()
                    .post(path)
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .send({
                        id: "write-only",
                        name: "Write-only",
                        url: "https://endpoint.example.com/hook",
                        auth: {
                            type: "apiKey",
                            config: { headerName: "X-Key", value: "api-key" },
                        },
                    })
                    .expect(201);
                expect(created.body.auth.config.value).toBe("<redacted>");

                const current = await api()
                    .get(`${path}/write-only`)
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .expect(200);
                expect(current.body.auth.config).toEqual({
                    headerName: "X-Key",
                    value: "<redacted>",
                });

                await api()
                    .patch(`${path}/write-only`)
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .send({ name: "Renamed", auth: current.body.auth })
                    .expect(200);
                const stored = await app
                    .get<WebhookEndpointService>(Service)
                    .getById(current.body.tenantId, "write-only");
                expect(stored).toMatchObject({
                    name: "Renamed",
                    auth: { config: { value: "api-key" } },
                });

                await api()
                    .post(path)
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .send({
                        id: "write-only-new",
                        name: "New",
                        url: "https://endpoint.example.com/hook",
                        auth: current.body.auth,
                    })
                    .expect(400);

                // The stored key is never sent to a new URL.
                const moved = await api()
                    .patch(`${path}/write-only`)
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .send({ url: "https://other.example.com/hook" })
                    .expect(400);
                expect(moved.body.message).toContain(
                    "must be sent again when url changes",
                );
            },
        );
    });

    describe("attribute providers in use", () => {
        const api = () => request(app.getHttpServer());
        const auth = () => `Bearer ${authToken}`;

        test("refuses to delete a provider a credential config names, until the config is gone", async () => {
            await api()
                .post("/issuer/attribute-providers")
                .trustLocalhost()
                .set("Authorization", auth())
                .send({
                    id: "in-use-ap",
                    name: "In use",
                    url: "https://attributes.example.com/request",
                    auth: { type: "none" },
                })
                .expect(201);
            const config = readConfig<Record<string, unknown>>(
                resolve(
                    __dirname,
                    "../fixtures/haip/issuance/credentials/pid-no-key.json",
                ),
            );
            await api()
                .post("/issuer/credentials")
                .trustLocalhost()
                .set("Authorization", auth())
                .send({
                    ...config,
                    id: "uses-in-use-ap",
                    description: "Uses the provider",
                    attributeProviderId: "in-use-ap",
                })
                .expect(201);

            const refused = await api()
                .delete("/issuer/attribute-providers/in-use-ap")
                .trustLocalhost()
                .set("Authorization", auth())
                .expect(409);
            expect(refused.body).toMatchObject({
                errorCode: "ATTRIBUTE_PROVIDER_IN_USE",
                message:
                    'Attribute provider "in-use-ap" is still used by 1 credential config ("uses-in-use-ap"). Remove these references before deleting the attribute provider.',
                references: [
                    {
                        kind: "CredentialConfig",
                        id: "uses-in-use-ap",
                        description: "Uses the provider",
                    },
                ],
            });
            await api()
                .get("/issuer/attribute-providers/in-use-ap")
                .trustLocalhost()
                .set("Authorization", auth())
                .expect(200);

            await api()
                .delete("/issuer/credentials/uses-in-use-ap")
                .trustLocalhost()
                .set("Authorization", auth())
                .expect(204);
            await api()
                .delete("/issuer/attribute-providers/in-use-ap")
                .trustLocalhost()
                .set("Authorization", auth())
                .expect(204);
        });
    });
});
