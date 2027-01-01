import { randomUUID } from "node:crypto";
import "reflect-metadata";
import { INestApplication } from "@nestjs/common";
import {
    Openid4vpAuthorizationRequest,
    Openid4vpClient,
} from "@openid4vc/openid4vp";
import { CryptoKey, decodeJwt, EncryptJWT, type JWK } from "jose";
import request from "supertest";
import { App } from "supertest/types";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { StatusListService } from "../../src/issuer/status-list/status-list.service.js";
import { ResponseType } from "../../src/verifier/oid4vp/dto/presentation-request.dto.js";
import {
    callbacks,
    createPresentationRequest,
    createTestFetch,
    encryptVpToken,
    PresentationTestContext,
    preparePresentation,
    setupPresentationTestApp,
} from "../utils.js";

/**
 * E2E tests for OID4VP Section 13.3 — direct_post response mode security.
 *
 * Validates:
 *  - walletNonce / session ID separation (transaction-id vs request-id)
 *  - Authorization request JWT uses walletNonce in state & response_uri
 *  - response_code generation and inclusion in redirect_uri
 *  - Frontend polling uses session ID (not walletNonce)
 *  - Session ID is not exposed in wallet-facing URLs
 */
describe("Presentation - Direct Post Security (Section 13.3)", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let host: string;
    let privateIssuerKey: CryptoKey;
    let issuerCertChain: string[];
    let statusListService: StatusListService;
    let ctx: PresentationTestContext;

    const credentialConfigId = "pid";

    let client: Openid4vpClient;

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

    // ─── walletNonce / session ID separation ───────────────────────────

    test("offer response returns session ID that differs from walletNonce in request_uri", async () => {
        const res = await createPresentationRequest(app, authToken, {
            response_type: ResponseType.URI,
            requestId: "pid-no-hook",
        });

        expect(res.status).toBe(201);

        const sessionId: string = res.body.session;
        const uri: string = res.body.uri;

        // Extract the walletNonce from request_uri in the uri query string
        const requestUriParam = new URLSearchParams(uri).get("request_uri")!;
        // request_uri format: {host}/presentations/{walletNonce}/oid4vp/request
        const walletNonce = requestUriParam
            .split("/presentations/")[1]
            .split("/oid4vp")[0];

        expect(sessionId).toBeDefined();
        expect(walletNonce).toBeDefined();
        // The walletNonce used in wallet-facing URLs must be different from the session ID
        expect(walletNonce).not.toBe(sessionId);
    });

    test("crossDeviceUri also uses walletNonce, not session ID", async () => {
        const res = await createPresentationRequest(app, authToken, {
            response_type: ResponseType.URI,
            requestId: "pid-no-hook",
        });

        const sessionId: string = res.body.session;
        const crossDeviceUri: string = res.body.crossDeviceUri;

        const requestUriParam = new URLSearchParams(crossDeviceUri).get(
            "request_uri",
        )!;
        const walletNonce = requestUriParam
            .split("/presentations/")[1]
            .split("/oid4vp")[0];

        expect(walletNonce).not.toBe(sessionId);
    });

    // ─── Authorization request JWT validation ──────────────────────────

    test("authorization request JWT state matches walletNonce (not session ID)", async () => {
        const res = await createPresentationRequest(app, authToken, {
            response_type: ResponseType.URI,
            requestId: "pid-no-hook",
        });

        const sessionId: string = res.body.session;
        const uri: string = res.body.uri;
        const requestUriParam = new URLSearchParams(uri).get("request_uri")!;
        const walletNonce = requestUriParam
            .split("/presentations/")[1]
            .split("/oid4vp")[0];

        // Fetch the authorization request JWT via the wallet-facing endpoint
        const authReqRes = await request(app.getHttpServer())
            .get(`/presentations/${walletNonce}/oid4vp/request`)
            .trustLocalhost()
            .expect(200);

        const jwt = authReqRes.text;
        const payload = decodeJwt(jwt);

        // state in the JWT must be the walletNonce
        expect(payload.state).toBe(walletNonce);
        expect(payload.state).not.toBe(sessionId);
    });

    test("authorization request JWT response_uri contains walletNonce (not session ID)", async () => {
        const res = await createPresentationRequest(app, authToken, {
            response_type: ResponseType.URI,
            requestId: "pid-no-hook",
        });

        const sessionId: string = res.body.session;
        const uri: string = res.body.uri;
        const requestUriParam = new URLSearchParams(uri).get("request_uri")!;
        const walletNonce = requestUriParam
            .split("/presentations/")[1]
            .split("/oid4vp")[0];

        const authReqRes = await request(app.getHttpServer())
            .get(`/presentations/${walletNonce}/oid4vp/request`)
            .trustLocalhost()
            .expect(200);

        const payload = decodeJwt(authReqRes.text);
        const responseUri = payload.response_uri as string;

        // response_uri must contain walletNonce, not the session ID
        expect(responseUri).toContain(`/presentations/${walletNonce}/oid4vp`);
        expect(responseUri).not.toContain(`/presentations/${sessionId}/oid4vp`);
    });

    // ─── Session ID cannot be used on wallet-facing endpoints ──────────

    test("using session ID on the wallet-facing endpoints fails and changes nothing", async () => {
        const res = await createPresentationRequest(app, authToken, {
            response_type: ResponseType.URI,
            requestId: "pid-no-hook",
        });

        const sessionId: string = res.body.session;
        const uri: string = res.body.uri;
        const requestUriParam = new URLSearchParams(uri).get("request_uri")!;
        expect(requestUriParam).not.toContain(`/presentations/${sessionId}/`);

        // The session ID is no secret: the management API lists it.
        const unknown = randomUUID();
        const request_ = (id: string) =>
            request(app.getHttpServer())
                .get(`/presentations/${id}/oid4vp/request`)
                .trustLocalhost();
        const answer = (id: string) =>
            request(app.getHttpServer())
                .post(`/presentations/${id}/oid4vp`)
                .trustLocalhost()
                .send({ error: "access_denied", state: id });
        const [byId, byUnknown] = await Promise.all([
            request_(sessionId),
            request_(unknown),
        ]);
        expect(byId.status).not.toBe(200);
        expect(byId.status).toBe(byUnknown.status);
        const [answerById, answerByUnknown] = [
            await answer(sessionId),
            await answer(unknown),
        ];
        expect(answerById.status).not.toBe(200);
        expect(answerById.status).toBe(answerByUnknown.status);

        const session = await request(app.getHttpServer())
            .get(`/session/${sessionId}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(session.body.status).toBe("active");
    });

    // ─── Rejected encrypted responses ──────────────────────────────────

    test("a response that cannot be decrypted gets 400 and leaves the session open", async () => {
        const res = await createPresentationRequest(app, authToken, {
            response_type: ResponseType.URI,
            requestId: "pid-no-hook",
        });
        const sessionId: string = res.body.session;
        const walletNonce = new URLSearchParams(res.body.uri)
            .get("request_uri")!
            .split("/presentations/")[1]
            .split("/oid4vp")[0];

        const authReqRes = await request(app.getHttpServer())
            .get(`/presentations/${walletNonce}/oid4vp/request`)
            .trustLocalhost()
            .expect(200);
        const { client_metadata } = decodeJwt(authReqRes.text) as {
            client_metadata: { jwks: { keys: JWK[] } };
        };
        const encryptionJwk = client_metadata.jwks.keys[0];
        expect(encryptionJwk.alg).toBe("ECDH-ES");
        const notYetValid = await new EncryptJWT({ vp_token: {} })
            .setProtectedHeader({
                alg: "ECDH-ES",
                enc: "A128GCM",
                kid: encryptionJwk.kid,
            })
            .setNotBefore(Math.floor(Date.now() / 1000) + 600)
            .encrypt(encryptionJwk);
        // Encryption the request did not advertise: its key says ECDH-ES
        // (HAIP Section 5) and its encrypted_response_enc_values_supported
        // lists A128GCM and A256GCM only. jose refuses a JWK whose alg
        // differs from the header, so the alg goes with the key.
        const notAdvertised = await Promise.all(
            [
                { alg: "ECDH-ES+A128KW", enc: "A128GCM" },
                { alg: "ECDH-ES+A256KW", enc: "A256GCM" },
                { alg: "ECDH-ES", enc: "A128CBC-HS256" },
            ].map((header) =>
                new EncryptJWT({ vp_token: {} })
                    .setProtectedHeader({ ...header, kid: encryptionJwk.kid })
                    .encrypt({ ...encryptionJwk, alg: header.alg }),
            ),
        );

        for (const response of ["not-a-jwe", notYetValid, ...notAdvertised]) {
            const answer = await request(app.getHttpServer())
                .post(`/presentations/${walletNonce}/oid4vp`)
                .trustLocalhost()
                .type("form")
                .send({ response })
                .expect(400);
            expect(answer.body.message).toMatch(
                /^Could not decrypt the authorization response: /,
            );
        }

        const session = await request(app.getHttpServer())
            .get(`/session/${sessionId}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(session.body.status).toBe("fetched");
    });

    /**
     * Creates a presentation request and answers it with a PID
     * presentation. The encrypted payload holds the `vp_token` and the
     * members `claims` returns for the request's `state` and the
     * presentation, which may replace the `vp_token`.
     * @returns the session ID, the HTTP status and the body of the answer
     */
    async function answerWithPid(
        claims: (
            requestState: string | undefined,
            presentation: string,
        ) => Record<string, unknown>,
    ): Promise<{
        sessionId: string;
        status: number;
        body: Record<string, unknown>;
    }> {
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
        const payload = resolved.authorizationRequestPayload;
        const vp_token = await preparePresentation(
            {
                iat: Math.floor(Date.now() / 1000),
                aud: payload.client_id as string,
                nonce: payload.nonce,
            },
            privateIssuerKey,
            issuerCertChain,
            statusListService,
            credentialConfigId,
        );
        const response = await new EncryptJWT({
            vp_token: { pid: [vp_token] },
            ...claims(payload.state, vp_token),
        })
            .setProtectedHeader({ alg: "ECDH-ES", enc: "A128GCM" })
            .encrypt(payload.client_metadata!.jwks!.keys[0] as JWK);

        const answer = await request(app.getHttpServer())
            .post(new URL(payload.response_uri as string).pathname)
            .trustLocalhost()
            .type("form")
            .send({ response });
        return {
            sessionId: res.body.session,
            status: answer.status,
            body: answer.body,
        };
    }

    // OID4VP 1.0 §8.1 and §8.6: each vp_token entry is an array; a single
    // presentation in its place, the shape of drafts before 1.0, is refused.
    test("a vp_token entry that is no array gets 400 and keeps the session", async () => {
        const { sessionId, status, body } = await answerWithPid(
            (state, presentation) => ({
                state,
                vp_token: { pid: presentation },
            }),
        );
        expect(status).toBe(400);
        expect(body.message).toMatch(
            /vp_token entry pid must be an array of presentations/,
        );

        const session = await request(app.getHttpServer())
            .get(`/session/${sessionId}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(session.body.status).toBe("fetched");
        expect(session.body.credentials ?? []).toHaveLength(0);
    });

    test.each([
        ["without state", undefined, /^State missing: /],
        ["with another state", "other-state", /^State mismatch: /],
    ])(
        "a response %s gets 400 and fails the session",
        async (_kind, state, reason) => {
            const { sessionId, status } = await answerWithPid(() =>
                state ? { state } : {},
            );
            expect(status).toBe(400);

            const session = await request(app.getHttpServer())
                .get(`/session/${sessionId}`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            expect(session.body.status).toBe("failed");
            expect(session.body.errorReason).toMatch(
                new RegExp(
                    `^Presentation validation failed: ${reason.source.slice(1)}`,
                ),
            );
        },
    );

    // ─── Frontend polling uses session ID ──────────────────────────────

    test("frontend can poll session status using session ID", async () => {
        const res = await createPresentationRequest(app, authToken, {
            response_type: ResponseType.URI,
            requestId: "pid-no-hook",
        });

        const sessionId: string = res.body.session;

        // Frontend polls with session ID → should work
        const sessionRes = await request(app.getHttpServer())
            .get(`/session/${sessionId}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);

        expect(sessionRes.body.id).toBe(sessionId);
        expect(sessionRes.body.status).toBe("active");
    });

    // ─── response_code in redirect_uri ─────────────────────────────────

    test("successful presentation with redirectUri includes response_code", async () => {
        const redirectUri = "https://example.com/callback?session={sessionId}";

        const res = await createPresentationRequest(app, authToken, {
            response_type: ResponseType.URI,
            requestId: "pid-no-hook",
            redirectUri,
        });

        const sessionId: string = res.body.session;

        // Resolve the wallet-facing authorization request
        const authRequest = client.parseOpenid4vpAuthorizationRequest({
            authorizationRequest: res.body.uri,
        });

        const resolved = await client.resolveOpenid4vpAuthorizationRequest({
            authorizationRequestPayload: authRequest.params,
            responseMode: { type: "direct_post" },
        });

        // Prepare and encrypt VP token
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

        const body = await submitRes.response.json();

        // The redirect_uri must include a response_code query parameter
        expect(body.redirect_uri).toBeDefined();
        const redirectUrl = new URL(body.redirect_uri);
        const responseCode = redirectUrl.searchParams.get("response_code");
        expect(responseCode).toBeDefined();
        expect(responseCode!.length).toBeGreaterThan(0);

        // The response is accepted once: the same one again is refused and
        // gives no second response_code.
        const replay = await client.submitOpenid4vpAuthorizationResponse({
            authorizationResponsePayload:
                authorizationResponse.authorizationResponsePayload,
            authorizationRequestPayload:
                resolved.authorizationRequestPayload as Openid4vpAuthorizationRequest,
        });
        expect(replay.response.status).toBeGreaterThanOrEqual(400);
        expect(replay.response.status).toBeLessThan(500);
        expect(JSON.stringify(await replay.response.json())).not.toContain(
            "response_code",
        );

        // The redirect_uri should also contain the sessionId placeholder replaced
        expect(redirectUrl.searchParams.get("session")).toBe(sessionId);
    });

    test("response_code is stored in session after successful presentation", async () => {
        const redirectUri = "https://example.com/done?session={sessionId}";

        const res = await createPresentationRequest(app, authToken, {
            response_type: ResponseType.URI,
            requestId: "pid-no-hook",
            redirectUri,
        });

        const sessionId: string = res.body.session;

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

        await client.submitOpenid4vpAuthorizationResponse({
            authorizationResponsePayload:
                authorizationResponse.authorizationResponsePayload,
            authorizationRequestPayload:
                resolved.authorizationRequestPayload as Openid4vpAuthorizationRequest,
        });

        // Check session — responseCode should be set
        const sessionRes = await request(app.getHttpServer())
            .get(`/session/${sessionId}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);

        expect(sessionRes.body.status).toBe("completed");
        expect(sessionRes.body.responseCode).toBeDefined();
        expect(sessionRes.body.responseCode.length).toBeGreaterThan(0);
    });

    test("response_code is unique per presentation", async () => {
        const redirectUri = "https://example.com/result";

        async function performPresentation() {
            const res = await createPresentationRequest(app, authToken, {
                response_type: ResponseType.URI,
                requestId: "pid-no-hook",
                redirectUri,
            });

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
                    aud: resolved.authorizationRequestPayload
                        .client_id as string,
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

            const submitRes = await client.submitOpenid4vpAuthorizationResponse(
                {
                    authorizationResponsePayload:
                        authorizationResponse.authorizationResponsePayload,
                    authorizationRequestPayload:
                        resolved.authorizationRequestPayload as Openid4vpAuthorizationRequest,
                },
            );

            const body = await submitRes.response.json();
            const redirectUrl = new URL(body.redirect_uri);
            return redirectUrl.searchParams.get("response_code")!;
        }

        const code1 = await performPresentation();
        const code2 = await performPresentation();

        expect(code1).toBeDefined();
        expect(code2).toBeDefined();
        // Each presentation must generate a unique response_code
        expect(code1).not.toBe(code2);
    });

    // ─── Wallet error flow preserves security model ────────────────────

    test("wallet error with redirectUri does not include response_code", async () => {
        const redirectUri = "https://example.com/callback?session={sessionId}";

        const res = await createPresentationRequest(app, authToken, {
            response_type: ResponseType.URI,
            requestId: "pid-no-hook",
            redirectUri,
        });

        const uri: string = res.body.uri;
        const requestUriParam = new URLSearchParams(uri).get("request_uri")!;
        const walletNonce = requestUriParam
            .split("/presentations/")[1]
            .split("/oid4vp")[0];

        // Simulate wallet sending an error using the walletNonce in the URL
        const errorRes = await request(app.getHttpServer())
            .post(`/presentations/${walletNonce}/oid4vp`)
            .trustLocalhost()
            .send({
                error: "access_denied",
                error_description: "User declined",
                state: walletNonce,
            })
            .expect(200);

        // Error redirect should NOT include a response_code
        expect(errorRes.body.redirect_uri).toBeDefined();
        const redirectUrl = new URL(errorRes.body.redirect_uri);
        expect(redirectUrl.searchParams.has("response_code")).toBe(false);
        expect(redirectUrl.searchParams.get("error")).toBe("access_denied");
    });

    test("keeps the redirectUri encoded and its fragment last", async () => {
        const res = await createPresentationRequest(app, authToken, {
            response_type: ResponseType.URI,
            requestId: "pid-no-hook",
            redirectUri:
                "https://example.com/done/{sessionId}?next=%2Fcart%3Fa%3D1&promo=100%#step",
        }).expect(201);
        const walletNonce = new URLSearchParams(res.body.uri)
            .get("request_uri")!
            .split("/presentations/")[1]
            .split("/oid4vp")[0];

        const answer = await request(app.getHttpServer())
            .post(`/presentations/${walletNonce}/oid4vp`)
            .trustLocalhost()
            .send({ error: "access_denied", state: walletNonce })
            .expect(200);

        expect(answer.body.redirect_uri).toBe(
            `https://example.com/done/${res.body.session}?next=%2Fcart%3Fa%3D1&promo=100%25&error=access_denied#step`,
        );
    });

    test("answers without a redirect when the request sets an empty redirectUri over the configured one", async () => {
        const configured = await request(app.getHttpServer())
            .get("/verifier/config/pid-no-hook")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        const setRedirect = (redirectUri: string | null) =>
            request(app.getHttpServer())
                .patch("/verifier/config/pid-no-hook")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({ redirectUri })
                .expect(200);
        const decline = async (redirectUri?: string) => {
            const res = await createPresentationRequest(app, authToken, {
                response_type: ResponseType.URI,
                requestId: "pid-no-hook",
                ...(redirectUri === undefined ? {} : { redirectUri }),
            }).expect(201);
            const walletNonce = new URLSearchParams(res.body.uri)
                .get("request_uri")!
                .split("/presentations/")[1]
                .split("/oid4vp")[0];
            const answer = await request(app.getHttpServer())
                .post(`/presentations/${walletNonce}/oid4vp`)
                .trustLocalhost()
                .send({ error: "access_denied", state: walletNonce })
                .expect(200);
            return answer.body;
        };

        await setRedirect("https://example.com/configured");
        try {
            // Control: without a value in the request, the configured one applies.
            await expect(decline()).resolves.toEqual({
                redirect_uri:
                    "https://example.com/configured?error=access_denied",
            });
            await expect(decline("")).resolves.toEqual({});
        } finally {
            await setRedirect(configured.body.redirectUri ?? null);
        }
    });

    test.each([
        ["/done", "redirectUri must be an absolute URI"],
        [
            "javascript:alert(1)",
            "redirectUri must not use the scheme javascript:",
        ],
    ])(
        "refuses the redirectUri %s in a request and a configuration",
        async (redirectUri, message) => {
            const offer = await createPresentationRequest(app, authToken, {
                response_type: ResponseType.URI,
                requestId: "pid-no-hook",
                redirectUri,
            }).expect(400);
            expect(JSON.stringify(offer.body)).toContain(message);

            const config = await request(app.getHttpServer())
                .patch("/verifier/config/pid-no-hook")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({ redirectUri })
                .expect(400);
            expect(JSON.stringify(config.body)).toContain(message);
        },
    );

    // ─── walletNonce changes on session re-use ─────────────────────────

    test("walletNonce is different for each offer even with same config", async () => {
        const [res1, res2] = await Promise.all([
            createPresentationRequest(app, authToken, {
                response_type: ResponseType.URI,
                requestId: "pid-no-hook",
            }),
            createPresentationRequest(app, authToken, {
                response_type: ResponseType.URI,
                requestId: "pid-no-hook",
            }),
        ]);

        const uri1: string = res1.body.uri;
        const uri2: string = res2.body.uri;
        const requestUri1 = new URLSearchParams(uri1).get("request_uri")!;
        const requestUri2 = new URLSearchParams(uri2).get("request_uri")!;
        const nonce1 = requestUri1
            .split("/presentations/")[1]
            .split("/oid4vp")[0];
        const nonce2 = requestUri2
            .split("/presentations/")[1]
            .split("/oid4vp")[0];

        // Each offer must produce a unique walletNonce
        expect(nonce1).not.toBe(nonce2);
    });

    // ─── Full flow integrity: walletNonce works end-to-end ────────────

    test("complete presentation flow works with walletNonce-based URLs", async () => {
        const res = await createPresentationRequest(app, authToken, {
            response_type: ResponseType.URI,
            requestId: "pid-no-hook",
        });

        const sessionId: string = res.body.session;

        // Use the Openid4vpClient exactly as a real wallet would
        const authRequest = client.parseOpenid4vpAuthorizationRequest({
            authorizationRequest: res.body.uri,
        });

        const resolved = await client.resolveOpenid4vpAuthorizationRequest({
            authorizationRequestPayload: authRequest.params,
            responseMode: { type: "direct_post" },
        });

        // Verify the resolved request uses walletNonce, not sessionId
        const resolvedResponseUri = (
            resolved.authorizationRequestPayload as any
        ).response_uri as string;
        expect(resolvedResponseUri).not.toContain(
            `/presentations/${sessionId}/`,
        );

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

        // Session should be completed when polled by session ID
        const sessionRes = await request(app.getHttpServer())
            .get(`/session/${sessionId}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);

        expect(sessionRes.body.status).toBe("completed");
        expect(sessionRes.body.credentials).toBeDefined();
        expect(sessionRes.body.credentials.length).toBeGreaterThan(0);
    });

    // OID4VP 1.0 Section 8.1: the client MUST ignore unrecognized parameters.
    test("a response with an unrecognized parameter completes the session", async () => {
        const { sessionId, status } = await answerWithPid((state) => ({
            state,
            foo: "bar",
        }));
        expect(status).toBe(200);

        const session = await request(app.getHttpServer())
            .get(`/session/${sessionId}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(session.body.status).toBe("completed");
    });
});
