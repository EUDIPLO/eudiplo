import "reflect-metadata";
import { readFileSync } from "node:fs";
import { INestApplication } from "@nestjs/common";
import {
    clientAuthenticationAnonymous,
    createDpopHeadersForRequest,
} from "@openid4vc/oauth2";
import {
    createKeyAttestationJwt,
    type NotificationEvent,
    Openid4vciClient,
    type Openid4vciRetrieveCredentialsError,
} from "@openid4vc/openid4vci";
import { digest } from "@owf/crypto";
import { Jwk, type JwsSignerJwk } from "@owf/jose";
import { X509Certificate } from "@peculiar/x509";
import { SdJwtVcInstance } from "@sd-jwt/sd-jwt-vc";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import nock from "nock";
import request from "supertest";
import { App } from "supertest/types";
import { DataSource } from "typeorm";
import { Agent, setGlobalDispatcher } from "undici";
import {
    afterAll,
    afterEach,
    beforeAll,
    describe,
    expect,
    test,
    vi,
} from "vitest";
import {
    type KmsSigningAlg,
    signingAlgSpec,
} from "../../src/crypto/key/domain/signing-algs.js";
import { KeyUsageType } from "../../src/crypto/key/types/key-usage-type.js";
import { buildClaims } from "../../src/issuer/configuration/credentials/utils/derive.js";
import { IssuanceDto } from "../../src/issuer/configuration/issuance/dto/issuance.dto.js";
import { Session } from "../../src/session/entities/session.entity.js";
import {
    certificateFailure,
    periodsOutside,
} from "../trust/attestation-certificate-periods.fixture.js";
import {
    callbacks,
    getSignJwsCallback,
    IssuanceTestContext,
    setupIssuanceTestApp,
} from "../utils.js";
import {
    createCredentialConfigCopy,
    createKeyChain,
    credentialConfigurationMetadata,
    deleteKeyChain,
    expectJwsSignedWithX5c,
} from "../utils-ec.js";
import {
    addX5cHeaderToKeyAttestationJwt,
    configureTrustedAttestationProvider,
    createMockTrustListJwt,
    generateSelfSignedCertificate,
} from "./attestation-trust-helpers.js";

setGlobalDispatcher(
    new Agent({
        connect: {
            rejectUnauthorized: false,
        },
    }),
);

async function resolveCredentialOffer(offerUri: string): Promise<any> {
    const client = new Openid4vciClient({
        callbacks: {
            ...callbacks,
            clientAuthentication: clientAuthenticationAnonymous(),
        },
    });

    return client.resolveCredentialOffer(offerUri);
}

