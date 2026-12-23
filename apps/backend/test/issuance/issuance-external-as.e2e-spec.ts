import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import nock from "nock";
import request from "supertest";
import { App } from "supertest/types";
import { DataSource } from "typeorm";
import {
    afterAll,
    beforeAll,
    beforeEach,
    describe,
    expect,
    test,
} from "vitest";
import { CleanupSessions } from "../../src/session/application/cleanup-sessions.js";
import { Session } from "../../src/session/entities/session.entity.js";
import { setupIssuanceTestApp } from "../utils.js";

const ISSUER = "http://localhost:3000/issuers/root";
const EXTERNAL_AS = "http://mock-external-as:8080/realms/corp";
const PROVIDER = "http://mock-attribute-provider:8080";
const OFFERED = "pid-no-key";
/** Enabled, and its attribute provider answers for any user of the server. */
const OTHER = "membership";
/** Keeps one active credential per subject of the server. */
const SINGLE = "single-membership";

/**
 * An external authorization server knows the offer only by its issuer_state.
 * EUDIPLO itself has to keep its tokens within the offer.
 */
describe("Issuance - tokens of an external authorization server", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let serverKey: Awaited<ReturnType<typeof generateKeyPair>>;
    let providerCalls: number;

    const post = (path: string, body: object = {}) =>
        request(app.getHttpServer()).post(path).trustLocalhost().send(body);
    const manage = (path: string, body: object) =>
        post(path, body).set("Authorization", `Bearer ${authToken}`);

    beforeAll(async () => {
        const ctx = await setupIssuanceTestApp({ exceptionFilter: true });
        app = ctx.app;
        authToken = ctx.authToken;
        serverKey = await generateKeyPair("ES256", { extractable: true });
        await manage("/issuer/config", {
            walletAttestationRequired: false,
            dPopRequired: false,
            authorizationServers: [
                {
                    id: "corporate-idp",
                    type: "external",
                    issuer: EXTERNAL_AS,
                    sessionBinding: {
                        method: "access_token_claim",
                        claim: "issuer_state",
                    },
                },
                { id: "eudiplo", type: "built-in" },
                // Tokens of a shared issuer resolve to its first entry.
                {
                    id: "corporate-idp-2",
                    type: "external",
                    issuer: EXTERNAL_AS,
                    sessionBinding: {
                        method: "access_token_claim",
                        claim: "issuer_state",
                    },
                },
            ],
        }).expect(201);
        await manage("/issuer/attribute-providers", {
            id: "members",
            name: "members",
            url: PROVIDER,
            auth: { type: "none" },
        }).expect(201);
        const membership = (id: string, status: object) => ({
            id,
            description: "Membership",
            config: {
                format: "dc+sd-jwt",
                scope: id,
                display: [{ name: "Membership", locale: "en-US" }],
            },
            vct: `urn:example:${id}`,
            keyBinding: true,
            attributeProviderId: "members",
            fields: [{ path: ["member"], type: "string", mandatory: true }],
            ...status,
        });
        await manage(
            "/issuer/credentials",
            membership(OTHER, { statusManagement: false }),
        ).expect(201);
        await manage(
            "/issuer/credentials",
            membership(SINGLE, {
                statusManagement: true,
                activeCredentials: { enabled: true, tracking: "internal" },
            }),
        ).expect(201);
    });

    beforeEach(async () => {
        nock.cleanAll();
        providerCalls = 0;
        await serveKeys();
        nock(PROVIDER)
            .post("/")
            .reply(200, () => {
                providerCalls++;
                return {
                    [OTHER]: { member: "yes" },
                    [SINGLE]: { member: "yes" },
                };
            })
            .persist();
    });

    afterAll(async () => {
        nock.cleanAll();
        await app?.close();
    });

    /** The metadata and keys of the external server. */
    async function serveKeys() {
        nock(EXTERNAL_AS)
            .get("/.well-known/openid-configuration")
            .reply(200, metadata())
            .get("/certs")
            .reply(200, {
                keys: [
                    {
                        ...(await exportJWK(serverKey.publicKey)),
                        kid: "as-key",
                        alg: "ES256",
                        use: "sig",
                    },
                ],
            })
            .persist();
        nock("http://mock-external-as:8080")
            .get("/.well-known/oauth-authorization-server/realms/corp")
            .reply(200, metadata())
            .persist();
    }

    function metadata() {
        return {
            issuer: EXTERNAL_AS,
            authorization_endpoint: `${EXTERNAL_AS}/auth`,
            token_endpoint: `${EXTERNAL_AS}/token`,
            jwks_uri: `${EXTERNAL_AS}/certs`,
            response_types_supported: ["code"],
        };
    }

    /** Creates an offer and returns the issuer_state in it. */
    async function offer(
        credentialConfigurationIds: string[],
        authorization_server?: string,
    ): Promise<string> {
        const { issuerState } = await createOffer(credentialConfigurationIds, {
            authorization_server,
        });
        return issuerState;
    }

    async function createOffer(
        credentialConfigurationIds: string[],
        request: object = {},
    ): Promise<{ issuerState: string; sessionId: string }> {
        const { body: created } = await manage("/issuer/offer", {
            response_type: "uri",
            flow: "authorization_code",
            credentialConfigurationIds,
            ...request,
            // Claims of a configuration outside the offer are refused.
            ...(credentialConfigurationIds.includes(OFFERED)
                ? {
                      credentialClaims: {
                          [OFFERED]: {
                              type: "inline",
                              claims: {
                                  given_name: "OFFERED",
                                  family_name: "HOLDER",
                                  age_birth_year: 1964,
                                  age_in_years: 61,
                                  birthdate: "1964-08-12",
                                  issuing_authority: "DE",
                                  issuing_country: "DE",
                                  nationalities: ["DE"],
                                  source_document_type: "id_card",
                              },
                          },
                      },
                  }
                : {}),
        }).expect(201);
        return {
            sessionId: created.session,
            issuerState: new URL(created.uri).searchParams
                .get("credential_offer_uri")!
                .split("/")
                .at(-1)!,
        };
    }

    /** An access token as the external server issues it. */
    async function externalToken(issuer_state: string, claims: object = {}) {
        return await new SignJWT({
            issuer_state,
            sub: "employee",
            ...claims,
        })
            .setProtectedHeader({
                alg: "ES256",
                typ: "at+jwt",
                kid: "as-key",
            })
            .setIssuer(EXTERNAL_AS)
            .setAudience(ISSUER)
            .setIssuedAt()
            .setExpirationTime("5m")
            .setJti(randomUUID())
            .sign(serverKey.privateKey);
    }

    /** Requests a credential with a token of the external server. */
    async function requestCredential(
        configurationId: string,
        issuer_state: string,
        claims: object = {},
    ) {
        const accessToken = await externalToken(issuer_state, claims);
        const nonce = await post("/issuers/root/vci/nonce").expect(200);
        const key = await generateKeyPair("ES256", { extractable: true });
        const proof = await new SignJWT({ nonce: nonce.body.c_nonce })
            .setProtectedHeader({
                alg: "ES256",
                typ: "openid4vci-proof+jwt",
                jwk: await exportJWK(key.publicKey),
            })
            .setAudience(ISSUER)
            .setIssuedAt()
            .sign(key.privateKey);
        const { status, body } = await post("/issuers/root/vci/credential", {
            credential_configuration_id: configurationId,
            proofs: { jwt: [proof] },
        }).set("Authorization", `Bearer ${accessToken}`);
        return { status, body };
    }

    const issued = {
        status: 200,
        body: { credentials: [{ credential: expect.any(String) }] },
    };

    test("a token without authorization_details gets the offered credential only", async () => {
        const issuerState = await offer([OFFERED]);
        expect(await requestCredential(OTHER, issuerState)).toMatchObject({
            status: 400,
            body: { error: "invalid_credential_request" },
        });
        // An empty list names nothing either.
        expect(
            await requestCredential(OTHER, issuerState, {
                authorization_details: [],
            }),
        ).toMatchObject({
            status: 400,
            body: { error: "invalid_credential_request" },
        });
        expect(providerCalls).toBe(0);
        expect(await requestCredential(OFFERED, issuerState)).toMatchObject(
            issued,
        );
    });

    test("a token without authorization_details may choose among the offered credentials", async () => {
        const issuerState = await offer([OFFERED, OTHER]);
        expect(await requestCredential(OTHER, issuerState)).toMatchObject(
            issued,
        );
        expect(providerCalls).toBe(1);
    });

    test.each(["corporate-idp", "corporate-idp-2"])(
        "an offer that names the external server %s is redeemed with its token",
        async (id) => {
            const issuerState = await offer([OFFERED], id);
            expect(await requestCredential(OFFERED, issuerState)).toMatchObject(
                issued,
            );
        },
    );

    test("an offer that names another server is not", async () => {
        const issuerState = await offer([OFFERED], "eudiplo");
        expect(await requestCredential(OFFERED, issuerState)).toMatchObject({
            status: 400,
            body: { error: "credential_request_denied" },
        });
    });

    describe("the identity bound to the offer", () => {
        const colleague = { sub: "colleague" };
        const denied = {
            status: 400,
            body: { error: "credential_request_denied" },
        };
        const sessions = () => app.get(DataSource).getRepository(Session);
        const stored = (id: string) => sessions().findOneByOrFail({ id });

        /** Redeems the offer, but nothing is issued: the session stays active. */
        async function failFirstRequest(issuerState: string) {
            nock.cleanAll();
            await serveKeys();
            nock(PROVIDER).post("/").reply(500);
            expect((await requestCredential(OTHER, issuerState)).status).toBe(
                400,
            );
        }

        test("a token of another user is refused, before and after the first credential", async () => {
            const { issuerState, sessionId } = await createOffer([
                OFFERED,
                OTHER,
            ]);
            await failFirstRequest(issuerState);
            expect(
                await requestCredential(OFFERED, issuerState, colleague),
            ).toMatchObject(denied);
            expect(await stored(sessionId)).toMatchObject({
                externalSubject: "employee",
                status: "active",
            });
            expect(await requestCredential(OFFERED, issuerState)).toMatchObject(
                issued,
            );
            expect(
                await requestCredential(OFFERED, issuerState, colleague),
            ).toMatchObject(denied);
        });

        test("another user does not break the first one's deferred credential", async () => {
            const { issuerState } = await createOffer([OTHER]);
            nock.cleanAll();
            await serveKeys();
            nock(PROVIDER)
                .post("/")
                .reply(200, { deferred: true, interval: 5 })
                .persist();
            const deferred = await requestCredential(OTHER, issuerState);
            expect(deferred.status).toBe(202);
            expect(
                await requestCredential(OTHER, issuerState, colleague),
            ).toMatchObject(denied);
            const poll = async (claims: object) =>
                (
                    await post("/issuers/root/vci/deferred_credential", {
                        transaction_id: deferred.body.transaction_id,
                    }).set(
                        "Authorization",
                        `Bearer ${await externalToken(issuerState, claims)}`,
                    )
                ).status;
            expect(await poll({})).toBe(202);
            expect(await poll(colleague)).toBe(400);
        });

        test("only one of two users who redeem the offer at once gets it", async () => {
            const { issuerState, sessionId } = await createOffer([OFFERED]);
            const users = ["employee", "colleague"];
            const answers = await Promise.all(
                users.map((sub) =>
                    requestCredential(OFFERED, issuerState, { sub }),
                ),
            );
            expect(answers.map(({ status }) => status).sort()).toEqual([
                200, 400,
            ]);
            expect((await stored(sessionId)).externalSubject).toBe(
                users[answers.findIndex(({ status }) => status === 200)],
            );
        });

        test("a request outside the offer binds nobody", async () => {
            const { issuerState, sessionId } = await createOffer([OFFERED]);
            expect(
                await requestCredential(OTHER, issuerState, colleague),
            ).toMatchObject({
                status: 400,
                body: { error: "invalid_credential_request" },
            });
            expect(await stored(sessionId)).toMatchObject({
                externalSubject: null,
                consumed: false,
            });
            expect(await requestCredential(OFFERED, issuerState)).toMatchObject(
                issued,
            );
        });

        test("gets further credentials after the first, also once the session is finished", async () => {
            const { issuerState, sessionId } = await createOffer([
                OFFERED,
                OTHER,
            ]);
            // Each request carries a new token, as after a token refresh.
            for (const id of [OFFERED, OTHER, OFFERED])
                expect(await requestCredential(id, issuerState)).toMatchObject(
                    issued,
                );
            expect((await stored(sessionId)).status).toBe("fetched");
            for (const status of [
                "completed",
                "failed",
            ] as Session["status"][]) {
                await sessions().update(sessionId, { status });
                expect(
                    await requestCredential(OTHER, issuerState),
                ).toMatchObject(issued);
                expect(
                    await requestCredential(OTHER, issuerState, colleague),
                ).toMatchObject(denied);
                expect((await stored(sessionId)).status).toBe(status);
            }
        });

        test("an expired offer is refused before the maintenance job runs", async () => {
            const { issuerState, sessionId } = await createOffer([OFFERED], {
                offerLifetimeSeconds: 600,
            });
            await sessions().update(sessionId, {
                expiresAt: new Date(Date.now() - 1000),
            });
            expect(await requestCredential(OFFERED, issuerState)).toMatchObject(
                denied,
            );
            expect((await stored(sessionId)).externalSubject).toBeNull();
        });

        test("a user bound in time keeps the offer after its expiry", async () => {
            const { issuerState, sessionId } = await createOffer(
                [OFFERED, OTHER],
                { offerLifetimeSeconds: 600 },
            );
            await failFirstRequest(issuerState);
            await sessions().update(sessionId, {
                expiresAt: new Date(Date.now() - 1000),
            });
            await app.get(CleanupSessions).execute();
            expect(await stored(sessionId)).toMatchObject({
                status: "active",
                externalSubject: "employee",
            });
            expect(await requestCredential(OFFERED, issuerState)).toMatchObject(
                issued,
            );
        });

        test("a redeemed offer cannot be cancelled, a cancelled one not redeemed", async () => {
            const cancel = (id: string) => manage(`/session/${id}/cancel`, {});
            const redeemed = await createOffer([OFFERED]);
            expect(
                await requestCredential(OFFERED, redeemed.issuerState),
            ).toMatchObject(issued);
            await cancel(redeemed.sessionId).expect(409);

            const cancelled = await createOffer([OFFERED]);
            await cancel(cancelled.sessionId).expect((response) =>
                expect(response.ok).toBe(true),
            );
            expect(
                await requestCredential(OFFERED, cancelled.issuerState),
            ).toMatchObject(denied);
        });

        test("activeCredentials revokes the user's previous credential, from the first one on", async () => {
            const status = async (sessionId: string) => {
                const { body } = await request(app.getHttpServer())
                    .get(`/session/${sessionId}/credential-status`)
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .expect(200);
                return body.map((entry: { status: number }) => entry.status);
            };
            const issue = async (claims: object) => {
                const { issuerState, sessionId } = await createOffer([SINGLE]);
                expect(
                    await requestCredential(SINGLE, issuerState, claims),
                ).toMatchObject(issued);
                return sessionId;
            };
            const first = await issue({});
            const other = await issue(colleague);
            expect(await status(first)).toEqual([0]);
            const second = await issue({});
            expect(await status(first)).toEqual([1]);
            expect(await status(second)).toEqual([0]);
            expect(await status(other)).toEqual([0]);
        });
    });
});
