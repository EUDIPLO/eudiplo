import "reflect-metadata";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INestApplication } from "@nestjs/common";
import nock from "nock";
import request from "supertest";
import { App } from "supertest/types";
import {
    afterAll,
    afterEach,
    beforeAll,
    describe,
    expect,
    test,
    vi,
} from "vitest";
import { Role } from "../../src/auth/roles/role.enum.js";
import { setupIssuanceTestApp } from "../utils.js";

const receiver = "http://localhost:8788";
/**
 * An operator secret a bound grant gives the root tenant for its outbound
 * fields. The tenant's own variables reach these fields only through a
 * secret of the tenant.
 */
const granted = "${env:E2E_OPERATOR_SHOP_TOKEN}";
const own = "${env:EUDIPLO_ROOT__SHOP_TOKEN}";

describe("Secret references in webhook endpoints, attribute providers and the issuance configuration", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let policyFolder: string;

    const api = () => request(app.getHttpServer());
    const post = (path: string, body: unknown) =>
        api()
            .post(path)
            .set("Authorization", `Bearer ${authToken}`)
            .send(body as object);
    const endpoint = (id: string, value: string) => ({
        id,
        name: id,
        url: `${receiver}/${id}`,
        auth: { type: "apiKey", config: { headerName: "x-api-key", value } },
    });

    beforeAll(async () => {
        process.env.E2E_OPERATOR_SHOP_TOKEN = "value-from-env";
        process.env.EUDIPLO_ROOT__SHOP_TOKEN = "own-value";
        process.env.E2E_OTHER_TOKEN = "not-granted";
        policyFolder = mkdtempSync(join(tmpdir(), "eudiplo-secret-refs-"));
        writeFileSync(
            join(policyFolder, "secret-policy.json"),
            JSON.stringify({
                tenants: {
                    root: {
                        bound: [
                            {
                                ref: granted,
                                fields: [
                                    "WebhookEndpoint:auth.config.value",
                                    "AttributeProvider:auth.config.value",
                                ],
                                destinations: [receiver],
                            },
                            {
                                ref: granted,
                                fields: [
                                    "IssuanceConfig:authorizationServers.*.upstream.clientSecret",
                                ],
                                destinations: ["https://idp.example"],
                            },
                        ],
                    },
                },
            }),
        );
        ({ app, authToken } = await setupIssuanceTestApp({
            extraRoles: [Role.Secrets],
            appConfigFolder: policyFolder,
        }));
    });

    afterEach(() => {
        nock.cleanAll();
    });

    afterAll(async () => {
        await app?.close();
        rmSync(policyFolder, { recursive: true, force: true });
        delete process.env.E2E_OPERATOR_SHOP_TOKEN;
        delete process.env.EUDIPLO_ROOT__SHOP_TOKEN;
        delete process.env.E2E_OTHER_TOKEN;
    });

    test("stores a granted reference, shows it and sends its value", async () => {
        await post(
            "/issuer/webhook-endpoints",
            endpoint("shop", granted),
        ).expect(201);

        const stored = await api()
            .get("/issuer/webhook-endpoints/shop")
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(stored.body.auth.config.value).toBe(granted);

        const headers: Record<string, string>[] = [];
        nock(receiver)
            .post("/shop")
            .reply(async (req: Request) => {
                headers.push(Object.fromEntries(req.headers));
                return [200, ""];
            });
        const offer = await post("/issuer/offer", {
            response_type: "uri",
            credentialConfigurationIds: ["pid-no-key"],
            flow: "pre_authorized_code",
            webhookEndpointId: "shop",
        }).expect(201);
        await api()
            .post(`/session/${offer.body.session}/cancel`)
            .set("Authorization", `Bearer ${authToken}`)
            .send({})
            .expect(204);

        await vi.waitFor(() => expect(headers).toHaveLength(1), {
            timeout: 10_000,
        });
        expect(headers[0]["x-api-key"]).toBe("value-from-env");

        const session = await api()
            .get(`/session/${offer.body.session}`)
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(JSON.stringify(session.body)).not.toContain("value-from-env");
    });

    test("sends the value of a named secret, and nothing once the secret no longer allows the address", async () => {
        const value = "named-secret-value-0815";
        const secret = (destinations: string[]) => ({
            source: { type: "stored", value },
            uses: ["WebhookEndpoint:auth.config.value"],
            destinations,
        });
        await post("/secrets", {
            id: "shop-key",
            ...secret([receiver]),
        }).expect(201);
        await post("/issuer/webhook-endpoints", {
            ...endpoint("named", ""),
            auth: {
                type: "apiKey",
                config: {
                    headerName: "x-api-key",
                    value: { secretRef: "shop-key" },
                },
            },
        }).expect(201);
        /** An offer for the endpoint, cancelled, which sends an event. */
        const cancelOffer = async () => {
            const offer = await post("/issuer/offer", {
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "pre_authorized_code",
                webhookEndpointId: "named",
            }).expect(201);
            await api()
                .post(`/session/${offer.body.session}/cancel`)
                .set("Authorization", `Bearer ${authToken}`)
                .send({})
                .expect(204);
            return offer.body.session as string;
        };

        const headers: Record<string, string>[] = [];
        nock(receiver)
            .post("/named")
            .reply(async (req: Request) => {
                headers.push(Object.fromEntries(req.headers));
                return [200, ""];
            });
        await cancelOffer();
        await vi.waitFor(() => expect(headers).toHaveLength(1), {
            timeout: 10_000,
        });
        expect(headers[0]["x-api-key"]).toBe(value);

        // The secret now goes elsewhere only; the endpoint is not changed.
        await api()
            .put("/secrets/shop-key")
            .set("Authorization", `Bearer ${authToken}`)
            .send(secret(["https://elsewhere.example"]))
            .expect(200);
        const receiving = nock(receiver)
            .post("/named")
            .reply(async (req: Request) => {
                headers.push(Object.fromEntries(req.headers));
                return [200, ""];
            });
        const session = await cancelOffer();
        // The delivery is tried and refused before anything is sent.
        await vi.waitFor(
            async () => {
                const { body } = await api()
                    .get("/webhook-events?webhookEndpointId=named&after=0")
                    .set("Authorization", `Bearer ${authToken}`)
                    .expect(200);
                const event = body.events.find(
                    (entry: { session: string }) => entry.session === session,
                );
                // The reason stays in the log; the event names no secret.
                expect(event?.delivery).toMatchObject({
                    status: "pending",
                    attempts: 1,
                    lastError: "the API key of the webhook could not be read",
                });
            },
            { timeout: 10_000 },
        );
        expect(receiving.isDone()).toBe(false);
        expect(headers).toHaveLength(1);
    });

    test("keeps a literal API key write-only", async () => {
        await post(
            "/issuer/webhook-endpoints",
            endpoint("literal", "plain-key"),
        ).expect(201);
        const stored = await api()
            .get("/issuer/webhook-endpoints/literal")
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(stored.body.auth.config.value).toBe("<redacted>");
    });

    test("refuses references the tenant has no grant for, and its own", async () => {
        const res = await post(
            "/issuer/webhook-endpoints",
            endpoint("other", "${env:E2E_OTHER_TOKEN}"),
        ).expect(400);
        expect(JSON.stringify(res.body)).toContain("auth.config.value");
        expect(JSON.stringify(res.body)).not.toContain("not-granted");
        // The tenant's own variable reaches the field only through a secret.
        const ownRefused = await post(
            "/issuer/webhook-endpoints",
            endpoint("own", own),
        ).expect(400);
        expect(JSON.stringify(ownRefused.body)).toContain(
            "only through a secret of the tenant",
        );
        expect(JSON.stringify(ownRefused.body)).not.toContain("own-value");

        await post("/issuer/attribute-providers", {
            ...endpoint("crm", "${vault:kv/crm#token}"),
        }).expect(400);
        await post("/issuer/attribute-providers", {
            ...endpoint("crm", granted),
        }).expect(201);
    });

    test("checks and shows a reference as the upstream client secret", async () => {
        const current = await api()
            .get("/issuer/config")
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        const withSecret = (clientSecret: string) => ({
            ...current.body,
            authorizationServers: [
                {
                    id: "chained-auth",
                    type: "chained",
                    enabled: true,
                    upstream: {
                        issuer: "https://idp.example",
                        clientId: "eudiplo",
                        clientSecret,
                        scopes: ["openid"],
                    },
                    requireDPoP: false,
                },
            ],
        });

        const refused = await post(
            "/issuer/config",
            withSecret("${env:E2E_OTHER_TOKEN}"),
        ).expect(400);
        expect(JSON.stringify(refused.body)).toContain(
            "authorizationServers[0].upstream.clientSecret",
        );
        const ownRefused = await post("/issuer/config", withSecret(own)).expect(
            400,
        );
        expect(JSON.stringify(ownRefused.body)).toContain(
            "only through a secret of the tenant",
        );

        const stored = await post("/issuer/config", withSecret(granted)).expect(
            201,
        );
        expect(stored.body.authorizationServers[0].upstream.clientSecret).toBe(
            granted,
        );
        const shown = await api()
            .get("/issuer/config")
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(shown.body.authorizationServers[0].upstream.clientSecret).toBe(
            granted,
        );
        expect(JSON.stringify(shown.body)).not.toContain("value-from-env");
    });

    test("refuses a reference in the webhook of a presentation request", async () => {
        const res = await post("/verifier/offer", {
            response_type: "uri",
            requestId: "pid",
            webhook: {
                url: `${receiver}/presentation`,
                auth: endpoint("inline", granted).auth,
            },
        }).expect(400);
        expect(JSON.stringify(res.body)).toContain("webhook.auth.config.value");
    });

    test("refuses a reference in a webhook of a request", async () => {
        const res = await post("/issuer/offer", {
            response_type: "uri",
            credentialConfigurationIds: ["pid-no-key"],
            flow: "pre_authorized_code",
            credentialClaims: {
                "pid-no-key": {
                    type: "webhook",
                    webhook: {
                        url: `${receiver}/inline`,
                        auth: endpoint("inline", granted).auth,
                    },
                },
            },
        }).expect(400);
        expect(JSON.stringify(res.body)).toContain(
            "credentialClaims.pid-no-key.webhook.auth.config.value",
        );
    });
});
