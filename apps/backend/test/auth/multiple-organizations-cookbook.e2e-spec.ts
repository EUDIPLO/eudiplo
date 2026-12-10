import { rmSync } from "node:fs";
import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test, TestingModule } from "@nestjs/testing";
import request from "supertest";
import { App } from "supertest/types";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AllExceptionsFilter } from "../../src/all-exceptions.filter.js";
import { AppModule } from "../../src/app.module.js";
import { createAppValidationPipe } from "../../src/shared/common/zod/zod-schema.util.js";

/**
 * Walks the API calls of the cookbook "Serve Several Organizations from One
 * Instance" (apps/docs/docs/cookbooks/multiple-organizations.md) with the
 * built-in authorization server. Keep the IDs, roles and expected status
 * codes in sync with the recipe.
 * The test app has no global prefix, so the recipe's `/api/session` is
 * `/session` here; only the token endpoint keeps `/api`.
 */
describe("Cookbook: several organizations on one instance (e2e)", () => {
    let app: INestApplication<App>;
    let rootToken: string;
    const secrets: Record<string, string> = {};
    const tokens: Record<string, string> = {};
    let southSession: string;

    const api = () => request(app.getHttpServer());

    async function tokenFor(clientId: string) {
        const response = await api()
            .post("/api/oauth2/token")
            .send({
                grant_type: "client_credentials",
                client_id: clientId,
                client_secret: secrets[clientId],
            })
            .expect(201);
        return response.body.access_token as string;
    }

    function as(clientId: string) {
        return `Bearer ${tokens[clientId]}`;
    }

    beforeAll(async () => {
        // The recipe uses fixed client IDs, which are unique across tenants.
        rmSync("../../tmp/service.db", { force: true });
        const moduleFixture: TestingModule = await Test.createTestingModule({
            imports: [AppModule],
        }).compile();
        app = moduleFixture.createNestApplication();
        app.useGlobalPipes(createAppValidationPipe());
        app.useGlobalFilters(new AllExceptionsFilter());
        await app.init();

        const config = app.get(ConfigService);
        const rootId = config.getOrThrow<string>("AUTH_CLIENT_ID");
        secrets[rootId] = config.getOrThrow<string>("AUTH_CLIENT_SECRET");
        rootToken = await tokenFor(rootId);
    });

    afterAll(async () => {
        await app?.close();
    });

    test("step 1: the root client has tenants:manage and no tenant", async () => {
        const { body } = await api()
            .get("/auth/me")
            .set("Authorization", `Bearer ${rootToken}`)
            .expect(200);
        expect(body.tenantId).toBeNull();
        expect(body.roles).toContain("tenants:manage");
    });

    test("step 2: the platform operator creates one tenant per organization", async () => {
        for (const [id, name] of [
            ["club-north", "Club North"],
            ["club-south", "Club South"],
        ]) {
            const response = await api()
                .post("/tenant")
                .set("Authorization", `Bearer ${rootToken}`)
                .send({ id, name, roles: ["tenant:admin"] })
                .expect(201);
            expect(response.body.client.clientId).toBe(`${id}-admin`);
            secrets[`${id}-admin`] = response.body.client.clientSecret;
            tokens[`${id}-admin`] = await tokenFor(`${id}-admin`);
            const me = await api()
                .get("/auth/me")
                .set("Authorization", as(`${id}-admin`))
                .expect(200);
            expect(me.body.tenantId).toBe(id);
            expect(me.body.roles).toEqual(
                expect.arrayContaining(["clients:manage", "tenant:admin"]),
            );
            expect(me.body.roles).not.toContain("tenants:manage");
        }
        const { body } = await api()
            .get("/tenant")
            .set("Authorization", `Bearer ${rootToken}`)
            .expect(200);
        expect(body.map((t: { id: string }) => t.id)).toEqual(
            expect.arrayContaining(["club-north", "club-south"]),
        );
        // The root client belongs to no tenant.
        const refused = await api()
            .get("/client")
            .set("Authorization", `Bearer ${rootToken}`)
            .expect(403);
        expect(refused.body.message).toContain("requires a tenant context");
    });

    test("step 3: each organization gets a least-privilege backend client", async () => {
        for (const tenant of ["club-north", "club-south"]) {
            const clientId = `${tenant}-backend`;
            const response = await api()
                .post("/client")
                .set("Authorization", as(`${tenant}-admin`))
                .send({
                    clientId,
                    description: `${tenant} backend`,
                    roles: [
                        "issuance:offer",
                        "presentation:request",
                        "credentials:status",
                    ],
                })
                .expect(201);
            secrets[clientId] = response.body.clientSecret;
            tokens[clientId] = await tokenFor(clientId);
            const me = await api()
                .get("/auth/me")
                .set("Authorization", as(clientId))
                .expect(200);
            expect(me.body.tenantId).toBe(tenant);
            // Only the granted roles and those they include.
            expect([...me.body.roles].sort()).toEqual([
                "credentials:status",
                "issuance:offer",
                "issuance:read",
                "presentation:read",
                "presentation:request",
            ]);
        }
    });

    test("step 4: people sign in with a client of their own", async () => {
        for (const tenant of ["club-north", "club-south"]) {
            const clientId = `${tenant}-support`;
            const response = await api()
                .post("/client")
                .set("Authorization", as(`${tenant}-admin`))
                .send({
                    clientId,
                    description: "Support desk",
                    roles: ["sessions:read", "credentials:status"],
                })
                .expect(201);
            secrets[clientId] = response.body.clientSecret;
            tokens[clientId] = await tokenFor(clientId);
        }
        // Support staff cannot manage the tenant's clients.
        await api()
            .get("/client")
            .set("Authorization", as("club-north-support"))
            .expect(403);
    });

    test("step 5: Club South creates an offer", async () => {
        await api()
            .post("/issuer/config")
            .set("Authorization", as("club-south-admin"))
            .send({
                authorizationServers: [
                    { id: "issuer-built-in", type: "built-in" },
                ],
                display: [{ locale: "en", name: "Club South" }],
            })
            .expect(201);
        const keyChain = await api()
            .post("/key-chain")
            .set("Authorization", as("club-south-admin"))
            .send({
                usageType: "attestation",
                type: "internalChain",
                description: "Club South signing key",
            })
            .expect(201);
        await api()
            .post("/issuer/credentials")
            .set("Authorization", as("club-south-admin"))
            .send({
                id: "membership",
                description: "Club South membership",
                config: {
                    format: "dc+sd-jwt",
                    display: [{ name: "Membership", locale: "en" }],
                },
                vct: "urn:example:membership:1",
                keyBinding: true,
                keyChainId: keyChain.body.id,
                fields: [
                    {
                        path: ["name"],
                        type: "string",
                        mandatory: true,
                        disclosable: true,
                    },
                ],
            })
            .expect(201);
        const offer = await api()
            .post("/issuer/offer")
            .set("Authorization", as("club-south-backend"))
            .send({
                response_type: "uri",
                flow: "pre_authorized_code",
                credentialConfigurationIds: ["membership"],
                credentialClaims: {
                    membership: { type: "inline", claims: { name: "Erika" } },
                },
            })
            .expect(201);
        southSession = offer.body.session;
        expect(southSession).toBeTruthy();
        await api()
            .get(`/session/${southSession}`)
            .set("Authorization", as("club-south-backend"))
            .expect(200);
    });

    test("step 6: Club North cannot see or touch Club South", async () => {
        const own = await api()
            .get("/session")
            .set("Authorization", as("club-south-backend"))
            .expect(200);
        expect(JSON.stringify(own.body)).toContain(southSession);
        for (const clientId of [
            "club-north-backend",
            "club-north-support",
            "club-north-admin",
        ]) {
            await api()
                .get(`/session/${southSession}`)
                .set("Authorization", as(clientId))
                .expect(404);
            const list = await api()
                .get("/session")
                .set("Authorization", as(clientId))
                .expect(200);
            expect(JSON.stringify(list.body)).not.toContain(southSession);
        }
        // A delete with another tenant's session ID deletes nothing.
        await api()
            .delete(`/session/${southSession}`)
            .set("Authorization", as("club-north-admin"))
            .expect(204);
        await api()
            .get("/issuer/credentials/membership")
            .set("Authorization", as("club-north-backend"))
            .expect(404);
        await api()
            .get("/client/club-south-backend")
            .set("Authorization", as("club-north-admin"))
            .expect(404);
        await api()
            .post("/client")
            .set("Authorization", as("club-north-admin"))
            .send({ clientId: "club-south-backend", roles: ["sessions:read"] })
            .expect(409)
            .expect((res) =>
                expect(res.body.message).toBe(
                    "Client ID 'club-south-backend' is already in use",
                ),
            );
        await api()
            .get("/tenant")
            .set("Authorization", as("club-north-admin"))
            .expect(403);
        // The support role may not read configurations or clients at all.
        for (const path of [
            "/issuer/credentials/membership",
            "/client/club-south-backend",
        ]) {
            await api()
                .get(path)
                .set("Authorization", as("club-north-support"))
                .expect(403);
        }
        // Club South still has its session.
        await api()
            .get(`/session/${southSession}`)
            .set("Authorization", as("club-south-backend"))
            .expect(200);
    });
});
