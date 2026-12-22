import { INestApplication } from "@nestjs/common";
import { clientAuthenticationAnonymous } from "@openid4vc/oauth2";
import {
    extractScopesForCredentialConfigurationIds,
    Openid4vciClient,
} from "@openid4vc/openid4vci";
import { digest } from "@owf/crypto";
import { Jwk, type JwsSignerJwk } from "@owf/jose";
import { SdJwtVcInstance } from "@sd-jwt/sd-jwt-vc";
import { decodeJwt, exportJWK, generateKeyPair } from "jose";
import request from "supertest";
import { App } from "supertest/types";
import { DataSource } from "typeorm";
import { Agent, fetch, setGlobalDispatcher } from "undici";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { CleanupSessions } from "../../src/session/application/cleanup-sessions.js";
import { Session } from "../../src/session/entities/session.entity.js";
import {
    callbacks,
    createScopedConfiguration,
    getSignJwsCallback,
    IssuanceTestContext,
    issuerStateOf,
    setupIssuanceTestApp,
} from "../utils.js";

setGlobalDispatcher(
    new Agent({
        connect: {
            rejectUnauthorized: false,
        },
    }),
);

describe("Issuance - Authorization Code Flow", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let ctx: IssuanceTestContext;

    const sdjwt = new SdJwtVcInstance({
        hasher: digest,
        hashAlg: "sha-256",
    });

    beforeAll(async () => {
        ctx = await setupIssuanceTestApp();
        app = ctx.app;
        authToken = ctx.authToken;
    });

    afterAll(async () => {
        await app?.close();
    });

    test("authorized code flow", async () => {
        const offerResponse = await request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "authorization_code",
            })
            .expect(201);

        const holderKeyPair = await generateKeyPair("ES256", {
            extractable: true,
        });
        const holderPrivateKeyJwk = await exportJWK(holderKeyPair.privateKey);
        const holderPublicKeyJwk = await exportJWK(holderKeyPair.publicKey);

        const client = new Openid4vciClient({
            callbacks: {
                ...callbacks,
                clientAuthentication: clientAuthenticationAnonymous(),
                signJws: getSignJwsCallback([holderPrivateKeyJwk as Jwk]),
            },
        });
        const credentialOffer = await client.resolveCredentialOffer(
            offerResponse.body.uri,
        );

        const issuerMetadata = await client.resolveIssuerMetadata(
            credentialOffer.credential_issuer,
        );

        const dpopSigner = {
            method: "jwk",
            alg: "ES256",
            publicJwk: holderPublicKeyJwk,
        } as JwsSignerJwk;

        const clientId = "wallet";
        const redirectUri = "http://127.0.0.1:3000/callback";
        const pkceCodeVerifier = "random-code-verifier";

        const { authorizationRequestUrl, pkce } =
            await client.createAuthorizationRequestUrlFromOffer({
                clientId,
                issuerMetadata,
                redirectUri,
                credentialOffer,
                pkceCodeVerifier,
                scope: extractScopesForCredentialConfigurationIds({
                    credentialConfigurationIds:
                        credentialOffer.credential_configuration_ids,
                    issuerMetadata,
                })?.join(" "),
            });
        // Get the authorization code, in this setup it will return a redirect with the URL
        const result = await fetch(authorizationRequestUrl);
        const authorizationCode = new URL(result.url).searchParams.get("code")!;
        const { accessTokenResponse, dpop } =
            await client.retrieveAuthorizationCodeAccessTokenFromOffer({
                issuerMetadata,
                authorizationCode,
                credentialOffer,
                pkceCodeVerifier: pkce?.codeVerifier,
                dpop: {
                    nonce: "random-nonce",
                    signer: dpopSigner,
                },
                redirectUri,
            });

        // Requested by scope alone: the wallet names the credential with
        // credential_configuration_id (OID4VCI Sections 6.2 and 8.2).
        expect(accessTokenResponse.authorization_details).toBeUndefined();

        // Request nonce from the nonce endpoint (OID4VCI spec)
        const nonceResponse = await client.requestNonce({ issuerMetadata });

        const { jwt: proofJwt } = await client.createCredentialRequestJwtProof({
            issuerMetadata,
            signer: {
                method: "jwk",
                alg: "ES256",
                publicJwk: holderPublicKeyJwk,
            } as JwsSignerJwk,
            clientId,
            issuedAt: new Date(),
            credentialConfigurationId:
                credentialOffer.credential_configuration_ids[0],
            nonce: nonceResponse.c_nonce,
        });

        const credentialResponse = await client.retrieveCredentials({
            accessToken: accessTokenResponse.access_token,
            credentialConfigurationId:
                credentialOffer.credential_configuration_ids[0],
            issuerMetadata,
            dpop: {
                ...dpop,
                signer: dpopSigner,
            },
            proof: {
                proof_type: "jwt",
                jwt: proofJwt,
            },
        });

        const credential: string = (
            credentialResponse.credentialResponse.credentials?.[0] as any
        ).credential;
        expect(credential).toBeDefined();

        const claims: any = await sdjwt.getClaims(credential);

        // exp need to be defined
        expect(claims.exp).toBeDefined();
        // lifetime should be 1 week (604800 seconds); time claims are rounded to the hour
        expect(claims.iat % 3600).toBe(0);
        expect(claims.exp % 3600).toBe(0);
        expect(claims.exp - claims.iat).toBeGreaterThanOrEqual(604800);
        expect(claims.exp - claims.iat).toBeLessThanOrEqual(604800 + 3600);
        // status should be defined
        expect(claims.status).toBeDefined();
        // check that a key is present in the cnf
        expect(claims.cnf).toBeDefined();

        await client.sendNotification({
            issuerMetadata,
            notification: {
                notificationId:
                    credentialResponse.credentialResponse.notification_id!,
                event: "credential_accepted",
            },
            accessToken: accessTokenResponse.access_token,
            dpop: {
                ...dpop,
                signer: dpopSigner,
            },
        });
        const session = await request(app.getHttpServer())
            .get(`/session/${offerResponse.body.session}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`);
        const notificationObj = session.body.notifications.find(
            (notification: any) =>
                notification.id ===
                credentialResponse.credentialResponse.notification_id,
        );
        expect(notificationObj).toBeDefined();
        expect(notificationObj.event).toBe("credential_accepted");
    });

    test("an authorization code offer with a transaction code is refused", async () => {
        // The authorization code flow never asks for a tx_code, so an offer
        // that names one would not be protected by it.
        const response = await request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "authorization_code",
                tx_code: "1234",
            })
            .expect(400);
        expect(JSON.stringify(response.body)).toContain(
            'tx_code is only allowed with flow \\"pre_authorized_code\\"',
        );
    });

    describe("token endpoint grant binding", () => {
        const codeVerifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        const codeChallenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
        const redirectUri = "http://127.0.0.1:3000/callback";

        const createOffer = (
            flow: "authorization_code" | "pre_authorized_code",
        ) =>
            request(app.getHttpServer())
                .post("/issuer/offer")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    response_type: "uri",
                    credentialConfigurationIds: ["pid-no-key"],
                    flow,
                    ...(flow === "pre_authorized_code" && { tx_code: "1234" }),
                })
                .expect(201);

        /** Pushed authorization request and authorization for `issuerState`; returns the code. */
        async function authorize(
            issuerState: string,
            extra: Record<string, string> = {},
        ): Promise<string> {
            const parResponse = await request(app.getHttpServer())
                .post("/issuers/root/authorize/par")
                .type("form")
                .send({
                    response_type: "code",
                    client_id: "wallet",
                    redirect_uri: redirectUri,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                    issuer_state: issuerState,
                    ...extra,
                })
                .expect(201);
            const authorizeResponse = await request(app.getHttpServer())
                .get("/issuers/root/authorize")
                .query({
                    client_id: "wallet",
                    request_uri: parResponse.body.request_uri,
                })
                .redirects(0)
                .expect(302);
            return new URL(authorizeResponse.headers.location).searchParams.get(
                "code",
            )!;
        }

        const token = (body: Record<string, string>) =>
            request(app.getHttpServer())
                .post("/issuers/root/authorize/token")
                .type("form")
                .send(body);

        test("lists a request without an offer and expires it when abandoned", async () => {
            const configurationId = "pid-no-key";
            const listed = async () => {
                const response = await request(app.getHttpServer())
                    .get("/session")
                    .query({
                        credentialConfigurationId: configurationId,
                        sortBy: "createdAt",
                        pageSize: 100,
                    })
                    .set("Authorization", `Bearer ${authToken}`)
                    .expect(200);
                return response.body.items as { id: string; status: string }[];
            };
            const before = new Set((await listed()).map(({ id }) => id));
            await request(app.getHttpServer())
                .post("/issuers/root/authorize/par")
                .type("form")
                .send({
                    response_type: "code",
                    client_id: "wallet",
                    redirect_uri: redirectUri,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                    authorization_details: JSON.stringify([
                        {
                            type: "openid_credential",
                            credential_configuration_id: configurationId,
                        },
                    ]),
                })
                .expect(201);
            const [started] = (await listed()).filter(
                ({ id }) => !before.has(id),
            );
            expect(started).toMatchObject({ status: "active" });

            await app
                .get(DataSource)
                .getRepository(Session)
                .update(started.id, { expiresAt: new Date(Date.now() - 1000) });
            await app.get(CleanupSessions).execute();
            expect(
                (await listed()).find(({ id }) => id === started.id),
            ).toMatchObject({ status: "expired" });
        });

        test("binds an offer to a PAR by its issuer_state, never by its session ID", async () => {
            const offerSession = async (id: string) =>
                (
                    await request(app.getHttpServer())
                        .get(`/session/${id}`)
                        .trustLocalhost()
                        .set("Authorization", `Bearer ${authToken}`)
                        .expect(200)
                ).body;
            const ignored = await createOffer("authorization_code");
            // An unknown issuer_state starts a wallet-initiated authorization.
            await authorize(ignored.body.session, { scope: "pid" });
            const unbound = await offerSession(ignored.body.session);
            expect(unbound.request_uri ?? null).toBeNull();
            expect(unbound.authorization_code ?? null).toBeNull();

            const bound = await createOffer("authorization_code");
            await authorize(issuerStateOf(bound.body.uri));
            const boundSession = await offerSession(bound.body.session);
            expect(boundSession.request_uri).toEqual(expect.any(String));
            expect(boundSession.authorization_code).toEqual(expect.any(String));
        });

        test("the offer's issuer_state is its offer URI reference, not the session ID", async () => {
            const offerResponse = await createOffer("authorization_code");
            const offerUri = new URL(
                new URL(offerResponse.body.uri).searchParams.get(
                    "credential_offer_uri",
                )!,
            );
            const offer = await request(app.getHttpServer())
                .get(offerUri.pathname)
                .expect(200);
            const issuerState =
                offer.body.grants.authorization_code.issuer_state;
            expect(issuerState).toBe(issuerStateOf(offerResponse.body.uri));
            expect(issuerState).not.toBe(offerResponse.body.session);
        });

        test("refuses a request object at PAR instead of ignoring it", async () => {
            const offerResponse = await createOffer("authorization_code");
            const response = await request(app.getHttpServer())
                .post("/issuers/root/authorize/par")
                .type("form")
                .send({
                    response_type: "code",
                    client_id: "wallet",
                    redirect_uri: redirectUri,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                    issuer_state: issuerStateOf(offerResponse.body.uri),
                    request: "eyJhbGciOiJFUzI1NiJ9.e30.sig",
                })
                .expect(400);
            expect(response.body.error).toBe("invalid_request");
        });

        test("returns authorization_details only when the authorization request carried them", async () => {
            const redeem = async (extra: Record<string, string>) => {
                const offerResponse = await createOffer("authorization_code");
                const code = await authorize(
                    issuerStateOf(offerResponse.body.uri),
                    extra,
                );
                return (
                    await token({
                        grant_type: "authorization_code",
                        code,
                        client_id: "wallet",
                        redirect_uri: redirectUri,
                        code_verifier: codeVerifier,
                    }).expect(200)
                ).body;
            };

            const byScope = await redeem({ scope: "pid-no-key" });
            expect(byScope.authorization_details).toBeUndefined();

            const byDetails = await redeem({
                authorization_details: JSON.stringify([
                    {
                        type: "openid_credential",
                        credential_configuration_id: "pid-no-key",
                    },
                ]),
            });
            expect(byDetails.authorization_details).toEqual([
                {
                    type: "openid_credential",
                    credential_configuration_id: "pid-no-key",
                    credential_identifiers: ["pid-no-key"],
                },
            ]);
        });

        test("limits a token requested by scope to the matching configurations", async () => {
            const other = "scoped-credential";
            await createScopedConfiguration(app, authToken, other);
            const grantedTo = async (code: string) => {
                const { body } = await token({
                    grant_type: "authorization_code",
                    code,
                    client_id: "wallet",
                    redirect_uri: redirectUri,
                    code_verifier: codeVerifier,
                }).expect(200);
                const details = decodeJwt(body.access_token)
                    .authorization_details as {
                    credential_configuration_id: string;
                }[];
                return {
                    accessToken: body.access_token as string,
                    scope: body.scope as string | undefined,
                    ids: details.map(
                        (detail) => detail.credential_configuration_id,
                    ),
                };
            };
            const offerBoth = async () => {
                const offer = await request(app.getHttpServer())
                    .post("/issuer/offer")
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .send({
                        response_type: "uri",
                        credentialConfigurationIds: ["pid-no-key", other],
                        flow: "authorization_code",
                    })
                    .expect(201);
                return issuerStateOf(offer.body.uri);
            };

            const byScope = await grantedTo(
                await authorize(await offerBoth(), {
                    scope: `openid ${other}`,
                }),
            );
            expect(byScope).toMatchObject({ scope: other, ids: [other] });
            // The scope and the authorization_details each count.
            const both = await grantedTo(
                await authorize(await offerBoth(), {
                    scope: other,
                    authorization_details: JSON.stringify([
                        {
                            type: "openid_credential",
                            credential_configuration_id: "pid-no-key",
                        },
                    ]),
                }),
            );
            expect(both.ids).toEqual(["pid-no-key", other]);
            // Without an offer (the issuer_state names none).
            const walletInitiated = await grantedTo(
                await authorize("no-offer", { scope: other }),
            );
            expect(walletInitiated.ids).toEqual([other]);

            const refused = await request(app.getHttpServer())
                .post("/issuers/root/vci/credential")
                .trustLocalhost()
                .set("Authorization", `Bearer ${walletInitiated.accessToken}`)
                .send({ credential_configuration_id: "pid-no-key" })
                .expect(400);
            expect(refused.body.error_description).toContain(
                "not authorized for credential_configuration_id 'pid-no-key'",
            );
        });

        test("refuses a scope that leaves nothing to grant", async () => {
            const offer = await createOffer("authorization_code");
            const par = (extra: Record<string, string>) =>
                request(app.getHttpServer())
                    .post("/issuers/root/authorize/par")
                    .type("form")
                    .send({
                        response_type: "code",
                        client_id: "wallet",
                        redirect_uri: redirectUri,
                        code_challenge: codeChallenge,
                        code_challenge_method: "S256",
                        ...extra,
                    });
            for (const extra of [{}, { scope: "openid" }] as Record<
                string,
                string
            >[]) {
                const response = await par(extra).expect(400);
                expect(response.body.error).toBe("invalid_scope");
            }
            // Unknown values are ignored, so the offer is granted.
            await par({
                issuer_state: issuerStateOf(offer.body.uri),
                scope: "openid",
            }).expect(201);
        });

        test("refuses authorization_details naming a configuration that is unknown or outside the offer", async () => {
            const par = (extra: Record<string, string>) =>
                request(app.getHttpServer())
                    .post("/issuers/root/authorize/par")
                    .type("form")
                    .send({
                        response_type: "code",
                        client_id: "wallet",
                        redirect_uri: redirectUri,
                        code_challenge: codeChallenge,
                        code_challenge_method: "S256",
                        ...extra,
                    });
            const details = (...ids: string[]) =>
                JSON.stringify(
                    ids.map((id) => ({
                        type: "openid_credential",
                        credential_configuration_id: id,
                    })),
                );

            // Issue #1847: an unknown configuration alone must not turn
            // into a token for the whole offer.
            for (const authorization_details of [
                details("does-not-exist"),
                details("pid-no-key", "does-not-exist"),
                JSON.stringify([{ type: "other" }]),
            ]) {
                const offerResponse = await createOffer("authorization_code");
                const response = await par({
                    issuer_state: issuerStateOf(offerResponse.body.uri),
                    authorization_details,
                }).expect(400);
                expect(response.body.error).toBe(
                    "invalid_authorization_details",
                );
            }

            // A configuration that exists but is not offered.
            const notOffered = await createOffer("authorization_code");
            const outside = await par({
                issuer_state: issuerStateOf(notOffered.body.uri),
                authorization_details: details("pid"),
            }).expect(400);
            expect(outside.body.error_description).toContain(
                "not in the credential offer",
            );

            // Without an offer, the configuration must exist.
            await par({ authorization_details: details("pid-no-key") }).expect(
                201,
            );
            const walletInitiated = await par({
                authorization_details: details("does-not-exist"),
            }).expect(400);
            expect(walletInitiated.body).toEqual({
                error: "invalid_authorization_details",
                error_description:
                    "Unknown credential configuration: does-not-exist",
            });
        });

        test("ignores unknown authorization request parameters and keeps the OIDC ones", async () => {
            const offerResponse = await createOffer("authorization_code");
            const parResponse = await request(app.getHttpServer())
                .post("/issuers/root/authorize/par")
                .type("form")
                .send({
                    response_type: "code",
                    client_id: "wallet",
                    redirect_uri: redirectUri,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                    issuer_state: issuerStateOf(offerResponse.body.uri),
                    nonce: "n-1",
                    prompt: "login",
                    max_age: "60",
                    acr_values: "loa-high",
                    client_secret: "never-stored",
                    foo_random: "x",
                })
                .expect(201);
            expect(parResponse.body.request_uri).toEqual(expect.any(String));

            // The authorization endpoint ignores unknown query parameters too.
            await request(app.getHttpServer())
                .get("/issuers/root/authorize")
                .query({
                    client_id: "wallet",
                    request_uri: parResponse.body.request_uri,
                    foo_random: "x",
                })
                .redirects(0)
                .expect(302);

            const session = (
                await request(app.getHttpServer())
                    .get(`/session/${offerResponse.body.session}`)
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .expect(200)
            ).body;
            expect(session.auth_queries).toMatchObject({
                nonce: "n-1",
                prompt: "login",
                max_age: 60,
                acr_values: "loa-high",
            });
            expect(session.auth_queries).not.toHaveProperty("foo_random");
            expect(session.auth_queries).not.toHaveProperty("client_secret");
        });

        test("bounds the OIDC parameters it stores", async () => {
            const issuerState = issuerStateOf(
                (await createOffer("authorization_code")).body.uri,
            );
            const par = (extra: Record<string, string>) =>
                request(app.getHttpServer())
                    .post("/issuers/root/authorize/par")
                    .type("form")
                    .send({
                        response_type: "code",
                        client_id: "wallet",
                        redirect_uri: redirectUri,
                        code_challenge: codeChallenge,
                        code_challenge_method: "S256",
                        issuer_state: issuerState,
                        ...extra,
                    });
            const refused = async (
                field: string,
                extra: Record<string, string>,
            ) => {
                const response = await par(extra).expect(400);
                expect(JSON.stringify(response.body)).toContain(field);
            };

            await par({ max_age: "0" }).expect(201);
            await par({ login_hint: "x".repeat(2048) }).expect(201);
            await par({ id_token_hint: "x".repeat(8192) }).expect(201);

            await refused("max_age", { max_age: "-1" });
            await refused("max_age", { max_age: "1.5" });
            await refused("max_age", { max_age: "soon" });
            await refused("login_hint", { login_hint: "x".repeat(2049) });
            await refused("id_token_hint", {
                id_token_hint: "x".repeat(8193),
            });
        });

        test("rejects an authorization code redeemed with the pre-authorized_code grant", async () => {
            const offerResponse = await createOffer("authorization_code");
            const code = await authorize(issuerStateOf(offerResponse.body.uri));

            const response = await token({
                grant_type:
                    "urn:ietf:params:oauth:grant-type:pre-authorized_code",
                "pre-authorized_code": code,
            }).expect(400);
            expect(response.body.error).toBe("invalid_grant");

            // The code stays redeemable by the client holding the code_verifier.
            await token({
                grant_type: "authorization_code",
                code,
                client_id: "wallet",
                redirect_uri: redirectUri,
                code_verifier: codeVerifier,
            }).expect(200);
        });

        test("rejects a pre-authorized code redeemed with the authorization_code grant", async () => {
            const offerResponse = await createOffer("pre_authorized_code");
            const client = new Openid4vciClient({
                callbacks: {
                    ...callbacks,
                    clientAuthentication: clientAuthenticationAnonymous(),
                },
            });
            const credentialOffer = await client.resolveCredentialOffer(
                offerResponse.body.uri,
            );
            const preAuthorizedCode =
                credentialOffer.grants?.[
                    "urn:ietf:params:oauth:grant-type:pre-authorized_code"
                ]?.["pre-authorized_code"];
            expect(preAuthorizedCode).toBeDefined();

            const response = await token({
                grant_type: "authorization_code",
                code: preAuthorizedCode!,
            }).expect(400);
            expect(response.body.error).toBe("invalid_grant");
        });

        test("starts no authorization for a pre-authorized offer", async () => {
            const offerResponse = await createOffer("pre_authorized_code");
            const response = await request(app.getHttpServer())
                .post("/issuers/root/authorize/par")
                .trustLocalhost()
                .send({
                    response_type: "code",
                    client_id: "wallet",
                    redirect_uri: redirectUri,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                    issuer_state: issuerStateOf(offerResponse.body.uri),
                })
                .expect(400);
            expect(response.body).toMatchObject({
                error: "invalid_request",
                error_description: "Invalid issuer_state",
            });
        });
    });
});