describe("Issuance - Pre-authorized Code Flow", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let clientId: string;
    let ctx: IssuanceTestContext;

    const sdjwt = new SdJwtVcInstance({
        hasher: digest,
        hashAlg: "sha-256",
    });

    beforeAll(async () => {
        ctx = await setupIssuanceTestApp();
        app = ctx.app;
        authToken = ctx.authToken;
        clientId = ctx.clientId;
    });

    afterEach(() => {
        nock.cleanAll();
    });

    afterAll(async () => {
        await app?.close();
    });

    test("pre authorized code flow", async () => {
        const offerResponse = await request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "pre_authorized_code",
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

        console.log(credentialOffer.credential_issuer);

        const issuerMetadata = await client.resolveIssuerMetadata(
            credentialOffer.credential_issuer,
        );

        const { accessTokenResponse } =
            await client.retrievePreAuthorizedCodeAccessTokenFromOffer({
                credentialOffer,
                issuerMetadata,
            });
        // Pre-authorized codes keep authorization_details with
        // credential_identifiers in the token response.
        expect(accessTokenResponse.authorization_details).toEqual(
            credentialOffer.credential_configuration_ids.map((id) => ({
                type: "openid_credential",
                credential_configuration_id: id,
                credential_identifiers: [id],
            })),
        );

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
            proofs: {
                jwt: [proofJwt],
            },
        });
        await client.sendNotification({
            issuerMetadata,
            notification: {
                notificationId:
                    credentialResponse.credentialResponse.notification_id!,
                event: "credential_accepted",
            },
            accessToken: accessTokenResponse.access_token,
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

        // A notification_id that was not issued in the token's session
        const unknownNotification = await request(app.getHttpServer())
            .post(
                new URL(issuerMetadata.credentialIssuer.notification_endpoint!)
                    .pathname,
            )
            .trustLocalhost()
            .set("Authorization", `Bearer ${accessTokenResponse.access_token}`)
            .send({ notification_id: "unknown", event: "credential_accepted" });
        expect(unknownNotification.status).toBe(400);
        expect(unknownNotification.body).toMatchObject({
            error: "invalid_notification_id",
        });

        // A request the endpoint does not understand answers its own error
        // code, with a token; without one, only the missing token is told.
        const notify = (authorization?: string) => {
            const post = request(app.getHttpServer())
                .post(
                    new URL(
                        issuerMetadata.credentialIssuer.notification_endpoint!,
                    ).pathname,
                )
                .trustLocalhost();
            if (authorization) post.set("Authorization", authorization);
            return post.send({ notification_id: "unknown", event: "opened" });
        };
        const unknownEvent = await notify(
            `Bearer ${accessTokenResponse.access_token}`,
        );
        expect(unknownEvent.status).toBe(400);
        expect(unknownEvent.body).toMatchObject({
            error: "invalid_notification_request",
            error_description: expect.stringContaining("event"),
        });
        const withoutToken = await notify();
        expect(withoutToken.status).toBe(401);
        expect(withoutToken.headers["www-authenticate"]).toBeDefined();
    });

    test("rejects a replayed DPoP proof at the credential endpoint", async () => {
        const offerResponse = await request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "pre_authorized_code",
            })
            .expect(201);

        const holderKeyPair = await generateKeyPair("ES256", {
            extractable: true,
        });
        const holderPrivateKeyJwk = await exportJWK(holderKeyPair.privateKey);
        const holderPublicKeyJwk = await exportJWK(holderKeyPair.publicKey);
        const signJws = getSignJwsCallback([holderPrivateKeyJwk as Jwk]);
        const holderSigner = {
            method: "jwk",
            alg: "ES256",
            publicJwk: holderPublicKeyJwk,
        } as JwsSignerJwk;

        const client = new Openid4vciClient({
            callbacks: {
                ...callbacks,
                clientAuthentication: clientAuthenticationAnonymous(),
                signJws,
            },
        });
        const credentialOffer = await client.resolveCredentialOffer(
            offerResponse.body.uri,
        );
        const issuerMetadata = await client.resolveIssuerMetadata(
            credentialOffer.credential_issuer,
        );
        const { accessTokenResponse } =
            await client.retrievePreAuthorizedCodeAccessTokenFromOffer({
                credentialOffer,
                issuerMetadata,
                dpop: { signer: holderSigner },
            });
        expect(accessTokenResponse.token_type).toBe("DPoP");
        const accessToken = accessTokenResponse.access_token;

        const credentialEndpoint =
            issuerMetadata.credentialIssuer.credential_endpoint;
        const { DPoP: dpopProof } = await createDpopHeadersForRequest({
            request: { method: "POST", url: credentialEndpoint },
            signer: holderSigner,
            accessToken,
            callbacks: { ...callbacks, signJws },
        });

        // Each request carries a fresh key proof, so only the DPoP proof repeats.
        const credentialRequest = async () => {
            const { c_nonce } = await client.requestNonce({ issuerMetadata });
            const { jwt } = await client.createCredentialRequestJwtProof({
                issuerMetadata,
                signer: holderSigner,
                clientId,
                issuedAt: new Date(),
                credentialConfigurationId:
                    credentialOffer.credential_configuration_ids[0],
                nonce: c_nonce,
            });
            return request(app.getHttpServer())
                .post(new URL(credentialEndpoint).pathname)
                .trustLocalhost()
                .set("Authorization", `DPoP ${accessToken}`)
                .set("DPoP", dpopProof)
                .send({
                    credential_configuration_id:
                        credentialOffer.credential_configuration_ids[0],
                    proofs: { jwt: [jwt] },
                });
        };

        const first = await credentialRequest();
        expect(first.status).toBe(200);
        expect(first.body.credentials).toHaveLength(1);

        const replay = await credentialRequest();
        expect(replay.status).toBe(401);
        expect(replay.headers["www-authenticate"]).toContain("DPoP");
        // RFC 9449 Section 7.1: the proof was refused, not the token.
        expect(replay.headers["www-authenticate"]).toContain(
            'error="invalid_dpop_proof"',
        );
        expect(replay.body).toMatchObject({
            error: "invalid_dpop_proof",
            error_description: expect.stringContaining("has already been used"),
        });
    });

    test.each([
        [
            "notification",
            { notification_id: "n", event: "credential_accepted" },
        ],
        ["deferred_credential", { transaction_id: "t" }],
    ])(
        "answers an invalid access token at the %s endpoint with 401",
        async (endpoint, body) => {
            const response = await request(app.getHttpServer())
                .post(`/issuers/root/vci/${endpoint}`)
                .trustLocalhost()
                .set("Authorization", "Bearer not-a-valid-token")
                .send(body);
            expect(response.status).toBe(401);
            expect(response.body).toMatchObject({ error: "invalid_token" });
            expect(response.headers["www-authenticate"]).toContain(
                'error="invalid_token"',
            );
        },
    );

    test("rejects a pre-authorized code after the session lifetime", async () => {
        const offerResponse = await request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "pre_authorized_code",
            })
            .expect(201);

        // Backdate the session beyond the default session TTL (24 h).
        await app
            .get(DataSource)
            .getRepository(Session)
            .update(offerResponse.body.session, {
                createdAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
            });

        const client = new Openid4vciClient({
            callbacks: {
                ...callbacks,
                clientAuthentication: clientAuthenticationAnonymous(),
            },
        });
        const credentialOffer = await client.resolveCredentialOffer(
            offerResponse.body.uri,
        );
        const issuerMetadata = await client.resolveIssuerMetadata(
            credentialOffer.credential_issuer,
        );
        const error = await client
            .retrievePreAuthorizedCodeAccessTokenFromOffer({
                credentialOffer,
                issuerMetadata,
            })
            .then(
                () => undefined,
                (err) => err.errorResponse,
            );
        expect(error).toMatchObject({
            error: "invalid_grant",
            error_description: "Expired 'pre-authorized_code' provided",
        });
    });

    test("a right tx_code after a wrong one gets the token, and only the wrong one is counted", async () => {
        const offerResponse = await request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "pre_authorized_code",
                tx_code: "1234",
            })
            .expect(201);
        const client = new Openid4vciClient({
            callbacks: {
                ...callbacks,
                clientAuthentication: clientAuthenticationAnonymous(),
            },
        });
        const credentialOffer = await client.resolveCredentialOffer(
            offerResponse.body.uri,
        );
        const issuerMetadata = await client.resolveIssuerMetadata(
            credentialOffer.credential_issuer,
        );
        const token = (txCode: string) =>
            client.retrievePreAuthorizedCodeAccessTokenFromOffer({
                credentialOffer,
                issuerMetadata,
                txCode,
            });

        await expect(token("0000")).rejects.toMatchObject({
            errorResponse: {
                error: "invalid_grant",
                error_description: "Invalid 'tx_code' provided",
            },
        });
        const { accessTokenResponse } = await token("1234");
        expect(accessTokenResponse.access_token).toBeDefined();

        const session = await request(app.getHttpServer())
            .get(`/session/${offerResponse.body.session}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(session.body.txCodeFailedAttempts).toBe(1);
    });

    test("locks the pre-authorized code after repeated wrong tx_code attempts", async () => {
        const offerResponse = await request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "pre_authorized_code",
                tx_code: "1234",
            })
            .expect(201);

        const client = new Openid4vciClient({
            callbacks: {
                ...callbacks,
                clientAuthentication: clientAuthenticationAnonymous(),
            },
        });
        const credentialOffer = await client.resolveCredentialOffer(
            offerResponse.body.uri,
        );
        const issuerMetadata = await client.resolveIssuerMetadata(
            credentialOffer.credential_issuer,
        );
        const tokenError = (txCode: string) =>
            client
                .retrievePreAuthorizedCodeAccessTokenFromOffer({
                    credentialOffer,
                    issuerMetadata,
                    txCode,
                })
                .then(
                    () => undefined,
                    (error) => error.errorResponse,
                );

        const lockedDescription =
            "Too many failed tx_code attempts. The pre-authorized code has been invalidated.";
        const responses: Array<{ error?: string; error_description?: string }> =
            [];
        // The default limit is 5 attempts; stop as soon as the code is locked.
        for (let attempt = 0; attempt < 10; attempt++) {
            const response = await tokenError("0000");
            responses.push(response);
            if (response?.error_description === lockedDescription) break;
        }

        expect(responses.at(-1)).toMatchObject({
            error: "invalid_grant",
            error_description: lockedDescription,
        });
        expect(responses.length).toBeLessThan(10);
        for (const response of responses.slice(0, -1)) {
            expect(response).toMatchObject({ error: "invalid_grant" });
        }
        // Once locked, even the correct transaction code is rejected.
        await expect(tokenError("1234")).resolves.toMatchObject({
            error: "invalid_grant",
            error_description: lockedDescription,
        });
    });

    test("pre authorized code flow with attestation proof type", async () => {
        const trust = await configureTrustedAttestationProvider(app, authToken);
        try {
            const offerResponse = await request(app.getHttpServer())
                .post("/issuer/offer")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    response_type: "uri",
                    credentialConfigurationIds: ["pid-no-key"],
                    flow: "pre_authorized_code",
                })
                .expect(201);

            const attestationSignerKeyPair = trust.provider;
            const attestationSignerPrivateJwk = await exportJWK(
                attestationSignerKeyPair.privateKey,
            );
            const attestationSignerPublicJwk = await exportJWK(
                attestationSignerKeyPair.publicKey,
            );

            const attestedHolderKeyPair = await generateKeyPair("ES256", {
                extractable: true,
            });
            const attestedHolderPublicJwk = await exportJWK(
                attestedHolderKeyPair.publicKey,
            );

            const client = new Openid4vciClient({
                callbacks: {
                    ...callbacks,
                    clientAuthentication: clientAuthenticationAnonymous(),
                    signJws: getSignJwsCallback([
                        attestationSignerPrivateJwk as Jwk,
                    ]),
                },
            });

            const credentialOffer = await client.resolveCredentialOffer(
                offerResponse.body.uri,
            );
            const issuerMetadata = await client.resolveIssuerMetadata(
                credentialOffer.credential_issuer,
            );

            const { accessTokenResponse } =
                await client.retrievePreAuthorizedCodeAccessTokenFromOffer({
                    credentialOffer,
                    issuerMetadata,
                });

            const nonceResponse = await client.requestNonce({ issuerMetadata });

            const attestationJwt = await createKeyAttestationJwt({
                callbacks: {
                    ...callbacks,
                    signJws: getSignJwsCallback([
                        attestationSignerPrivateJwk as Jwk,
                    ]),
                },
                signer: {
                    method: "jwk",
                    alg: "ES256",
                    publicJwk: attestationSignerPublicJwk,
                } as JwsSignerJwk,
                issuedAt: new Date(),
                use: "proof_type.attestation",
                attestedKeys: [attestedHolderPublicJwk as Jwk],
                nonce: nonceResponse.c_nonce,
            });

            const credentialResponse = await client.retrieveCredentials({
                accessToken: accessTokenResponse.access_token,
                credentialConfigurationId:
                    credentialOffer.credential_configuration_ids[0],
                issuerMetadata,
                proofs: {
                    attestation: [
                        await addX5cHeaderToKeyAttestationJwt(
                            attestationJwt,
                            trust.provider.privateKey,
                            trust.provider.certificate,
                        ),
                    ],
                },
            });

            expect(
                credentialResponse.credentialResponse.credentials,
            ).toBeDefined();
            expect(
                credentialResponse.credentialResponse.credentials?.length,
            ).toBeGreaterThan(0);
        } finally {
            await trust.restore();
        }
    });

    test("rejects credential request containing both jwt and attestation proofs", async () => {
        const offerResponse = await request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "pre_authorized_code",
            })
            .expect(201);

        const holderKeyPair = await generateKeyPair("ES256", {
            extractable: true,
        });
        const holderPrivateKeyJwk = await exportJWK(holderKeyPair.privateKey);
        const holderPublicKeyJwk = await exportJWK(holderKeyPair.publicKey);

        const attestationSignerKeyPair = await generateKeyPair("ES256", {
            extractable: true,
        });
        const attestationSignerPrivateJwk = await exportJWK(
            attestationSignerKeyPair.privateKey,
        );
        const attestationSignerPublicJwk = await exportJWK(
            attestationSignerKeyPair.publicKey,
        );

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

        const { accessTokenResponse } =
            await client.retrievePreAuthorizedCodeAccessTokenFromOffer({
                credentialOffer,
                issuerMetadata,
            });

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

        const attestationJwt = await createKeyAttestationJwt({
            callbacks: {
                ...callbacks,
                signJws: getSignJwsCallback([
                    attestationSignerPrivateJwk as Jwk,
                ]),
            },
            signer: {
                method: "jwk",
                alg: "ES256",
                publicJwk: attestationSignerPublicJwk,
            } as JwsSignerJwk,
            issuedAt: new Date(),
            use: "proof_type.attestation",
            attestedKeys: [holderPublicKeyJwk as Jwk],
            nonce: nonceResponse.c_nonce,
        });

        await expect(
            client.retrieveCredentials({
                accessToken: accessTokenResponse.access_token,
                credentialConfigurationId:
                    credentialOffer.credential_configuration_ids[0],
                issuerMetadata,
                proofs: {
                    jwt: [proofJwt],
                    attestation: [attestationJwt],
                },
            }),
        ).rejects.toThrow();
    });

    describe("answers a key proof the issuer cannot use with invalid_proof", () => {
        const b64 = (value: unknown) =>
            Buffer.from(JSON.stringify(value)).toString("base64url");

        /** A pre-authorized access token, a fresh c_nonce and the audience. */
        const prepare = async () => {
            const offerResponse = await request(app.getHttpServer())
                .post("/issuer/offer")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    response_type: "uri",
                    credentialConfigurationIds: ["pid-no-key"],
                    flow: "pre_authorized_code",
                })
                .expect(201);
            const client = new Openid4vciClient({
                callbacks: {
                    ...callbacks,
                    clientAuthentication: clientAuthenticationAnonymous(),
                },
            });
            const credentialOffer = await client.resolveCredentialOffer(
                offerResponse.body.uri,
            );
            const issuerMetadata = await client.resolveIssuerMetadata(
                credentialOffer.credential_issuer,
            );
            const { accessTokenResponse } =
                await client.retrievePreAuthorizedCodeAccessTokenFromOffer({
                    credentialOffer,
                    issuerMetadata,
                });
            const { c_nonce: nonce } = await client.requestNonce({
                issuerMetadata,
            });
            return {
                issuerMetadata,
                accessToken: accessTokenResponse.access_token,
                nonce,
                audience: credentialOffer.credential_issuer,
                credentialConfigurationId:
                    credentialOffer.credential_configuration_ids[0],
            };
        };

        const holderHeader = async () => {
            const holder = await generateKeyPair("ES256", {
                extractable: true,
            });
            return {
                holder,
                jwk: await exportJWK(holder.publicKey),
            };
        };

        const payloadOf = (nonce: string, audience: string) => ({
            aud: audience,
            iat: Math.floor(Date.now() / 1000),
            nonce,
        });

        const proofs: Record<
            string,
            (nonce: string, audience: string) => Promise<string>
        > = {
            "alg none with an empty signature": async (nonce, audience) => {
                const { jwk } = await holderHeader();
                return `${b64({ alg: "none", typ: "openid4vci-proof+jwt", jwk })}.${b64(payloadOf(nonce, audience))}.`;
            },
            "alg none with a signature": async (nonce, audience) => {
                const { jwk } = await holderHeader();
                return `${b64({ alg: "none", typ: "openid4vci-proof+jwt", jwk })}.${b64(payloadOf(nonce, audience))}.AAAA`;
            },
            "no alg": async (nonce, audience) => {
                const { jwk } = await holderHeader();
                return `${b64({ typ: "openid4vci-proof+jwt", jwk })}.${b64(payloadOf(nonce, audience))}.AAAA`;
            },
            "a value that is not a JWT": async () => "not-a-jwt",
            "a JWT with only two parts": async (nonce, audience) => {
                const { jwk } = await holderHeader();
                return `${b64({ alg: "ES256", typ: "openid4vci-proof+jwt", jwk })}.${b64(payloadOf(nonce, audience))}`;
            },
            "an unsupported typ": async (nonce, audience) => {
                const { holder, jwk } = await holderHeader();
                return new SignJWT({ nonce })
                    .setProtectedHeader({ alg: "ES256", typ: "JWT", jwk })
                    .setAudience(audience)
                    .setIssuedAt()
                    .sign(holder.privateKey);
            },
            HS256: async (nonce, audience) =>
                new SignJWT({ nonce })
                    .setProtectedHeader({
                        alg: "HS256",
                        typ: "openid4vci-proof+jwt",
                    })
                    .setAudience(audience)
                    .setIssuedAt()
                    .sign(new Uint8Array(32)),
        };

        const notCompact = [
            "alg none with an empty signature",
            "a value that is not a JWT",
            "a JWT with only two parts",
        ];

        test.each(Object.keys(proofs))("%s", async (name) => {
            const {
                issuerMetadata,
                accessToken,
                nonce,
                audience,
                credentialConfigurationId,
            } = await prepare();
            const response = await request(app.getHttpServer())
                .post(
                    new URL(issuerMetadata.credentialIssuer.credential_endpoint)
                        .pathname,
                )
                .trustLocalhost()
                .set("Authorization", `Bearer ${accessToken}`)
                .send({
                    credential_configuration_id: credentialConfigurationId,
                    proofs: { jwt: [await proofs[name](nonce, audience)] },
                });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("invalid_proof");
            // The library refuses these as malformed requests, see issue #1619.
            if (notCompact.includes(name)) {
                expect(response.body.error_description).toBe(
                    "A key proof of type 'jwt' is not a signed compact JWT",
                );
            }
        });

        test("describes a request that does not match the schema in the allowed characters", async () => {
            const { issuerMetadata, accessToken, credentialConfigurationId } =
                await prepare();
            const wellFormed = "aGVhZA.Ym9keQ.c2ln";
            const response = await request(app.getHttpServer())
                .post(
                    new URL(issuerMetadata.credentialIssuer.credential_endpoint)
                        .pathname,
                )
                .trustLocalhost()
                .set("Authorization", `Bearer ${accessToken}`)
                .send({
                    credential_configuration_id: credentialConfigurationId,
                    proofs: { jwt: [wellFormed], attestation: [wellFormed] },
                });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("invalid_credential_request");
            // OID4VCI 1.0 Section 8.3.1.2: no line breaks, quotes or backslashes
            expect(response.body.error_description).toMatch(
                /^[\x20-\x21\x23-\x5B\x5D-\x7E]+$/,
            );
        });
    });

    test("rejects attestation proof without x5c when trust list validation is configured", async () => {
        const trustListUrl = "http://localhost:8787/key-attestation-trust-list";
        const trustListSigningCert = await generateSelfSignedCertificate();
        const currentConfig = await request(app.getHttpServer())
            .get("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);

        await request(app.getHttpServer())
            .post("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                ...currentConfig.body,
                walletProviderTrustLists: [
                    {
                        url: trustListUrl,
                        verifierX509Der:
                            trustListSigningCert.certificate.toString("base64"),
                    },
                ],
            } as IssuanceDto)
            .expect(201);

        try {
            const offerResponse = await request(app.getHttpServer())
                .post("/issuer/offer")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    response_type: "uri",
                    credentialConfigurationIds: ["pid-no-key"],
                    flow: "pre_authorized_code",
                })
                .expect(201);

            const attestationSignerKeyPair = await generateKeyPair("ES256", {
                extractable: true,
            });
            const attestationSignerPrivateJwk = await exportJWK(
                attestationSignerKeyPair.privateKey,
            );
            const attestationSignerPublicJwk = await exportJWK(
                attestationSignerKeyPair.publicKey,
            );
            const attestedHolderKeyPair = await generateKeyPair("ES256", {
                extractable: true,
            });
            const attestedHolderPublicJwk = await exportJWK(
                attestedHolderKeyPair.publicKey,
            );

            const client = new Openid4vciClient({
                callbacks: {
                    ...callbacks,
                    clientAuthentication: clientAuthenticationAnonymous(),
                    signJws: getSignJwsCallback([
                        attestationSignerPrivateJwk as Jwk,
                    ]),
                },
            });
            const credentialOffer = await client.resolveCredentialOffer(
                offerResponse.body.uri,
            );
            const issuerMetadata = await client.resolveIssuerMetadata(
                credentialOffer.credential_issuer,
            );

            const { accessTokenResponse } =
                await client.retrievePreAuthorizedCodeAccessTokenFromOffer({
                    credentialOffer,
                    issuerMetadata,
                });

            const nonceResponse = await client.requestNonce({ issuerMetadata });

            const attestationJwt = await createKeyAttestationJwt({
                callbacks: {
                    ...callbacks,
                    signJws: getSignJwsCallback([
                        attestationSignerPrivateJwk as Jwk,
                    ]),
                },
                signer: {
                    method: "jwk",
                    alg: "ES256",
                    publicJwk: attestationSignerPublicJwk,
                } as JwsSignerJwk,
                issuedAt: new Date(),
                use: "proof_type.attestation",
                attestedKeys: [attestedHolderPublicJwk as Jwk],
                nonce: nonceResponse.c_nonce,
            });

            await expect(
                client.retrieveCredentials({
                    accessToken: accessTokenResponse.access_token,
                    credentialConfigurationId:
                        credentialOffer.credential_configuration_ids[0],
                    issuerMetadata,
                    proofs: {
                        attestation: [attestationJwt],
                    },
                }),
            ).rejects.toThrow(
                // @openid4vc/openid4vci refuses an attestation signed with a jwk
                // header before EUDIPLO checks for x5c.
                /signer method\(s\) that are not allowed/,
            );
        } finally {
            await request(app.getHttpServer())
                .post("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send(currentConfig.body as IssuanceDto)
                .expect(201);
        }
    });

    test.each(["jwt", "attestation"] as const)(
        "enforces configured trust list for attestation proof x5c chains (%s)",
        async (proofType) => {
            const trustListUrl =
                "http://localhost:8787/key-attestation-trust-list";
            // A second list names a provider whose certificate has expired.
            const expiredListUrl =
                "http://localhost:8787/key-attestation-trust-list-expired";
            const trustListSigningCert = await generateSelfSignedCertificate();
            const currentConfig = await request(app.getHttpServer())
                .get("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);

            await request(app.getHttpServer())
                .post("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    ...currentConfig.body,
                    walletProviderTrustLists: [
                        trustListUrl,
                        expiredListUrl,
                    ].map((url) => ({
                        url,
                        verifierX509Der:
                            trustListSigningCert.certificate.toString("base64"),
                    })),
                } as IssuanceDto)
                .expect(201);

            try {
                const trustedWalletProviderCert =
                    await generateSelfSignedCertificate();
                const untrustedWalletProviderCert =
                    await generateSelfSignedCertificate();
                const expiredWalletProviderCert =
                    await generateSelfSignedCertificate(
                        periodsOutside.expired(),
                    );
                const trustListJwt = await createMockTrustListJwt(
                    trustListSigningCert,
                    trustedWalletProviderCert.certificate,
                );

                nock("http://localhost:8787")
                    .persist()
                    .get("/key-attestation-trust-list")
                    .reply(200, trustListJwt, {
                        "Content-Type": "application/jwt",
                    });
                nock("http://localhost:8787")
                    .persist()
                    .get("/key-attestation-trust-list-expired")
                    .reply(
                        200,
                        await createMockTrustListJwt(
                            trustListSigningCert,
                            expiredWalletProviderCert.certificate,
                        ),
                        { "Content-Type": "application/jwt" },
                    );

                const issueCredentialWithAttestation = async (attestationCert: {
                    certificate: X509Certificate;
                    privateKey: CryptoKey;
                    publicKey: CryptoKey;
                }) => {
                    const offerResponse = await request(app.getHttpServer())
                        .post("/issuer/offer")
                        .trustLocalhost()
                        .set("Authorization", `Bearer ${authToken}`)
                        .send({
                            response_type: "uri",
                            credentialConfigurationIds: ["pid-no-key"],
                            flow: "pre_authorized_code",
                        })
                        .expect(201);

                    const attestationSignerPrivateJwk = await exportJWK(
                        attestationCert.privateKey,
                    );
                    const attestationSignerPublicJwk = await exportJWK(
                        attestationCert.publicKey,
                    );
                    const attestedHolderKeyPair = await generateKeyPair(
                        "ES256",
                        {
                            extractable: true,
                        },
                    );
                    const attestedHolderPublicJwk = await exportJWK(
                        attestedHolderKeyPair.publicKey,
                    );

                    const client = new Openid4vciClient({
                        callbacks: {
                            ...callbacks,
                            clientAuthentication:
                                clientAuthenticationAnonymous(),
                        },
                    });
                    const credentialOffer = await client.resolveCredentialOffer(
                        offerResponse.body.uri,
                    );
                    const issuerMetadata = await client.resolveIssuerMetadata(
                        credentialOffer.credential_issuer,
                    );

                    const { accessTokenResponse } =
                        await client.retrievePreAuthorizedCodeAccessTokenFromOffer(
                            {
                                credentialOffer,
                                issuerMetadata,
                            },
                        );

                    const nonceResponse = await client.requestNonce({
                        issuerMetadata,
                    });

                    const attestationJwt = await createKeyAttestationJwt({
                        callbacks: {
                            ...callbacks,
                            signJws: getSignJwsCallback([
                                attestationSignerPrivateJwk as Jwk,
                            ]),
                        },
                        signer: {
                            method: "jwk",
                            alg: "ES256",
                            publicJwk: attestationSignerPublicJwk,
                        } as JwsSignerJwk,
                        issuedAt: new Date(),
                        use:
                            proofType === "jwt"
                                ? "proof_type.jwt"
                                : "proof_type.attestation",
                        expiresAt: new Date(Date.now() + 300_000),
                        attestedKeys: [attestedHolderPublicJwk as Jwk],
                        nonce: nonceResponse.c_nonce,
                    });

                    const attestationJwtWithX5c =
                        await addX5cHeaderToKeyAttestationJwt(
                            attestationJwt,
                            attestationCert.privateKey,
                            attestationCert.certificate,
                        );

                    const proofs =
                        proofType === "jwt"
                            ? {
                                  jwt: [
                                      await new SignJWT({
                                          nonce: nonceResponse.c_nonce,
                                      })
                                          .setProtectedHeader({
                                              alg: "ES256",
                                              typ: "openid4vci-proof+jwt",
                                              jwk: attestedHolderPublicJwk,
                                              key_attestation:
                                                  attestationJwtWithX5c,
                                          })
                                          .setAudience(
                                              credentialOffer.credential_issuer,
                                          )
                                          .setIssuedAt()
                                          .sign(
                                              attestedHolderKeyPair.privateKey,
                                          ),
                                  ],
                              }
                            : { attestation: [attestationJwtWithX5c] };

                    return client.retrieveCredentials({
                        accessToken: accessTokenResponse.access_token,
                        credentialConfigurationId:
                            credentialOffer.credential_configuration_ids[0],
                        issuerMetadata,
                        proofs,
                    });
                };

                await expect(
                    issueCredentialWithAttestation(untrustedWalletProviderCert),
                ).rejects.toThrow();
                await expect(
                    issueCredentialWithAttestation(
                        expiredWalletProviderCert,
                    ).then(
                        () => {
                            throw new Error(
                                "Expected the credential request to fail",
                            );
                        },
                        (error: Openid4vciRetrieveCredentialsError) =>
                            error.response.credentialErrorResponseResult?.data,
                    ),
                ).resolves.toEqual({
                    error: "invalid_proof",
                    error_description: expect.stringContaining(
                        `Attestation proof certificate chain is not valid: ${certificateFailure("Signing", "expired")}`,
                    ),
                });

                const credentialResponse = await issueCredentialWithAttestation(
                    trustedWalletProviderCert,
                );
                expect(
                    credentialResponse.credentialResponse.credentials?.length,
                ).toBeGreaterThan(0);
            } finally {
                await request(app.getHttpServer())
                    .post("/issuer/config")
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .send(currentConfig.body as IssuanceDto)
                    .expect(201);
            }
        },
    );

    test("enforces attestation-only proof policy per credential config", async () => {
        const baseConfigResponse = await request(app.getHttpServer())
            .get("/issuer/credentials/pid-no-key")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);

        const attestationOnlyConfigId = `pid-attestation-only-${Date.now()}`;
        const baseConfig = baseConfigResponse.body;

        await request(app.getHttpServer())
            .post("/issuer/credentials")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                id: attestationOnlyConfigId,
                description: baseConfig.description,
                config: {
                    ...baseConfig.config,
                    proofTypesSupported: ["attestation"],
                },
                fields: baseConfig.fields,
                attributeProviderId: baseConfig.attributeProviderId,
                webhookEndpointId: baseConfig.webhookEndpointId,
                vct: baseConfig.vct,
                keyBinding: baseConfig.keyBinding,
                keyChainId: baseConfig.keyChainId,
                embeddedDisclosurePolicy: baseConfig.embeddedDisclosurePolicy,
                schemaMeta: baseConfig.schemaMeta,
                iaeActions: baseConfig.iaeActions,
            })
            .expect(201);

        try {
            const offerResponse = await request(app.getHttpServer())
                .post("/issuer/offer")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    response_type: "uri",
                    credentialConfigurationIds: [attestationOnlyConfigId],
                    flow: "pre_authorized_code",
                })
                .expect(201);

            const holderKeyPair = await generateKeyPair("ES256", {
                extractable: true,
            });
            const holderPrivateKeyJwk = await exportJWK(
                holderKeyPair.privateKey,
            );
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

            const supportedConfig =
                issuerMetadata.credentialIssuer
                    .credential_configurations_supported[
                    attestationOnlyConfigId
                ];
            expect(
                supportedConfig.proof_types_supported.attestation,
            ).toBeDefined();
            expect(supportedConfig.proof_types_supported.jwt).toBeUndefined();

            const nonceResponse = await client.requestNonce({ issuerMetadata });

            await expect(
                client.createCredentialRequestJwtProof({
                    issuerMetadata,
                    signer: {
                        method: "jwk",
                        alg: "ES256",
                        publicJwk: holderPublicKeyJwk,
                    } as JwsSignerJwk,
                    clientId,
                    issuedAt: new Date(),
                    credentialConfigurationId: attestationOnlyConfigId,
                    nonce: nonceResponse.c_nonce,
                }),
            ).rejects.toThrow();
        } finally {
            const deleteResponse = await request(app.getHttpServer())
                .delete(`/issuer/credentials/${attestationOnlyConfigId}`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`);

            expect([200, 204]).toContain(deleteResponse.status);
        }
    });

    // Issue #1625: an SD-JWT VC without key binding publishes no proof types
    // (OpenID4VCI 1.0 Section 12.2.4), so `proofs` is optional (Section 8.2).
    test("issues an SD-JWT VC without key binding without proofs and ignores proofs sent anyway", async () => {
        const baseConfig = (
            await request(app.getHttpServer())
                .get("/issuer/credentials/pid-no-key")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200)
        ).body;
        const configId = `pid-unbound-${Date.now()}`;
        await request(app.getHttpServer())
            .post("/issuer/credentials")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                id: configId,
                config: baseConfig.config,
                fields: baseConfig.fields,
                vct: baseConfig.vct,
                keyBinding: false,
                ...(baseConfig.keyChainId && {
                    keyChainId: baseConfig.keyChainId,
                }),
            })
            .expect(201);

        try {
            const metadata = await credentialConfigurationMetadata(
                app,
                configId,
            );
            expect(metadata).not.toHaveProperty(
                "cryptographic_binding_methods_supported",
            );
            expect(metadata).not.toHaveProperty("proof_types_supported");
            // Key-bound configurations keep both.
            const bound = await credentialConfigurationMetadata(
                app,
                "pid-no-key",
            );
            expect(bound.cryptographic_binding_methods_supported).toEqual([
                "jwk",
            ]);
            expect(bound.proof_types_supported.jwt).toBeDefined();

            const offerResponse = await request(app.getHttpServer())
                .post("/issuer/offer")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    response_type: "uri",
                    credentialConfigurationIds: [configId],
                    flow: "pre_authorized_code",
                })
                .expect(201);

            const holderKeyPair = await generateKeyPair("ES256", {
                extractable: true,
            });
            const holderPrivateKeyJwk = await exportJWK(
                holderKeyPair.privateKey,
            );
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
            const { accessTokenResponse } =
                await client.retrievePreAuthorizedCodeAccessTokenFromOffer({
                    credentialOffer,
                    issuerMetadata,
                });
            const unboundPayload = async (response: {
                credentialResponse: { credentials?: unknown[] };
            }) => {
                expect(response.credentialResponse.credentials).toHaveLength(1);
                const credential: string = (
                    response.credentialResponse.credentials?.[0] as any
                ).credential;
                return (await sdjwt.decode(credential)).jwt?.payload as Record<
                    string,
                    unknown
                >;
            };

            // Without proofs: one credential bound to no key.
            const withoutProofs = await client.retrieveCredentials({
                accessToken: accessTokenResponse.access_token,
                credentialConfigurationId: configId,
                issuerMetadata,
            });
            const payload = await unboundPayload(withoutProofs);
            expect(payload.vct).toBe(baseConfig.vct);
            expect(payload).not.toHaveProperty("cnf");
            await expect(
                client.sendNotification({
                    issuerMetadata,
                    notification: {
                        notificationId:
                            withoutProofs.credentialResponse.notification_id!,
                        event: "credential_accepted",
                    },
                    accessToken: accessTokenResponse.access_token,
                }),
            ).resolves.toMatchObject({ ok: true });

            // Proofs sent anyway are ignored, even with a nonce EUDIPLO never
            // issued: they neither bind the credential nor add credentials.
            const { jwt: proofJwt } =
                await client.createCredentialRequestJwtProof({
                    issuerMetadata,
                    signer: {
                        method: "jwk",
                        alg: "ES256",
                        publicJwk: holderPublicKeyJwk,
                    } as JwsSignerJwk,
                    clientId,
                    issuedAt: new Date(),
                    credentialConfigurationId: configId,
                    nonce: "not-issued-by-eudiplo",
                });
            const withProofs = await client.retrieveCredentials({
                accessToken: accessTokenResponse.access_token,
                credentialConfigurationId: configId,
                issuerMetadata,
                proofs: { jwt: [proofJwt] },
            });
            expect(await unboundPayload(withProofs)).not.toHaveProperty("cnf");

            // Also more of them than the published batch size allows.
            const surplusProofs = await request(app.getHttpServer())
                .post(
                    new URL(issuerMetadata.credentialIssuer.credential_endpoint)
                        .pathname,
                )
                .trustLocalhost()
                .set(
                    "Authorization",
                    `Bearer ${accessTokenResponse.access_token}`,
                )
                .send({
                    credential_configuration_id: configId,
                    proofs: { jwt: Array(20).fill(proofJwt) },
                });
            expect(surplusProofs.status, surplusProofs.text).toBe(200);
            expect(
                await unboundPayload({
                    credentialResponse: surplusProofs.body,
                }),
            ).not.toHaveProperty("cnf");
        } finally {
            await request(app.getHttpServer())
                .delete(`/issuer/credentials/${configId}`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`);
        }
    });

    test("enforces the key attestation requirements of the credential configuration", async () => {
        const trust = await configureTrustedAttestationProvider(app, authToken);
        const baseConfig = (
            await request(app.getHttpServer())
                .get("/issuer/credentials/pid-no-key")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200)
        ).body;
        const configId = `pid-key-attestation-${Date.now()}`;
        await request(app.getHttpServer())
            .post("/issuer/credentials")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                id: configId,
                description: baseConfig.description,
                config: {
                    ...baseConfig.config,
                    proofTypesSupported: ["attestation", "jwt"],
                    keyAttestationsRequired: {
                        key_storage: ["iso_18045_high"],
                    },
                },
                fields: baseConfig.fields,
                attributeProviderId: baseConfig.attributeProviderId,
                webhookEndpointId: baseConfig.webhookEndpointId,
                vct: baseConfig.vct,
                keyBinding: baseConfig.keyBinding,
                keyChainId: baseConfig.keyChainId,
                embeddedDisclosurePolicy: baseConfig.embeddedDisclosurePolicy,
                schemaMeta: baseConfig.schemaMeta,
                iaeActions: baseConfig.iaeActions,
            })
            .expect(201);

        const providerPrivateJwk = await exportJWK(trust.provider.privateKey);
        const providerPublicJwk = await exportJWK(trust.provider.publicKey);

        /** Run a pre-authorized flow and send the proofs built for its nonce. */
        const requestCredential = async (
            proofType: "jwt" | "attestation",
            keyStorage?: string[],
        ) => {
            const offerResponse = await request(app.getHttpServer())
                .post("/issuer/offer")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    response_type: "uri",
                    credentialConfigurationIds: [configId],
                    flow: "pre_authorized_code",
                })
                .expect(201);
            const client = new Openid4vciClient({
                callbacks: {
                    ...callbacks,
                    clientAuthentication: clientAuthenticationAnonymous(),
                },
            });
            const credentialOffer = await client.resolveCredentialOffer(
                offerResponse.body.uri,
            );
            const issuerMetadata = await client.resolveIssuerMetadata(
                credentialOffer.credential_issuer,
            );
            const { accessTokenResponse } =
                await client.retrievePreAuthorizedCodeAccessTokenFromOffer({
                    credentialOffer,
                    issuerMetadata,
                });
            const { c_nonce: nonce } = await client.requestNonce({
                issuerMetadata,
            });
            const holder = await generateKeyPair("ES256", {
                extractable: true,
            });
            const holderPublicJwk = await exportJWK(holder.publicKey);

            const keyAttestation = keyStorage
                ? await addX5cHeaderToKeyAttestationJwt(
                      await createKeyAttestationJwt({
                          callbacks: {
                              ...callbacks,
                              signJws: getSignJwsCallback([
                                  providerPrivateJwk as Jwk,
                              ]),
                          },
                          signer: {
                              method: "jwk",
                              alg: "ES256",
                              publicJwk: providerPublicJwk,
                          } as JwsSignerJwk,
                          issuedAt: new Date(),
                          expiresAt: new Date(Date.now() + 300_000),
                          use:
                              proofType === "jwt"
                                  ? "proof_type.jwt"
                                  : "proof_type.attestation",
                          attestedKeys: [holderPublicJwk as Jwk],
                          keyStorage,
                          nonce,
                      }),
                      trust.provider.privateKey,
                      trust.provider.certificate,
                  )
                : undefined;
            const proofs =
                proofType === "attestation"
                    ? { attestation: [keyAttestation!] }
                    : {
                          jwt: [
                              await new SignJWT({ nonce })
                                  .setProtectedHeader({
                                      alg: "ES256",
                                      typ: "openid4vci-proof+jwt",
                                      jwk: holderPublicJwk,
                                      ...(keyAttestation && {
                                          key_attestation: keyAttestation,
                                      }),
                                  })
                                  .setAudience(
                                      credentialOffer.credential_issuer,
                                  )
                                  .setIssuedAt()
                                  .sign(holder.privateKey),
                          ],
                      };
            return client.retrieveCredentials({
                accessToken: accessTokenResponse.access_token,
                credentialConfigurationId: configId,
                issuerMetadata,
                proofs,
            });
        };
        const errorOf = (promise: Promise<unknown>) =>
            promise.then(
                () => {
                    throw new Error("Expected the credential request to fail");
                },
                (error: Openid4vciRetrieveCredentialsError) =>
                    error.response.credentialErrorResponseResult?.data,
            );

        try {
            await expect(errorOf(requestCredential("jwt"))).resolves.toEqual({
                error: "invalid_proof",
                error_description: expect.stringContaining(
                    "requires a key attestation",
                ),
            });
            await expect(
                errorOf(
                    requestCredential("attestation", ["iso_18045_moderate"]),
                ),
            ).resolves.toEqual({
                error: "invalid_proof",
                error_description: expect.stringContaining("key_storage"),
            });
            await expect(
                errorOf(requestCredential("jwt", ["iso_18045_moderate"])),
            ).resolves.toMatchObject({ error: "invalid_proof" });

            for (const proofType of ["jwt", "attestation"] as const) {
                const response = await requestCredential(proofType, [
                    "iso_18045_high",
                ]);
                expect(
                    response.credentialResponse.credentials?.length,
                ).toBeGreaterThan(0);
            }
        } finally {
            await request(app.getHttpServer())
                .delete(`/issuer/credentials/${configId}`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`);
            await trust.restore();
        }
    });

    test("pre auth flow with webhook claims", async () => {
        const town = "Köln";
        // Mock the webhook server response
        nock("http://localhost:8787")
            .post("/request", () => true)
            .reply(200, {
                citizen: {
                    town,
                },
            });

        const offerResponse = await request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                flow: "pre_authorized_code",
                response_type: "uri",
                credentialConfigurationIds: ["citizen"],
                credentialClaims: {
                    citizen: {
                        type: "webhook",
                        webhook: {
                            url: "http://localhost:8787/request",
                            auth: { type: "none" },
                        },
                    },
                },
            })
            .expect(201);

        const claims = await getClaims(offerResponse);
        expect(claims).toBeDefined();
        expect(claims.town).toBe(town);

        // Verify the webhook was called
        expect(nock.isDone()).toBe(true);
    });

    test("pre auth flow with passed claims", async () => {
        const town = "Hamburg";

        const offerResponse = await request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                flow: "pre_authorized_code",
                response_type: "uri",
                credentialConfigurationIds: ["citizen"],
                credentialClaims: {
                    citizen: {
                        type: "inline",
                        claims: {
                            town,
                        },
                    },
                },
            })
            .expect(201);

        const claims = await getClaims(offerResponse);
        expect(claims).toBeDefined();
        expect(claims.town).toBe(town);

        // Verify the webhook was called
        expect(nock.isDone()).toBe(true);
    });

    test("rejects webhook claims that miss a required claim", async () => {
        nock("http://localhost:8787")
            .post("/request", () => true)
            .reply(200, { citizen: {} });

        const offerResponse = await createWebhookOffer("citizen");

        expect(await getCredentialErrorResponse(offerResponse)).toMatchObject({
            error: "credential_request_denied",
            error_description: expect.stringContaining(
                "/town: missing required claim",
            ),
        });
    });

    test("shows a failed claims webhook on the session, which stays open", async () => {
        const offerResponse = await createWebhookOffer("citizen");
        const session = async () =>
            (
                await request(app.getHttpServer())
                    .get(`/session/${offerResponse.body.session}`)
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .expect(200)
            ).body;

        nock("http://localhost:8787").post("/request").reply(500);
        let refusals = 0;
        await retrieveCredentials(offerResponse, "ES256", async (refusal) => {
            refusals += 1;
            const refused = refusal.response.credentialErrorResponseResult
                ?.data as Record<string, unknown> | undefined;
            expect(refused).toMatchObject({
                error: "invalid_credential_request",
                error_description: expect.stringContaining("HTTP 500"),
            });
            expect(await session()).toMatchObject({
                status: "active",
                lastIssuanceError: {
                    credentialConfigurationId: "citizen",
                    error: "invalid_credential_request",
                    message: refused?.error_description,
                    occurredAt: expect.any(String),
                },
            });
            nock("http://localhost:8787")
                .post("/request")
                .reply(200, { citizen: { town: "Köln" } });
        });

        expect(refusals).toBe(1);
        // The wallet sent the same request again and got its credential.
        expect(await session()).toMatchObject({
            status: "fetched",
            lastIssuanceError: null,
        });
    });

    test("rejects webhook claims with an unexpected claim", async () => {
        nock("http://localhost:8787")
            .post("/request", () => true)
            .reply(200, { citizen: { town: "Köln", nickname: "Jeck" } });

        const offerResponse = await createWebhookOffer("citizen");
        const errorResponse = await getCredentialErrorResponse(offerResponse);

        expect(errorResponse).toMatchObject({
            error: "credential_request_denied",
            error_description: expect.stringContaining(
                "/nickname: unexpected claim",
            ),
        });
        expect(errorResponse?.error_description).not.toContain("Jeck");
    });

    test("rejects webhook claims with an invalid nested claim", async () => {
        const fixture = JSON.parse(
            readFileSync(
                new URL(
                    "../fixtures/haip/issuance/credentials/pid-no-key.json",
                    import.meta.url,
                ),
                "utf-8",
            ),
        );
        const claims = buildClaims(fixture.spec.fields) as Record<string, any>;
        claims.address.street_address = 42;
        nock("http://localhost:8787")
            .post("/request", () => true)
            .reply(200, { "pid-no-key": claims });

        const offerResponse = await createWebhookOffer("pid-no-key");

        expect(await getCredentialErrorResponse(offerResponse)).toMatchObject({
            error: "credential_request_denied",
            error_description: expect.stringContaining(
                "/address/street_address: must be string",
            ),
        });
    });

    test("rejects inline claims with a wrong type when creating the offer", async () => {
        await request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                flow: "pre_authorized_code",
                response_type: "uri",
                credentialConfigurationIds: ["citizen"],
                credentialClaims: {
                    citizen: { type: "inline", claims: { town: 5 } },
                },
            })
            .expect(409)
            .expect((res) => {
                expect(res.body.message).toContain("/town: must be string");
            });
    });

    test("rejects a webhook answer without claims for the credential configuration", async () => {
        const claimRequests: unknown[] = [];
        nock("http://localhost:8787")
            .post("/request")
            .times(2)
            .reply(async (req: Request) => {
                claimRequests.push(await req.json());
                return [200, { other: { town: "Köln" } }];
            });

        const offerResponse = await createWebhookOffer("citizen");

        expect(await getCredentialErrorResponse(offerResponse)).toEqual({
            error: "credential_request_denied",
            error_description:
                "The claim source returned no claims for credential configuration 'citizen'",
        });
        // One claims request; no second call and no static default.
        expect(claimRequests).toEqual([
            expect.objectContaining({ credential_configuration_id: "citizen" }),
        ]);
    });

    test("issues the static defaults without a claim source", async () => {
        const offerResponse = await request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                flow: "pre_authorized_code",
                response_type: "uri",
                credentialConfigurationIds: ["citizen"],
            })
            .expect(201);

        expect((await getClaims(offerResponse)).town).toBe("BERLIN");
    });

    test("pre-authorized flow defaults to built-in authorization server", async () => {
        const offerResponse = await request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "pre_authorized_code",
            })
            .expect(201);

        const credentialOffer = await resolveCredentialOffer(
            offerResponse.body.uri,
        );
        const preAuthGrant =
            credentialOffer.grants?.[
                "urn:ietf:params:oauth:grant-type:pre-authorized_code"
            ];

        // The metadata lists one authorization server, so the offer must not
        // name it (OID4VCI 1.0 section 4.1.1).
        expect(preAuthGrant).toBeDefined();
        expect(preAuthGrant).not.toHaveProperty("authorization_server");
    });

    test("pre-authorized flow accepts built-in authorization server override", async () => {
        const offerResponse = await request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "pre_authorized_code",
                authorization_server: "issuer-built-in",
            })
            .expect(201);
        // The selection is still applied: an unknown server is refused.
        await request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "pre_authorized_code",
                authorization_server: "no-such-server",
            })
            .expect(400);

        const credentialOffer = await resolveCredentialOffer(
            offerResponse.body.uri,
        );
        const preAuthGrant =
            credentialOffer.grants?.[
                "urn:ietf:params:oauth:grant-type:pre-authorized_code"
            ];

        // The metadata lists one authorization server, so the offer must not
        // name it (OID4VCI 1.0 section 4.1.1).
        expect(preAuthGrant).toBeDefined();
        expect(preAuthGrant).not.toHaveProperty("authorization_server");
    });

    describe("notification webhook", () => {
        const receiver = "http://localhost:8787";

        beforeAll(async () => {
            await request(app.getHttpServer())
                .post("/issuer/webhook-endpoints")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    id: "issuance-events",
                    name: "Issuance events",
                    url: `${receiver}/notify`,
                    auth: { type: "none" },
                })
                .expect(201);
        });

        function createNotifyingOffer(webhookEndpointId = "issuance-events") {
            return request(app.getHttpServer())
                .post("/issuer/offer")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    response_type: "uri",
                    credentialConfigurationIds: ["pid-no-key"],
                    flow: "pre_authorized_code",
                    webhookEndpointId,
                    reference: "order-4711",
                })
                .expect(201);
        }

        function getSession(id: string) {
            return request(app.getHttpServer())
                .get(`/session/${id}`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
        }

        test("completes the session although the delivery fails", async () => {
            // An endpoint of its own: the failed event stays pending for a
            // retry, and later events of its endpoint wait behind it.
            await request(app.getHttpServer())
                .post("/issuer/webhook-endpoints")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    id: "failing-events",
                    name: "Failing events",
                    url: `${receiver}/failing`,
                    auth: { type: "none" },
                })
                .expect(201);
            const delivery = nock(receiver).post("/failing").reply(500);
            const offerResponse = await createNotifyingOffer("failing-events");
            const { notify } = await retrieveCredentials(offerResponse);

            // Answers the wallet with success instead of 500.
            await notify("credential_accepted");

            await vi.waitFor(() => expect(delivery.isDone()).toBe(true));
            const session = await getSession(offerResponse.body.session);
            expect(session.body.status).toBe("completed");
            expect(session.body.notifications).toEqual([
                expect.objectContaining({ event: "credential_accepted" }),
            ]);
            expect(session.body.outcome).toEqual({
                result: "success",
                source: "wallet",
            });
        });

        test.each([
            ["credential_failure", "The wallet could not store the credential"],
            ["credential_deleted", "The wallet user rejected the credential"],
        ] as const)(
            "keeps the %s failure when the wallet later accepts",
            async (failure, message) => {
                const delivery = nock(receiver)
                    .post("/notify")
                    .times(2)
                    .reply(204);
                const offerResponse = await createNotifyingOffer();
                const { notify } = await retrieveCredentials(offerResponse);
                const finished = {
                    status: "failed",
                    failureCode: failure,
                    errorReason: message,
                    outcome: {
                        result: "failed",
                        source: "wallet",
                        error: failure,
                        message,
                    },
                };

                await notify(failure);
                const failed = await getSession(offerResponse.body.session);
                expect(failed.body).toMatchObject(finished);

                // The later event is stored and delivered, but the first
                // event already finished the session.
                await notify("credential_accepted");
                await vi.waitFor(() => expect(delivery.isDone()).toBe(true));
                const later = await getSession(offerResponse.body.session);
                expect(later.body).toMatchObject(finished);
                expect(later.body.notifications).toEqual([
                    expect.objectContaining({ event: "credential_accepted" }),
                ]);
            },
        );

        test("keeps a completed session when the wallet later reports a failure", async () => {
            nock(receiver).post("/notify").times(2).reply(204);
            const offerResponse = await createNotifyingOffer();
            const { notify } = await retrieveCredentials(offerResponse);

            await notify("credential_accepted");
            await notify("credential_deleted", "Removed by the user");

            const session = await getSession(offerResponse.body.session);
            expect(session.body.status).toBe("completed");
            expect(session.body.failureCode ?? null).toBeNull();
            expect(session.body.errorReason ?? null).toBeNull();
            expect(session.body.outcome).toEqual({
                result: "success",
                source: "wallet",
            });
            expect(session.body.notifications).toEqual([
                expect.objectContaining({
                    event: "credential_deleted",
                    eventDescription: "Removed by the user",
                }),
            ]);
        });

        test("forwards the event description and the reference", async () => {
            const payloads: unknown[] = [];
            nock(receiver)
                .post("/notify")
                .reply(async (req: Request) => {
                    payloads.push(await req.json());
                    return [204, ""];
                });
            const offerResponse = await createNotifyingOffer();
            const { credentialResponse, notify } =
                await retrieveCredentials(offerResponse);

            await notify("credential_failure", "Could not store: [E42]");
            await vi.waitFor(() => expect(payloads).toHaveLength(1));

            const notification = {
                id: credentialResponse.notification_id,
                credentialConfigurationId: "pid-no-key",
                event: "credential_failure",
                eventDescription: "Could not store: [E42]",
            };
            expect(payloads).toEqual([
                {
                    event_id: expect.any(String),
                    sequence: expect.any(Number),
                    occurredAt: expect.any(String),
                    type: "credential.notification",
                    notification,
                    session: offerResponse.body.session,
                    reference: "order-4711",
                },
            ]);
            const session = await getSession(offerResponse.body.session);
            expect(session.body.status).toBe("failed");
            expect(session.body.notifications).toEqual([notification]);
            expect(session.body).toMatchObject({
                failureCode: "credential_failure",
                errorReason: "The wallet could not store the credential",
                outcome: {
                    result: "failed",
                    source: "wallet",
                    error: "credential_failure",
                    message: "The wallet could not store the credential",
                    description: "Could not store: [E42]",
                },
            });
        });

        test("reports the fetched offer to a stored endpoint that lists session.fetched, and no notification it leaves out", async () => {
            await request(app.getHttpServer())
                .post("/issuer/webhook-endpoints")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    id: "fetched-only",
                    name: "Fetched only",
                    url: `${receiver}/fetched-only`,
                    auth: { type: "none" },
                    events: ["session.fetched"],
                })
                .expect(201);
            const bodies: unknown[] = [];
            nock(receiver)
                .post("/fetched-only")
                .times(2)
                .reply(async (req: Request) => {
                    bodies.push(await req.json());
                    return [204, ""];
                });
            const offerResponse = await request(app.getHttpServer())
                .post("/issuer/offer")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    response_type: "uri",
                    credentialConfigurationIds: ["pid-no-key"],
                    flow: "pre_authorized_code",
                    webhookEndpointId: "fetched-only",
                    reference: "order-4711",
                })
                .expect(201);

            // The wallet received its credentials: the session is fetched.
            const { notify } = await retrieveCredentials(offerResponse);
            await vi.waitFor(() => expect(bodies).toHaveLength(1), {
                timeout: 10_000,
            });
            expect(bodies[0]).toEqual({
                event_id: expect.any(String),
                sequence: expect.any(Number),
                occurredAt: expect.any(String),
                type: "session.fetched",
                status: "fetched",
                session: offerResponse.body.session,
                reference: "order-4711",
                updatedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
            });

            // The notification is stored within the wallet's request; the
            // endpoint does not list it, so none is stored or sent.
            await notify("credential_accepted");
            const stored: { session: string; type: string }[] = [];
            for (let after = 0, more = true; more; ) {
                const page = await request(app.getHttpServer())
                    .get(`/webhook-events?after=${after}&limit=500`)
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .expect(200);
                stored.push(...page.body.events);
                after = page.body.next;
                more = page.body.hasMore;
            }
            expect(
                stored
                    .filter(
                        (event: { session: string }) =>
                            event.session === offerResponse.body.session,
                    )
                    .map((event: { type: string }) => event.type),
            ).toEqual(["session.fetched"]);
            expect(bodies).toHaveLength(1);
            expect(
                (await getSession(offerResponse.body.session)).body.status,
            ).toBe("completed");
            nock.cleanAll();
        });
    });

    test.each(["ES384", "ES512"] as const)(
        "signs the SD-JWT VC with the algorithm of an %s key chain",
        async (alg) => {
            const keyChainId = await createKeyChain(app, authToken, {
                usageType: KeyUsageType.Attestation,
                alg,
            });
            const configId = `pid-${alg}-${Date.now()}`;
            let deleteConfig: (() => Promise<void>) | undefined;

            try {
                deleteConfig = await createCredentialConfigCopy(
                    app,
                    authToken,
                    "pid-no-key",
                    { id: configId, keyChainId },
                );
                const metadata = await credentialConfigurationMetadata(
                    app,
                    configId,
                );
                expect(
                    metadata.credential_signing_alg_values_supported,
                ).toEqual([alg]);

                const offerResponse = await request(app.getHttpServer())
                    .post("/issuer/offer")
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .send({
                        response_type: "uri",
                        credentialConfigurationIds: [configId],
                        flow: "pre_authorized_code",
                    })
                    .expect(201);
                // The holder proves possession with a key on the same curve.
                const response = await retrieveCredentials(offerResponse, alg);
                const credential: string = (
                    response.credentialResponse.credentials?.[0] as any
                ).credential;

                const payload = await expectJwsSignedWithX5c(
                    credential.split("~")[0],
                    alg,
                );
                expect(payload.vct).toBe("urn:eudi:pid:de:1");
                expect((payload.cnf as { jwk: { crv: string } }).jwk.crv).toBe(
                    signingAlgSpec(alg).crv,
                );
            } finally {
                await deleteConfig?.();
                await deleteKeyChain(app, authToken, keyChainId);
            }
        },
    );

    async function retrieveCredentials(
        offerResponse: any,
        holderAlg: KmsSigningAlg = "ES256",
        /** Called when the first request is refused; it is then sent again. */
        beforeRetry?: (
            refusal: Openid4vciRetrieveCredentialsError,
        ) => Promise<void>,
    ) {
        const holderKeyPair = await generateKeyPair(holderAlg, {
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

        const { accessTokenResponse } =
            await client.retrievePreAuthorizedCodeAccessTokenFromOffer({
                credentialOffer,
                issuerMetadata,
            });

        // Request nonce from the nonce endpoint (OID4VCI spec)
        const nonceResponse = await client.requestNonce({ issuerMetadata });

        const { jwt: proofJwt } = await client.createCredentialRequestJwtProof({
            issuerMetadata,
            signer: {
                method: "jwk",
                alg: holderAlg,
                publicJwk: holderPublicKeyJwk,
            } as JwsSignerJwk,
            clientId,
            issuedAt: new Date(),
            credentialConfigurationId:
                credentialOffer.credential_configuration_ids[0],
            nonce: nonceResponse.c_nonce,
        });

        const send = () =>
            client.retrieveCredentials({
                accessToken: accessTokenResponse.access_token,
                credentialConfigurationId:
                    credentialOffer.credential_configuration_ids[0],
                issuerMetadata,
                proofs: {
                    jwt: [proofJwt],
                },
            });
        const response = await send().catch(async (error) => {
            if (!beforeRetry) throw error;
            await beforeRetry(error);
            return send();
        });
        // Sends the wallet's notification for the issued credential.
        const notify = (event: NotificationEvent, eventDescription?: string) =>
            client.sendNotification({
                issuerMetadata,
                notification: {
                    notificationId:
                        response.credentialResponse.notification_id!,
                    event,
                    eventDescription,
                },
                accessToken: accessTokenResponse.access_token,
            });
        return { ...response, notify };
    }

    async function getClaims(offerResponse: any): Promise<Record<string, any>> {
        const credentialResponse = await retrieveCredentials(offerResponse);
        const credential = (
            credentialResponse.credentialResponse.credentials?.[0] as any
        ).credential;
        return sdjwt.getClaims(credential) as Promise<Record<string, any>>;
    }

    async function getCredentialErrorResponse(offerResponse: any) {
        const error = await retrieveCredentials(offerResponse).then(
            () => {
                throw new Error("Expected the credential request to fail");
            },
            (error: Openid4vciRetrieveCredentialsError) => error,
        );
        return error.response.credentialErrorResponseResult?.data;
    }

    function createWebhookOffer(credentialConfigurationId: string) {
        return request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                flow: "pre_authorized_code",
                response_type: "uri",
                credentialConfigurationIds: [credentialConfigurationId],
                credentialClaims: {
                    [credentialConfigurationId]: {
                        type: "webhook",
                        webhook: {
                            url: "http://localhost:8787/request",
                            auth: { type: "none" },
                        },
                    },
                },
            })
            .expect(201);
    }
});
