import { INestApplication } from "@nestjs/common";
import { getRepositoryToken } from "@nestjs/typeorm";
import { clientAuthenticationAnonymous } from "@openid4vc/oauth2";
import {
    createKeyAttestationJwt,
    type IssuerMetadataResult,
    Openid4vciClient,
} from "@openid4vc/openid4vci";
import { digest } from "@owf/crypto";
import { Jwk, type JwsSignerJwk } from "@owf/jose";
import { X509Certificate } from "@peculiar/x509";
import { SdJwtVcInstance } from "@sd-jwt/sd-jwt-vc";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import nock from "nock";
import request from "supertest";
import { App } from "supertest/types";
import type { Repository } from "typeorm";
import { Agent, setGlobalDispatcher } from "undici";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { CredentialConfig } from "../../src/issuer/configuration/credentials/entities/credential.entity.js";
import { IssuanceDto } from "../../src/issuer/configuration/issuance/dto/issuance.dto.js";
import {
    callbacks,
    getSignJwsCallback,
    IssuanceTestContext,
    setupIssuanceTestApp,
} from "../utils.js";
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

/**
 * Helper function to retrieve deferred credential.
 * The OID4VCI client library doesn't have this method yet.
 */
async function retrieveDeferredCredential(
    app: INestApplication<App>,
    issuerMetadata: IssuerMetadataResult,
    accessToken: string,
    transactionId: string,
): Promise<{ statusCode: number; body: any }> {
    // Use the deferred_credential_endpoint from issuer metadata
    const endpoint =
        issuerMetadata.credentialIssuer.deferred_credential_endpoint;
    if (!endpoint) {
        throw new Error("No deferred_credential_endpoint in issuer metadata");
    }

    // Extract the path from the endpoint URL
    const url = new URL(endpoint);
    const path = url.pathname;

    const response = await request(app.getHttpServer())
        .post(path)
        .trustLocalhost()
        .set("Authorization", `Bearer ${accessToken}`)
        .send({
            transaction_id: transactionId,
        });

    return { statusCode: response.status, body: response.body };
}

setGlobalDispatcher(
    new Agent({
        connect: {
            rejectUnauthorized: false,
        },
    }),
);

