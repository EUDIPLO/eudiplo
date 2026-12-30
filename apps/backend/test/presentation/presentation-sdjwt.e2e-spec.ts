import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
    Openid4vpAuthorizationRequest,
    Openid4vpClient,
} from "@openid4vc/openid4vp";
import { StatusList } from "@owf/token-status-list";
import * as x509Lib from "@peculiar/x509";
import { CryptoKey, decodeJwt, generateKeyPair } from "jose";
import nock from "nock";
import request from "supertest";
import { App } from "supertest/types";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { StatusListService } from "../../src/issuer/status-list/status-list.service.js";
import { StatusListVerifierService } from "../../src/trust/status-list-verifier.service.js";
import {
    PresentationRequest,
    ResponseType,
} from "../../src/verifier/oid4vp/dto/presentation-request.dto.js";
import { AuthConfig } from "../../src/webhook/webhook.dto.js";
import {
    callbacks,
    createPresentationRequest,
    createTestFetch,
    encryptVpToken,
    FIXTURE_TRUSTED_AUTHORITIES,
    PresentationTestContext,
    preparePresentation,
    registerEvents,
    setupPresentationTestApp,
    walletNonceOf,
} from "../utils.js";

describe("Presentation - SD-JWT Credential", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let host: string;
    let privateIssuerKey: CryptoKey;
    let issuerCertChain: string[];
    let statusListService: StatusListService;
    let ctx: PresentationTestContext;

    const credentialConfigId = "pid";

    let client: Openid4vpClient;

    /**
     * Helper function to submit a complete presentation flow
     */
    async function submitPresentation(values: {
        requestId: string;
        credentialId: string;
        webhookUrl?: string;
        privateKey: CryptoKey;
        x5c: string[];
        /** Passed to `preparePresentation` as its `extra` options. */
        extra?: Parameters<typeof preparePresentation>[7];
    }) {
        const requestBody: PresentationRequest = {
            response_type: ResponseType.URI,
            requestId: values.requestId,
            ...(values.webhookUrl && {
                webhook: {
                    url: values.webhookUrl,
                    auth: { type: AuthConfig.NONE },
                },
            }),
        };

        const res = await createPresentationRequest(
            app,
            authToken,
            requestBody,
        );

        const authRequest = client.parseOpenid4vpAuthorizationRequest({
            authorizationRequest: res.body.uri,
        });

        const resolved = await client.resolveOpenid4vpAuthorizationRequest({
            authorizationRequestPayload: authRequest.params,
            responseMode: { type: "direct_post" },
        });

        const x5c = values.x5c;
        const vp_token = await preparePresentation(
            {
                iat: Math.floor(Date.now() / 1000),
                aud: resolved.authorizationRequestPayload.client_id as string,
                nonce: resolved.authorizationRequestPayload.nonce,
            },
            values.privateKey,
            x5c,
            statusListService,
            credentialConfigId,
            undefined,
            undefined,
            values.extra,
        );

        const jwt = await encryptVpToken(
            vp_token,
            values.credentialId || "pid",
            resolved,
        );

        const authorizationResponse =
            await client.createOpenid4vpAuthorizationResponse({
                authorizationRequestPayload: authRequest.params,
                authorizationResponsePayload: {
                    response: jwt,
                },
                ...callbacks,
            });
        const submitRes = await client
            .submitOpenid4vpAuthorizationResponse({
                authorizationResponsePayload:
                    authorizationResponse.authorizationResponsePayload,
                authorizationRequestPayload:
                    resolved.authorizationRequestPayload as Openid4vpAuthorizationRequest,
            })
            .catch((err) => {
                console.error("Error submitting presentation:", err);
                throw err;
            });
        console.log(await submitRes.response.json());

        return { res, submitRes, resolved };
    }

    beforeAll(async () => {
        ctx = await setupPresentationTestApp();
        app = ctx.app;
        authToken = ctx.authToken;
        host = ctx.host;
        privateIssuerKey = ctx.privateIssuerKey;
        issuerCertChain = ctx.issuerCertChain;
        statusListService = ctx.statusListService;

        client = new Openid4vpClient({
            callbacks: {
                ...callbacks,
                fetch: createTestFetch(app, () => host),
            },
        });
    });

    afterAll(async () => {
        await app?.close();
    });

    test("present sd jwt credential", async () => {
        const { res, submitRes, resolved } = await submitPresentation({
            requestId: "pid-no-hook",
            credentialId: "pid",
            privateKey: privateIssuerKey,
            x5c: issuerCertChain,
        });

        expect(submitRes).toBeDefined();
        expect(submitRes.response.status).toBe(200);

        // The wallet receives the issuers of the managed trust list as `aki`
        // values, and the presented credential's chain carries one of them.
        const dcqlQuery = resolved.authorizationRequestPayload
            .dcql_query as any;
        const chainAkis = issuerCertChain.flatMap((der) => {
            const keyId = new x509Lib.X509Certificate(der).getExtension(
                x509Lib.AuthorityKeyIdentifierExtension,
            )?.keyId;
            return keyId
                ? [Buffer.from(keyId, "hex").toString("base64url")]
                : [];
        });
        const authorities = dcqlQuery.credentials[0].trusted_authorities;
        expect(authorities).toEqual([
            { type: "aki", values: expect.any(Array) },
        ]);
        expect(
            authorities[0].values.filter((value: string) =>
                chainAkis.includes(value),
            ),
        ).not.toHaveLength(0);

        const sessionResponse = await request(app.getHttpServer())
            .get(`/session/${res.body.session}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(sessionResponse.body).not.toHaveProperty(
            "responseEncryptionPrivateJwk",
        );
    });

    test("present sd jwt credential using claim_sets preference order", async () => {
        await request(app.getHttpServer())
            .post("/verifier/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                id: "pid-claim-sets",
                description: "PID with alternative claim sets",
                dcql_query: {
                    credentials: [
                        {
                            id: "pid",
                            format: "dc+sd-jwt",
                            meta: {
                                vct_values: [
                                    "<TENANT_URL>/credentials-metadata/vct/pid",
                                ],
                            },
                            claims: [
                                { id: "birthdate", path: ["birthdate"] },
                                {
                                    id: "locality",
                                    path: ["address", "locality"],
                                },
                                {
                                    id: "postal_code",
                                    path: ["address", "postal_code"],
                                },
                            ],
                            claim_sets: [
                                ["postal_code"],
                                ["birthdate", "locality"],
                            ],
                            trusted_authorities: FIXTURE_TRUSTED_AUTHORITIES,
                        },
                    ],
                },
            })
            .expect(201);

        const requestBody: PresentationRequest = {
            response_type: ResponseType.URI,
            requestId: "pid-claim-sets",
        };

        const res = await createPresentationRequest(
            app,
            authToken,
            requestBody,
        );

        const authRequest = client.parseOpenid4vpAuthorizationRequest({
            authorizationRequest: res.body.uri,
        });

        const resolved = await client.resolveOpenid4vpAuthorizationRequest({
            authorizationRequestPayload: authRequest.params,
            responseMode: { type: "direct_post" },
        });

        const vp_token = await preparePresentation(
            {
                iat: Math.floor(Date.now() / 1000),
                aud: resolved.authorizationRequestPayload.client_id as string,
                nonce: resolved.authorizationRequestPayload.nonce,
            },
            privateIssuerKey,
            issuerCertChain,
            statusListService,
            credentialConfigId,
        );

        const jwt = await encryptVpToken(vp_token, "pid", resolved);

        const authorizationResponse =
            await client.createOpenid4vpAuthorizationResponse({
                authorizationRequestPayload: authRequest.params,
                authorizationResponsePayload: {
                    response: jwt,
                },
                ...callbacks,
            });

        const submitRes = await client.submitOpenid4vpAuthorizationResponse({
            authorizationResponsePayload:
                authorizationResponse.authorizationResponsePayload,
            authorizationRequestPayload:
                resolved.authorizationRequestPayload as Openid4vpAuthorizationRequest,
        });

        expect(submitRes.response.status).toBe(200);
    });

    test.each([
        { id: "keep-extra", dropUnrequestedClaims: false },
        { id: "drop-extra", dropUnrequestedClaims: true },
        { id: "drop-extra-no-claims", dropUnrequestedClaims: true, claims: [] },
    ])(
        "accepts more claims than requested and returns them as configured: $id",
        async ({
            id,
            dropUnrequestedClaims,
            claims = [{ path: ["birthdate"] }],
        }) => {
            await request(app.getHttpServer())
                .post("/verifier/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    id,
                    dropUnrequestedClaims,
                    dcql_query: {
                        credentials: [
                            {
                                id: "pid",
                                format: "dc+sd-jwt",
                                meta: {
                                    vct_values: [
                                        "<TENANT_URL>/credentials-metadata/vct/pid",
                                    ],
                                },
                                ...(claims.length ? { claims } : {}),
                                trusted_authorities:
                                    FIXTURE_TRUSTED_AUTHORITIES,
                            },
                        ],
                    },
                })
                .expect(201);

            // `address` and `family_name` are always disclosed, `given_name` by choice.
            const { res, submitRes } = await submitPresentation({
                requestId: id,
                credentialId: "pid",
                privateKey: privateIssuerKey,
                x5c: issuerCertChain,
                extra: {
                    claims: { given_name: "Erika", family_name: "Mustermann" },
                    disclosureFrame: { _sd: ["birthdate", "given_name"] },
                    presentationFrame: { given_name: true },
                },
            });
            expect(submitRes.response.status).toBe(200);

            const session = await request(app.getHttpServer())
                .get(`/session/${res.body.session}`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            expect(session.body.status).toBe("completed");
            const [values] = session.body.credentials[0].values;
            expect(values.vct).toContain("/vct/pid");
            const subjectClaims = [
                "birthdate",
                "given_name",
                "family_name",
                "address",
            ].filter((name) => name in values);
            expect(subjectClaims).toEqual(
                {
                    "keep-extra": [
                        "birthdate",
                        "given_name",
                        "family_name",
                        "address",
                    ],
                    "drop-extra": ["birthdate"],
                    "drop-extra-no-claims": ["family_name", "address"],
                }[id],
            );
        },
    );

    test("present sd jwt credential without requesting claims", async () => {
        await request(app.getHttpServer())
            .post("/verifier/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                id: "pid-credential-only",
                description: "Valid PID, no claims requested",
                dcql_query: {
                    credentials: [
                        {
                            id: "pid",
                            format: "dc+sd-jwt",
                            meta: {
                                vct_values: [
                                    "<TENANT_URL>/credentials-metadata/vct/pid",
                                ],
                            },
                            trusted_authorities: FIXTURE_TRUSTED_AUTHORITIES,
                        },
                    ],
                },
            })
            .expect(201);

        const { res, submitRes, resolved } = await submitPresentation({
            requestId: "pid-credential-only",
            credentialId: "pid",
            privateKey: privateIssuerKey,
            x5c: issuerCertChain,
        });

        const dcqlQuery = resolved.authorizationRequestPayload
            .dcql_query as any;
        expect(dcqlQuery.credentials[0]).not.toHaveProperty("claims");
        expect(submitRes.response.status).toBe(200);

        const session = await request(app.getHttpServer())
            .get(`/session/${res.body.session}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(session.body.status).toBe("completed");
    });

    test("present sd jwt credential with A256GCM encryption", async () => {
        const requestBody: PresentationRequest = {
            response_type: ResponseType.URI,
            requestId: "pid-no-hook",
        };

        const res = await createPresentationRequest(
            app,
            authToken,
            requestBody,
        );

        const authRequest = client.parseOpenid4vpAuthorizationRequest({
            authorizationRequest: res.body.uri,
        });

        const resolved = await client.resolveOpenid4vpAuthorizationRequest({
            authorizationRequestPayload: authRequest.params,
            responseMode: { type: "direct_post" },
        });

        const x5c = issuerCertChain;
        const vp_token = await preparePresentation(
            {
                iat: Math.floor(Date.now() / 1000),
                aud: resolved.authorizationRequestPayload.client_id as string,
                nonce: resolved.authorizationRequestPayload.nonce,
            },
            privateIssuerKey,
            x5c,
            statusListService,
            credentialConfigId,
        );

        // Use A256GCM encryption instead of A128GCM
        const jwt = await encryptVpToken(vp_token, "pid", resolved, "A256GCM");

        const authorizationResponse =
            await client.createOpenid4vpAuthorizationResponse({
                authorizationRequestPayload: authRequest.params,
                authorizationResponsePayload: {
                    response: jwt,
                },
                ...callbacks,
            });

        const submitRes = await client.submitOpenid4vpAuthorizationResponse({
            authorizationResponsePayload:
                authorizationResponse.authorizationResponsePayload,
            authorizationRequestPayload:
                resolved.authorizationRequestPayload as Openid4vpAuthorizationRequest,
        });

        expect(submitRes).toBeDefined();
        expect(submitRes.response.status).toBe(200);
    });

    test("should reject a revoked sd jwt credential", async () => {
        // Without an immediate update the list token is only regenerated
        // once its ttl expires, so the revocation would not be served yet.
        const configService = app.get(ConfigService);
        const immediateUpdate = configService.get("STATUS_IMMEDIATE_UPDATE");
        configService.set("STATUS_IMMEDIATE_UPDATE", true);

        try {
            const requestBody: PresentationRequest = {
                response_type: ResponseType.URI,
                requestId: "pid-no-hook",
            };

            const res = await createPresentationRequest(
                app,
                authToken,
                requestBody,
            );
            const sessionId = res.body.session;

            const authRequest = client.parseOpenid4vpAuthorizationRequest({
                authorizationRequest: res.body.uri,
            });

            const resolved = await client.resolveOpenid4vpAuthorizationRequest({
                authorizationRequestPayload: authRequest.params,
                responseMode: { type: "direct_post" },
            });

            // A session of its own, so revoking it leaves the credentials
            // of the other tests valid.
            const credentialSessionId = randomUUID();
            const vp_token = await preparePresentation(
                {
                    iat: Math.floor(Date.now() / 1000),
                    aud: resolved.authorizationRequestPayload
                        .client_id as string,
                    nonce: resolved.authorizationRequestPayload.nonce,
                },
                privateIssuerKey,
                issuerCertChain,
                statusListService,
                credentialConfigId,
                credentialSessionId,
            );

            await statusListService.updateStatus(
                { sessionId: credentialSessionId, status: 1 },
                "root",
                undefined,
                { cause: "api", actor: { type: "system" } },
            );
            // The other tests present credentials from the same list; drop
            // the copy they left in the verifier's cache.
            app.get(StatusListVerifierService).clearCache();

            const jwt = await encryptVpToken(vp_token, "pid", resolved);

            const authorizationResponse =
                await client.createOpenid4vpAuthorizationResponse({
                    authorizationRequestPayload: authRequest.params,
                    authorizationResponsePayload: {
                        response: jwt,
                    },
                    ...callbacks,
                });

            const submitRes = await client.submitOpenid4vpAuthorizationResponse(
                {
                    authorizationResponsePayload:
                        authorizationResponse.authorizationResponsePayload,
                    authorizationRequestPayload:
                        resolved.authorizationRequestPayload as Openid4vpAuthorizationRequest,
                },
            );

            expect(submitRes.response.status).toBe(400);

            const sessionRes = await request(app.getHttpServer())
                .get(`/session/${sessionId}`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);

            expect(sessionRes.body.status).toBe("failed");
            // Revocation is reported with the code an mDOC gets; the
            // status list details stay in the log.
            expect(sessionRes.body.failureCode).toBe("credential_revoked");
            expect(sessionRes.body.outcome).toMatchObject({
                result: "failed",
                error: "credential_revoked",
            });
            expect(sessionRes.body.errorReason).toBe(
                "The credential has been revoked.",
            );

            // The status list is recorded for the verifier's tenant.
            const statusUri = (
                decodeJwt(vp_token.split("~")[0]).status as {
                    status_list: { uri: string };
                }
            ).status_list.uri;
            const stats = await request(app.getHttpServer())
                .get("/cache/stats")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            expect(stats.body.statusListCache.uris).toContain(statusUri);
        } finally {
            configService.set(
                "STATUS_IMMEDIATE_UPDATE",
                immediateUpdate ?? false,
            );
        }
    });

    test("should reject a revoked sd jwt credential whose status list payload was swapped", async () => {
        const configService = app.get(ConfigService);
        const immediateUpdate = configService.get("STATUS_IMMEDIATE_UPDATE");
        configService.set("STATUS_IMMEDIATE_UPDATE", true);

        try {
            const res = await createPresentationRequest(app, authToken, {
                response_type: ResponseType.URI,
                requestId: "pid-no-hook",
            });
            const sessionId = res.body.session;

            const authRequest = client.parseOpenid4vpAuthorizationRequest({
                authorizationRequest: res.body.uri,
            });

            const resolved = await client.resolveOpenid4vpAuthorizationRequest({
                authorizationRequestPayload: authRequest.params,
                responseMode: { type: "direct_post" },
            });

            const credentialSessionId = randomUUID();
            const vp_token = await preparePresentation(
                {
                    iat: Math.floor(Date.now() / 1000),
                    aud: resolved.authorizationRequestPayload
                        .client_id as string,
                    nonce: resolved.authorizationRequestPayload.nonce,
                },
                privateIssuerKey,
                issuerCertChain,
                statusListService,
                credentialConfigId,
                credentialSessionId,
            );

            await statusListService.updateStatus(
                { sessionId: credentialSessionId, status: 1 },
                "root",
                undefined,
                { cause: "api", actor: { type: "system" } },
            );
            app.get(StatusListVerifierService).clearCache();

            // Take the signed list that marks the credential revoked, swap
            // in an all-valid list and keep the original signature.
            const { status } = decodeJwt(vp_token.split("~")[0]) as {
                status: { status_list: { uri: string; idx: number } };
            };
            const statusListUri = new URL(status.status_list.uri);
            const signedRes = await request(app.getHttpServer())
                .get(statusListUri.pathname)
                .trustLocalhost()
                .expect(200);
            const [header, payloadB64, signature] = signedRes.text
                .trim()
                .split(".");
            const payload = JSON.parse(
                Buffer.from(payloadB64, "base64url").toString("utf8"),
            );
            const { bits, lst } = payload.status_list;
            const signedList = StatusList.decompressStatusListFromBytes(
                Buffer.from(lst, "base64url"),
                bits,
            );
            expect(signedList.getStatus(status.status_list.idx)).toBe(1);
            payload.status_list.lst = Buffer.from(
                new StatusList(
                    new Array(signedList.statusList.length).fill(0),
                    bits,
                ).compressStatusListToBytes(),
            ).toString("base64url");
            const forgedPayloadB64 = Buffer.from(
                JSON.stringify(payload),
            ).toString("base64url");

            const statusListNock = nock(statusListUri.origin, {
                allowUnmocked: true,
            })
                .get(statusListUri.pathname)
                .reply(200, `${header}.${forgedPayloadB64}.${signature}`, {
                    "Content-Type": "application/statuslist+jwt",
                });

            const jwt = await encryptVpToken(vp_token, "pid", resolved);

            const authorizationResponse =
                await client.createOpenid4vpAuthorizationResponse({
                    authorizationRequestPayload: authRequest.params,
                    authorizationResponsePayload: {
                        response: jwt,
                    },
                    ...callbacks,
                });

            const submitRes = await client.submitOpenid4vpAuthorizationResponse(
                {
                    authorizationResponsePayload:
                        authorizationResponse.authorizationResponsePayload,
                    authorizationRequestPayload:
                        resolved.authorizationRequestPayload as Openid4vpAuthorizationRequest,
                },
            );

            expect(statusListNock.isDone()).toBe(true);
            expect(submitRes.response.status).toBe(400);

            const sessionRes = await request(app.getHttpServer())
                .get(`/session/${sessionId}`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);

            expect(sessionRes.body.status).toBe("failed");
            expect(sessionRes.body.failureCode).toBe("signature_invalid");
        } finally {
            nock.cleanAll();
            // The verifier cached the forged list under the real URI.
            app.get(StatusListVerifierService).clearCache();
            configService.set(
                "STATUS_IMMEDIATE_UPDATE",
                immediateUpdate ?? false,
            );
        }
    });

    test("handle wallet error response (user_cancelled)", async () => {
        // Create a presentation request to get a session ID
        const requestBody: PresentationRequest = {
            response_type: ResponseType.URI,
            requestId: "pid-no-hook",
        };

        const res = await createPresentationRequest(
            app,
            authToken,
            requestBody,
        );

        const sessionId = res.body.session;

        // Simulate wallet sending an error response instead of a VP token
        // Per OID4VP spec section 6.2, wallets can return OAuth 2.0 error responses
        const errorResponse = await request(app.getHttpServer())
            .post(`/presentations/${walletNonceOf(res.body.uri)}/oid4vp`)
            .trustLocalhost()
            .send({
                error: "access_denied",
                error_description: "User cancelled the presentation request",
                state: walletNonceOf(res.body.uri),
            })
            .expect(200); // OID4VP 1.0 §8.2: processed error responses get 200

        // Verify response is empty (no redirect_uri configured)
        expect(errorResponse.body).toEqual({});

        // Verify the session is marked as failed with error reason
        const sessionRes = await request(app.getHttpServer())
            .get(`/session/${sessionId}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);

        expect(sessionRes.body.status).toBe("failed");
        expect(sessionRes.body.errorReason).toContain("Wallet error");
        expect(sessionRes.body.errorReason).toContain("access_denied");
        expect(sessionRes.body.errorReason).toContain(
            "User cancelled the presentation request",
        );
        expect(sessionRes.body.failureCode).toBe("access_denied");
        expect(sessionRes.body.outcome).toMatchObject({
            result: "failed",
            source: "wallet",
            error: "access_denied",
            description: "User cancelled the presentation request",
        });

        // A repeated error of the wallet adds no other event.
        await request(app.getHttpServer())
            .post(`/presentations/${walletNonceOf(res.body.uri)}/oid4vp`)
            .trustLocalhost()
            .send({
                error: "Jane Doe",
                error_description: "said no",
                state: walletNonceOf(res.body.uri),
            });
        const events = await registerEvents(app, sessionId);
        expect(events.map((event) => event.type)).toEqual([
            "presentation.requested",
            "presentation.rejected",
        ]);
    });

    test("an unregistered wallet error code does not enter the event register", async () => {
        const res = await createPresentationRequest(app, authToken, {
            response_type: ResponseType.URI,
            requestId: "pid-no-hook",
        });
        await request(app.getHttpServer())
            .post(`/presentations/${walletNonceOf(res.body.uri)}/oid4vp`)
            .trustLocalhost()
            .send({
                error: "jane_doe",
                state: walletNonceOf(res.body.uri),
            })
            .expect(200);

        const events = await registerEvents(app, res.body.session);
        expect(events.at(-1)?.details).toMatchObject({
            source: "wallet",
            error: "wallet_other",
        });
        expect(JSON.stringify(events)).not.toContain("jane_doe");
    });

    test("should reject credential signed by untrusted issuer (not in trust list)", async () => {
        // Generate a new key pair that is NOT in the trust list
        const untrustedKeyPair = await generateKeyPair("ES256", {
            extractable: true,
        });

        // Generate a self-signed certificate for the untrusted key
        x509Lib.cryptoProvider.set(globalThis.crypto);
        const untrustedCert =
            await x509Lib.X509CertificateGenerator.createSelfSigned({
                serialNumber: "01",
                name: "CN=Untrusted Issuer",
                notBefore: new Date(),
                notAfter: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
                signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
                keys: {
                    privateKey: untrustedKeyPair.privateKey,
                    publicKey: untrustedKeyPair.publicKey,
                },
            });

        // Convert certificate to base64 for x5c header
        const untrustedCertChain = [untrustedCert.toString("base64")];

        // Create a presentation request
        const requestBody: PresentationRequest = {
            response_type: ResponseType.URI,
            requestId: "pid-no-hook",
        };

        const res = await createPresentationRequest(
            app,
            authToken,
            requestBody,
        );

        const sessionId = res.body.session;

        const authRequest = client.parseOpenid4vpAuthorizationRequest({
            authorizationRequest: res.body.uri,
        });

        const resolved = await client.resolveOpenid4vpAuthorizationRequest({
            authorizationRequestPayload: authRequest.params,
            responseMode: { type: "direct_post" },
        });

        // Create a credential signed with the UNTRUSTED key
        const vp_token = await preparePresentation(
            {
                iat: Math.floor(Date.now() / 1000),
                aud: resolved.authorizationRequestPayload.client_id as string,
                nonce: resolved.authorizationRequestPayload.nonce,
            },
            untrustedKeyPair.privateKey,
            untrustedCertChain,
            statusListService,
            credentialConfigId,
        );

        const jwt = await encryptVpToken(vp_token, "pid", resolved);

        const authorizationResponse =
            await client.createOpenid4vpAuthorizationResponse({
                authorizationRequestPayload: authRequest.params,
                authorizationResponsePayload: {
                    response: jwt,
                },
                ...callbacks,
            });

        // Submit the presentation - should fail
        const submitRes = await client.submitOpenid4vpAuthorizationResponse({
            authorizationResponsePayload:
                authorizationResponse.authorizationResponsePayload,
            authorizationRequestPayload:
                resolved.authorizationRequestPayload as Openid4vpAuthorizationRequest,
        });

        // The submission should succeed (200 per OID4VP spec) but session should fail
        expect(submitRes.response.status).toBe(400);

        // Verify the session is marked as failed with trust-related error
        const sessionRes = await request(app.getHttpServer())
            .get(`/session/${sessionId}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);

        expect(sessionRes.body.status).toBe("failed");
        // Error should mention trust chain, signature validation, or untrusted issuer
        // The system may fail at signature verification (when x5c doesn't chain to trust anchor)
        // or at trust list matching - both indicate credential rejection from untrusted source
        expect(sessionRes.body.errorReason).toMatch(
            /trust|chain|no_trusted_entity_match|Invalid.*Signature/i,
        );
        // Classified failures name the failing credential in the outcome.
        expect(sessionRes.body.failureCode).toEqual(expect.any(String));
        expect(sessionRes.body.outcome.source).toBe("verifier");
        expect(sessionRes.body.outcome.credentials).toEqual([
            {
                id: "pid",
                format: "dc+sd-jwt",
                verified: false,
                error: sessionRes.body.failureCode,
                message: sessionRes.body.errorReason,
            },
        ]);
    });

    test("should reject a trusted credential whose vct is not in vct_values", async () => {
        const res = await createPresentationRequest(app, authToken, {
            response_type: ResponseType.URI,
            requestId: "pid-no-hook",
        });
        const authRequest = client.parseOpenid4vpAuthorizationRequest({
            authorizationRequest: res.body.uri,
        });
        const resolved = await client.resolveOpenid4vpAuthorizationRequest({
            authorizationRequestPayload: authRequest.params,
            responseMode: { type: "direct_post" },
        });

        // Signed by the trusted issuer, but of another type.
        const vp_token = await preparePresentation(
            {
                iat: Math.floor(Date.now() / 1000),
                aud: resolved.authorizationRequestPayload.client_id as string,
                nonce: resolved.authorizationRequestPayload.nonce,
            },
            privateIssuerKey,
            issuerCertChain,
            statusListService,
            credentialConfigId,
            "type-mismatch",
            "ES256",
            { claims: { vct: "urn:eudi:other:1" } },
        );
        const jwt = await encryptVpToken(vp_token, "pid", resolved);
        const authorizationResponse =
            await client.createOpenid4vpAuthorizationResponse({
                authorizationRequestPayload: authRequest.params,
                authorizationResponsePayload: { response: jwt },
                ...callbacks,
            });
        const submitRes = await client.submitOpenid4vpAuthorizationResponse({
            authorizationResponsePayload:
                authorizationResponse.authorizationResponsePayload,
            authorizationRequestPayload:
                resolved.authorizationRequestPayload as Openid4vpAuthorizationRequest,
        });
        expect(submitRes.response.status).toBe(400);

        const sessionRes = await request(app.getHttpServer())
            .get(`/session/${res.body.session}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(sessionRes.body.status).toBe("failed");
        expect(sessionRes.body.failureCode).toBe("credential_type_mismatch");
        expect(sessionRes.body.credentials).toBeNull();
        expect(sessionRes.body.outcome).toMatchObject({
            result: "failed",
            source: "verifier",
            error: "credential_type_mismatch",
            message: `Credential 'pid' is not of a requested type: vct_values accepts ${host}/issuers/root/credentials-metadata/vct/pid, urn:eudi:pid:1`,
        });
    });

    // A claim name is one claims path element, whatever it holds (OID4VP 1.0
    // §7.1): a URI with `.` or a name with `~` must match the disclosed
    // claim of that name (issue #1956).
    describe("claim names with '.' and '~'", () => {
        const uriClaim = "https://example.com/claims/membership_number";
        const tildeClaim = "member~id";

        beforeAll(async () => {
            await request(app.getHttpServer())
                .post("/verifier/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    id: "pid-special-claim-names",
                    description: "PID with claim names holding '.' and '~'",
                    dcql_query: {
                        credentials: [
                            {
                                id: "pid",
                                format: "dc+sd-jwt",
                                meta: {
                                    vct_values: [
                                        "<TENANT_URL>/credentials-metadata/vct/pid",
                                    ],
                                },
                                claims: [
                                    { path: [uriClaim] },
                                    { path: [tildeClaim] },
                                ],
                                trusted_authorities:
                                    FIXTURE_TRUSTED_AUTHORITIES,
                            },
                        ],
                    },
                })
                .expect(201);
        });

        /**
         * Presents a credential that issues both claims as selective
         * disclosures and discloses the given ones.
         */
        async function present(disclosed: string[]) {
            const { res, submitRes } = await submitPresentation({
                requestId: "pid-special-claim-names",
                credentialId: "pid",
                privateKey: privateIssuerKey,
                x5c: issuerCertChain,
                extra: {
                    claims: { [uriClaim]: "M-4711", [tildeClaim]: "42" },
                    disclosureFrame: { _sd: [uriClaim, tildeClaim] },
                    presentationFrame: Object.fromEntries(
                        disclosed.map((claim) => [claim, true]),
                    ),
                },
            });
            const sessionRes = await request(app.getHttpServer())
                .get(`/session/${res.body.session}`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            return {
                status: submitRes.response.status,
                session: sessionRes.body,
            };
        }

        test("accepts the presentation when the claims are disclosed", async () => {
            const { status, session } = await present([uriClaim, tildeClaim]);
            expect(status).toBe(200);
            expect(session.status).toBe("completed");
            expect(session.credentials[0].values[0]).toMatchObject({
                [uriClaim]: "M-4711",
                [tildeClaim]: "42",
            });
        });

        test("rejects the presentation when a claim is not disclosed", async () => {
            const { status, session } = await present([uriClaim]);
            expect(status).toBe(400);
            expect(session.status).toBe("failed");
            expect(session.outcome).toMatchObject({
                result: "failed",
                source: "verifier",
                message: `Missing required claims for credential 'pid': ${tildeClaim}`,
            });
        });
    });
});