describe("Issuance - Deferred Credential Flow", () => {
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

    test("deferred credential issuance with webhook returning deferred response", async () => {
        const pollingInterval = 2;

        // Mock the webhook server to return a deferred response
        nock("http://localhost:8787")
            .post("/deferred", () => true)
            .reply(200, {
                deferred: true,
                interval: pollingInterval,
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
                            url: "http://localhost:8787/deferred",
                            auth: { type: "none" },
                        },
                    },
                },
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

        // Verify that deferred_credential_endpoint is in the metadata
        expect(
            issuerMetadata.credentialIssuer.deferred_credential_endpoint,
        ).toBeDefined();

        const { accessTokenResponse } =
            await client.retrievePreAuthorizedCodeAccessTokenFromOffer({
                credentialOffer,
                issuerMetadata,
            });

        // Request nonce from the nonce endpoint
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

        // Request credential using the client - should get deferred response
        const credentialResponse = await client.retrieveCredentials({
            accessToken: accessTokenResponse.access_token,
            credentialConfigurationId:
                credentialOffer.credential_configuration_ids[0],
            issuerMetadata,
            proofs: {
                jwt: [proofJwt],
            },
        });

        // Verify we got a deferred response (transaction_id)
        expect(
            credentialResponse.credentialResponse.transaction_id,
        ).toBeDefined();
        expect(
            credentialResponse.credentialResponse.credential,
        ).toBeUndefined();

        const transactionId =
            credentialResponse.credentialResponse.transaction_id!;

        // OID4VCI 1.0 Section 9.2: a pending transaction is answered with
        // HTTP 202, its transaction_id and the interval.
        const deferredResult1 = await retrieveDeferredCredential(
            app,
            issuerMetadata,
            accessTokenResponse.access_token,
            transactionId,
        );
        expect(deferredResult1.statusCode).toBe(202);
        expect(deferredResult1.body).toEqual({
            transaction_id: transactionId,
            interval: pollingInterval,
        });

        // A lifetime the signing certificate cannot cover is refused with
        // 409, and the transaction stays pending so that it can be completed
        // once the configuration is repaired.
        const credentialConfigs = app.get<Repository<CredentialConfig>>(
            getRepositoryToken(CredentialConfig),
        );
        const { tenantId, lifeTime } = await credentialConfigs.findOneByOrFail({
            id: "citizen",
        });
        await credentialConfigs.update(
            { tenantId, id: "citizen" },
            { lifeTime: 50 * 365 * 24 * 3600 },
        );
        try {
            const refused = await request(app.getHttpServer())
                .post(`/issuer/deferred/${transactionId}/complete`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({ claims: { town: "Berlin" } })
                .expect(409);
            expect(refused.body.message).toContain("Rotate the key chain");
            const stillPending = await retrieveDeferredCredential(
                app,
                issuerMetadata,
                accessTokenResponse.access_token,
                transactionId,
            );
            expect(stillPending.statusCode).toBe(202);
            expect(stillPending.body.transaction_id).toBe(transactionId);
        } finally {
            // The configuration is shared by the tests of this file.
            await credentialConfigs.update(
                { tenantId, id: "citizen" },
                { lifeTime: lifeTime ?? null },
            );
        }

        // Complete the deferred transaction via the API
        const town = "Berlin";
        await request(app.getHttpServer())
            .post(`/issuer/deferred/${transactionId}/complete`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                claims: {
                    town,
                },
            })
            .expect(200);

        // Now poll again - should return the credential
        const deferredResult2 = await retrieveDeferredCredential(
            app,
            issuerMetadata,
            accessTokenResponse.access_token,
            transactionId,
        );

        if (deferredResult2.statusCode !== 200) {
            console.log(
                "ERROR: Deferred result2:",
                JSON.stringify(deferredResult2.body, null, 2),
            );
        }
        expect(deferredResult2.statusCode).toBe(200);
        expect(deferredResult2.body.credentials).toHaveLength(1);

        // Verify the credential claims
        const claims = await sdjwt.getClaims(
            deferredResult2.body.credentials[0].credential as string,
        );
        expect(claims.town).toBe(town);

        // Verify the webhook was called
        expect(nock.isDone()).toBe(true);
    });

    // Issue #1625: a configuration without key binding is also deferred
    // without proofs, and its credential carries no cnf.
    test("deferred credential issuance without key binding needs no proofs", async () => {
        const citizen = (
            await request(app.getHttpServer())
                .get("/issuer/credentials/citizen")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200)
        ).body;
        const configId = `citizen-unbound-${Date.now()}`;
        await request(app.getHttpServer())
            .post("/issuer/credentials")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                id: configId,
                config: citizen.config,
                fields: citizen.fields,
                vct: citizen.vct,
                keyBinding: false,
            })
            .expect(201);

        try {
            nock("http://localhost:8787")
                .post("/deferred-unbound", () => true)
                .reply(200, { deferred: true, interval: 2 });
            const offerResponse = await request(app.getHttpServer())
                .post("/issuer/offer")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    flow: "pre_authorized_code",
                    response_type: "uri",
                    credentialConfigurationIds: [configId],
                    credentialClaims: {
                        [configId]: {
                            type: "webhook",
                            webhook: {
                                url: "http://localhost:8787/deferred-unbound",
                                auth: { type: "none" },
                            },
                        },
                    },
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

            const credentialResponse = await client.retrieveCredentials({
                accessToken: accessTokenResponse.access_token,
                credentialConfigurationId: configId,
                issuerMetadata,
            });
            const transactionId =
                credentialResponse.credentialResponse.transaction_id;
            expect(transactionId).toBeDefined();

            await request(app.getHttpServer())
                .post(`/issuer/deferred/${transactionId}/complete`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({ claims: { town: "Bonn" } })
                .expect(200);

            const deferred = await retrieveDeferredCredential(
                app,
                issuerMetadata,
                accessTokenResponse.access_token,
                transactionId!,
            );
            expect(deferred.statusCode).toBe(200);
            expect(deferred.body.credentials).toHaveLength(1);
            const credential = deferred.body.credentials[0]
                .credential as string;
            const claims = await sdjwt.getClaims(credential);
            expect(claims.town).toBe("Bonn");
            expect(
                (await sdjwt.decode(credential)).jwt?.payload,
            ).not.toHaveProperty("cnf");
        } finally {
            await request(app.getHttpServer())
                .delete(`/issuer/credentials/${configId}`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`);
        }
    });

    test("deferred credential issuance with attestation proof type", async () => {
        const trust = await configureTrustedAttestationProvider(app, authToken);
        try {
            const pollingInterval = 2;

            nock("http://localhost:8787")
                .post("/deferred-attestation", () => true)
                .reply(200, {
                    deferred: true,
                    interval: pollingInterval,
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
                                url: "http://localhost:8787/deferred-attestation",
                                auth: { type: "none" },
                            },
                        },
                    },
                })
                .expect(201);

            const attestedHolderKeyPair = await generateKeyPair("ES256", {
                extractable: true,
            });
            const attestedHolderPublicJwk = await exportJWK(
                attestedHolderKeyPair.publicKey,
            );

            const attestationSignerKeyPair = trust.provider;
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
                credentialResponse.credentialResponse.transaction_id,
            ).toBeDefined();
            expect(
                credentialResponse.credentialResponse.credential,
            ).toBeUndefined();

            const transactionId =
                credentialResponse.credentialResponse.transaction_id!;

            const deferredResult1 = await retrieveDeferredCredential(
                app,
                issuerMetadata,
                accessTokenResponse.access_token,
                transactionId,
            );
            expect(deferredResult1.statusCode).toBe(202);
            expect(deferredResult1.body.transaction_id).toBe(transactionId);

            const town = "Hamburg";
            await request(app.getHttpServer())
                .post(`/issuer/deferred/${transactionId}/complete`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    claims: {
                        town,
                    },
                })
                .expect(200);

            const deferredResult2 = await retrieveDeferredCredential(
                app,
                issuerMetadata,
                accessTokenResponse.access_token,
                transactionId,
            );
            expect(deferredResult2.statusCode).toBe(200);
            expect(deferredResult2.body.credentials).toHaveLength(1);

            const claims = await sdjwt.getClaims(
                deferredResult2.body.credentials[0].credential as string,
            );
            expect(claims.town).toBe(town);

            expect(nock.isDone()).toBe(true);
        } finally {
            await trust.restore();
        }
    });

    test("deferred credential - invalid transaction_id", async () => {
        const holderKeyPair = await generateKeyPair("ES256", {
            extractable: true,
        });
        const holderPrivateKeyJwk = await exportJWK(holderKeyPair.privateKey);
        const _holderPublicKeyJwk = await exportJWK(holderKeyPair.publicKey);

        // Create an offer just to get a valid access token
        const offerResponse = await request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                flow: "pre_authorized_code",
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
            })
            .expect(201);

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

        // Try to get a deferred credential with an invalid transaction_id
        const result = await retrieveDeferredCredential(
            app,
            issuerMetadata,
            accessTokenResponse.access_token,
            "invalid-transaction-id",
        );
        expect(result.statusCode).toBe(400);
        expect(result.body.error).toBe("invalid_transaction_id");
    });

    test("deferred credential - access token of another session is rejected", async () => {
        nock("http://localhost:8787")
            .post("/deferred-foreign-session", () => true)
            .reply(200, { deferred: true, interval: 2 });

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

        const startSession = async (body: Record<string, unknown>) => {
            const offerResponse = await request(app.getHttpServer())
                .post("/issuer/offer")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    flow: "pre_authorized_code",
                    response_type: "uri",
                    ...body,
                })
                .expect(201);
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
            return {
                credentialOffer,
                issuerMetadata,
                accessToken: accessTokenResponse.access_token,
            };
        };

        // Session A creates a deferred transaction.
        const sessionA = await startSession({
            credentialConfigurationIds: ["citizen"],
            credentialClaims: {
                citizen: {
                    type: "webhook",
                    webhook: {
                        url: "http://localhost:8787/deferred-foreign-session",
                        auth: { type: "none" },
                    },
                },
            },
        });
        const nonceResponse = await client.requestNonce({
            issuerMetadata: sessionA.issuerMetadata,
        });
        const { jwt: proofJwt } = await client.createCredentialRequestJwtProof({
            issuerMetadata: sessionA.issuerMetadata,
            signer: {
                method: "jwk",
                alg: "ES256",
                publicJwk: holderPublicKeyJwk,
            } as JwsSignerJwk,
            clientId,
            issuedAt: new Date(),
            credentialConfigurationId:
                sessionA.credentialOffer.credential_configuration_ids[0],
            nonce: nonceResponse.c_nonce,
        });
        const credentialResponse = await client.retrieveCredentials({
            accessToken: sessionA.accessToken,
            credentialConfigurationId:
                sessionA.credentialOffer.credential_configuration_ids[0],
            issuerMetadata: sessionA.issuerMetadata,
            proofs: { jwt: [proofJwt] },
        });
        const transactionId =
            credentialResponse.credentialResponse.transaction_id!;
        expect(transactionId).toBeDefined();

        // Session B's token must not reveal or touch A's transaction.
        const sessionB = await startSession({
            credentialConfigurationIds: ["pid-no-key"],
        });
        const foreign = await retrieveDeferredCredential(
            app,
            sessionB.issuerMetadata,
            sessionB.accessToken,
            transactionId,
        );
        const unknown = await retrieveDeferredCredential(
            app,
            sessionB.issuerMetadata,
            sessionB.accessToken,
            "00000000-0000-4000-8000-000000000000",
        );
        expect(foreign.statusCode).toBe(400);
        expect(foreign.body).toEqual(unknown.body);
        expect(foreign.body).toMatchObject({
            error: "invalid_transaction_id",
            error_description: "The transaction_id is invalid or has expired",
        });

        // Session A's token still sees the normal pending state.
        const own = await retrieveDeferredCredential(
            app,
            sessionA.issuerMetadata,
            sessionA.accessToken,
            transactionId,
        );
        expect(own.statusCode).toBe(202);
        expect(own.body.transaction_id).toBe(transactionId);
        expect(nock.isDone()).toBe(true);
    });

    test("deferred credential - transaction already retrieved", async () => {
        const pollingInterval = 2;

        // Mock the webhook server to return a deferred response
        nock("http://localhost:8787")
            .post("/deferred-retrieved", () => true)
            .reply(200, {
                deferred: true,
                interval: pollingInterval,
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
                            url: "http://localhost:8787/deferred-retrieved",
                            auth: { type: "none" },
                        },
                    },
                },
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

        // Request credential - should get deferred response
        const credentialResponse = await client.retrieveCredentials({
            accessToken: accessTokenResponse.access_token,
            credentialConfigurationId:
                credentialOffer.credential_configuration_ids[0],
            issuerMetadata,
            proofs: {
                jwt: [proofJwt],
            },
        });

        const transactionId =
            credentialResponse.credentialResponse.transaction_id!;

        // Complete the deferred transaction
        await request(app.getHttpServer())
            .post(`/issuer/deferred/${transactionId}/complete`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                claims: { town: "Munich" },
            })
            .expect(200);

        // First retrieval should succeed
        const firstRetrieval = await retrieveDeferredCredential(
            app,
            issuerMetadata,
            accessTokenResponse.access_token,
            transactionId,
        );
        expect(firstRetrieval.statusCode).toBe(200);
        expect(firstRetrieval.body.credentials).toHaveLength(1);

        // Second retrieval should fail with invalid_transaction_id (already retrieved)
        const secondRetrieval = await retrieveDeferredCredential(
            app,
            issuerMetadata,
            accessTokenResponse.access_token,
            transactionId,
        );
        expect(secondRetrieval.statusCode).toBe(400);
        expect(secondRetrieval.body.error).toBe("invalid_transaction_id");
    });

    test("deferred credential - failed transaction", async () => {
        // Mock the webhook server to return a deferred response
        nock("http://localhost:8787")
            .post("/deferred-fail", () => true)
            .reply(200, {
                deferred: true,
                interval: 2,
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
                            url: "http://localhost:8787/deferred-fail",
                            auth: { type: "none" },
                        },
                    },
                },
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

        // Request credential - should get deferred response
        const credentialResponse = await client.retrieveCredentials({
            accessToken: accessTokenResponse.access_token,
            credentialConfigurationId:
                credentialOffer.credential_configuration_ids[0],
            issuerMetadata,
            proofs: {
                jwt: [proofJwt],
            },
        });

        const transactionId =
            credentialResponse.credentialResponse.transaction_id!;

        // Fail the deferred transaction
        const errorMessage = 'KYC "address"\nverification failed';
        await request(app.getHttpServer())
            .post(`/issuer/deferred/${transactionId}/fail`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                error: errorMessage,
            })
            .expect(200);

        // OID4VCI 1.0 Section 9.3: the issuer can no longer issue the
        // credential, so the poll is denied with the error message, limited
        // to the characters error_description may contain.
        const result = await retrieveDeferredCredential(
            app,
            issuerMetadata,
            accessTokenResponse.access_token,
            transactionId,
        );
        expect(result.statusCode).toBe(400);
        expect(result.body).toEqual({
            error: "credential_request_denied",
            error_description: "KYC address verification failed",
        });

        // The management API keeps the text as it was sent.
        const stored = await request(app.getHttpServer())
            .get(`/issuer/deferred/${transactionId}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(stored.body.errorMessage).toBe(errorMessage);
    });

    test("deferred: a client limited to other credential configurations, or to none, neither completes nor fails the transaction", async () => {
        nock("http://localhost:8787")
            .post("/deferred-limited", () => true)
            .reply(200, { deferred: true, interval: 2 });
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
                            url: "http://localhost:8787/deferred-limited",
                            auth: { type: "none" },
                        },
                    },
                },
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
        const credentialResponse = await client.retrieveCredentials({
            accessToken: accessTokenResponse.access_token,
            credentialConfigurationId:
                credentialOffer.credential_configuration_ids[0],
            issuerMetadata,
            proofs: { jwt: [proofJwt] },
        });
        const transactionId =
            credentialResponse.credentialResponse.transaction_id!;

        const limitedToken = async (
            id: string,
            allowedIssuanceConfigs: string[],
        ) => {
            const created = await request(app.getHttpServer())
                .post("/client")
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    clientId: id,
                    roles: ["issuance:offer"],
                    allowedIssuanceConfigs,
                })
                .expect(201);
            const token = await request(app.getHttpServer())
                .post("/api/oauth2/token")
                .send({
                    client_id: id,
                    client_secret: created.body.clientSecret,
                    grant_type: "client_credentials",
                })
                .expect(201);
            return token.body.access_token as string;
        };
        for (const token of [
            await limitedToken("deferred-limited-none", []),
            await limitedToken("deferred-limited-other", ["pid"]),
        ]) {
            await request(app.getHttpServer())
                .post(`/issuer/deferred/${transactionId}/complete`)
                .set("Authorization", `Bearer ${token}`)
                .send({ claims: { town: "Munich" } })
                .expect(404);
            await request(app.getHttpServer())
                .post(`/issuer/deferred/${transactionId}/fail`)
                .set("Authorization", `Bearer ${token}`)
                .send({ error: "refused" })
                .expect(404);
        }

        // Still pending: a client allowed to use the configuration completes it.
        await request(app.getHttpServer())
            .post(`/issuer/deferred/${transactionId}/complete`)
            .set("Authorization", `Bearer ${authToken}`)
            .send({ claims: { town: "Munich" } })
            .expect(200);
        const retrieval = await retrieveDeferredCredential(
            app,
            issuerMetadata,
            accessTokenResponse.access_token,
            transactionId,
        );
        expect(retrieval.statusCode).toBe(200);
    });

    test("deferred: rejects attestation proof without x5c when trust list is configured", async () => {
        const trustListUrl =
            "http://localhost:8787/deferred-key-attestation-trust-list";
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
            nock("http://localhost:8787")
                .post("/deferred-no-x5c", () => true)
                .reply(200, { deferred: true, interval: 2 });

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
                                url: "http://localhost:8787/deferred-no-x5c",
                                auth: { type: "none" },
                            },
                        },
                    },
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

            // Create attestation JWT without x5c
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
                    proofs: { attestation: [attestationJwt] },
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
        "deferred: enforces configured trust list for attestation proof x5c chains (%s)",
        async (proofType) => {
            const trustListUrl =
                "http://localhost:8787/deferred-key-attestation-trust-list-chain";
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
                                trustListSigningCert.certificate.toString(
                                    "base64",
                                ),
                        },
                    ],
                } as IssuanceDto)
                .expect(201);

            try {
                const trustedWalletProviderCert =
                    await generateSelfSignedCertificate();
                const untrustedWalletProviderCert =
                    await generateSelfSignedCertificate();
                const trustListJwt = await createMockTrustListJwt(
                    trustListSigningCert,
                    trustedWalletProviderCert.certificate,
                );

                nock("http://localhost:8787")
                    .persist()
                    .get("/deferred-key-attestation-trust-list-chain")
                    .reply(200, trustListJwt, {
                        "Content-Type": "application/jwt",
                    });

                const deferredIssuanceWithAttestation = async (
                    attestationCert: {
                        certificate: X509Certificate;
                        privateKey: CryptoKey;
                        publicKey: CryptoKey;
                    },
                    expectSuccess: boolean,
                ) => {
                    nock("http://localhost:8787")
                        .post("/deferred-chain-test", () => true)
                        .reply(200, { deferred: true, interval: 2 });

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
                                        url: "http://localhost:8787/deferred-chain-test",
                                        auth: { type: "none" },
                                    },
                                },
                            },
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

                    if (expectSuccess) {
                        const credentialResponse =
                            await client.retrieveCredentials({
                                accessToken: accessTokenResponse.access_token,
                                credentialConfigurationId:
                                    credentialOffer
                                        .credential_configuration_ids[0],
                                issuerMetadata,
                                proofs,
                            });
                        expect(
                            credentialResponse.credentialResponse
                                .transaction_id,
                        ).toBeDefined();
                    } else {
                        await expect(
                            client.retrieveCredentials({
                                accessToken: accessTokenResponse.access_token,
                                credentialConfigurationId:
                                    credentialOffer
                                        .credential_configuration_ids[0],
                                issuerMetadata,
                                proofs,
                            }),
                        ).rejects.toThrow();
                    }
                };

                // Untrusted signer → should be rejected
                await deferredIssuanceWithAttestation(
                    untrustedWalletProviderCert,
                    false,
                );
                // Trusted signer → deferred response (transaction_id returned)
                await deferredIssuanceWithAttestation(
                    trustedWalletProviderCert,
                    true,
                );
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
});
