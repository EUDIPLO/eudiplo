import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { decodeJwt, exportJWK, generateKeyPair, SignJWT } from "jose";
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
import { hashAuthorizationCode } from "../../src/issuer/issuance/oid4vci/authorization/domain/token-grant-rules.js";
import { ChainedAsSessionEntity } from "../../src/issuer/issuance/oid4vci/authorization/shared/entities/chained-as-session.entity.js";
import { CleanupSessions } from "../../src/session/application/cleanup-sessions.js";
import { CreateSession } from "../../src/session/application/create-session.js";
import { SessionStore } from "../../src/session/application/session-store.js";
import { SessionStatus } from "../../src/session/domain/session-state.js";
import { Session } from "../../src/session/entities/session.entity.js";
import {
    SESSION_REPOSITORY,
    type SessionRepository,
} from "../../src/session/ports/session.repository.js";
import { createScopedConfiguration, setupIssuanceTestApp } from "../utils.js";

const UPSTREAM = "http://mock-keycloak:8080/realms/test";
const CONFIG_ID = "pid-no-key";
/** Same credential as CONFIG_ID, with a scope of its own. */
const OTHER_ID = "other-credential";
const REDIRECT_URI = "http://wallet.example.com/callback";
const CODE_VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CODE_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

/**
 * Wallet-initiated issuance (no `issuer_state`) through the authorization
 * servers that keep a session of their own: the issuance session is created
 * by the pushed authorization request.
 */
describe("Issuance - wallet-initiated on hosted authorization servers", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let tenantId: string;

    beforeAll(async () => {
        const ctx = await setupIssuanceTestApp({ exceptionFilter: true });
        app = ctx.app;
        authToken = ctx.authToken;
        tenantId = "root";
        await createScopedConfiguration(app, authToken, OTHER_ID);
    });

    beforeEach(() => {
        nock.cleanAll();
        const idToken = [{ alg: "none" }, { iss: UPSTREAM, sub: "user-1" }]
            .map((part) =>
                Buffer.from(JSON.stringify(part)).toString("base64url"),
            )
            .join(".");
        nock(UPSTREAM)
            .get("/.well-known/openid-configuration")
            .reply(200, {
                issuer: UPSTREAM,
                authorization_endpoint: `${UPSTREAM}/auth`,
                token_endpoint: `${UPSTREAM}/token`,
                jwks_uri: `${UPSTREAM}/certs`,
                response_types_supported: ["code"],
            })
            .persist()
            .post("/token")
            .reply(200, {
                access_token: "upstream-access-token",
                token_type: "Bearer",
                expires_in: 3600,
                id_token: `${idToken}.`,
            })
            .persist();
    });

    afterAll(async () => {
        nock.cleanAll();
        await app?.close();
    });

    const get = (path: string) =>
        request(app.getHttpServer()).get(path).trustLocalhost().redirects(0);
    const post = (path: string, body: object = {}) =>
        request(app.getHttpServer()).post(path).trustLocalhost().send(body);

    async function configure(
        walletInitiated: boolean,
        refreshTokenClaims: "session" | "token" = "session",
        requireDPoP = false,
    ) {
        const common = {
            walletAttestationRequired: false,
            requireDPoP,
            token: { refreshTokenEnabled: true, refreshTokenClaims },
            ...(walletInitiated
                ? { walletInitiatedRedirectUris: [REDIRECT_URI] }
                : {}),
        };
        await post("/issuer/config", {
            walletAttestationRequired: false,
            dPopRequired: false,
            authorizationServers: [
                {
                    id: "chained-auth",
                    type: "chained",
                    upstream: {
                        issuer: UPSTREAM,
                        clientId: "eudiplo",
                        clientSecret: "secret",
                        scopes: ["openid"],
                    },
                    ...common,
                },
                {
                    id: "vp-as",
                    type: "oid4vp",
                    presentationConfigId: "pid",
                    ...common,
                },
            ],
        })
            .set("Authorization", `Bearer ${authToken}`)
            .expect(201);
    }

    const servers = [
        { type: "chained", path: "/issuers/root/chained-as" },
        { type: "oid4vp", path: "/issuers/root/authorization-servers/vp-as" },
    ];

    const par = (path: string, body: object = {}) =>
        post(`${path}/par`, {
            response_type: "code",
            client_id: "test-wallet",
            redirect_uri: REDIRECT_URI,
            code_challenge: CODE_CHALLENGE,
            code_challenge_method: "S256",
            scope: OTHER_ID,
            ...body,
        });

    const requestConfiguration = {
        scope: undefined,
        authorization_details: [
            {
                type: "openid_credential",
                credential_configuration_id: CONFIG_ID,
            },
        ],
    };

    const cancel = (sessionId: string) =>
        post(`/session/${sessionId}/cancel`).set(
            "Authorization",
            `Bearer ${authToken}`,
        );

    const redeem = (path: string, code: string) =>
        post(`${path}/token`, {
            grant_type: "authorization_code",
            code,
            redirect_uri: REDIRECT_URI,
            code_verifier: CODE_VERIFIER,
        });

    /** From PAR to the token response, with the login or presentation done. */
    async function authorize(type: string, path: string, body: object) {
        const code = await authorizationCode(type, path, body);
        const token = await redeem(path, code).expect(200);
        return token.body as { access_token: string; refresh_token?: string };
    }

    /** `beforeCallback` runs while the user is at the login or presentation. */
    async function authorizationCode(
        type: string,
        path: string,
        body: object,
        beforeCallback?: () => Promise<void>,
    ) {
        const pushed = await par(path, body).expect(201);
        const requestUri: string = pushed.body.request_uri;
        const authorized = await get(`${path}/authorize`).query({
            client_id: "test-wallet",
            request_uri: requestUri,
        });
        await beforeCallback?.();
        let callback: request.Response;
        if (type === "chained") {
            callback = await get(`${path}/callback`).query({
                code: "upstream-code",
                state: new URL(authorized.headers.location).searchParams.get(
                    "state",
                ),
            });
        } else {
            expect(authorized.status).toBe(200);
            // Stands in for the wallet's verified presentation.
            const verifierSession = requestUri.split(":").at(-1)!;
            await app
                .get(SessionStore)
                .updateForTenant(tenantId, verifierSession, {
                    status: SessionStatus.Completed,
                    responseCode: "vp-response-code",
                    credentials: [
                        { id: "pid", values: [{ given_name: "ERIKA" }] },
                    ] as any,
                });
            callback = await get(`${path}/vp-callback`).query({
                cas: verifierSession,
                response_code: "vp-response-code",
            });
        }
        expect(callback.status).toBe(302);
        return new URL(callback.headers.location).searchParams.get("code")!;
    }

    async function requestCredential(
        accessToken: string,
        configurationId = CONFIG_ID,
    ) {
        const nonce = await post("/issuers/root/vci/nonce").expect(200);
        const key = await generateKeyPair("ES256", { extractable: true });
        const proof = await new SignJWT({ nonce: nonce.body.c_nonce })
            .setProtectedHeader({
                alg: "ES256",
                typ: "openid4vci-proof+jwt",
                jwk: await exportJWK(key.publicKey),
            })
            .setAudience("http://localhost:3000/issuers/root")
            .setIssuedAt()
            .sign(key.privateKey);
        return post("/issuers/root/vci/credential", {
            credential_configuration_id: configurationId,
            proofs: { jwt: [proof] },
        }).set("Authorization", `Bearer ${accessToken}`);
    }

    const sessionCount = () =>
        app.get(DataSource).getRepository(Session).count();

    const issuanceSessionOf = (accessToken: string) =>
        decodeJwt(accessToken).issuer_state as string;

    describe.each(servers)("$type", ({ type, path }) => {
        test("issues the credential the wallet requested, and again after a refresh", async () => {
            await configure(true);
            const token = await authorize(type, path, requestConfiguration);

            // The backend may not reach its own PUBLIC_URL, so it reads the
            // keys of its servers from the key chains.
            const ownJwks = nock(process.env.PUBLIC_URL!, {
                allowUnmocked: true,
            })
                .get(/jwks\.json/)
                .reply(500);
            const issued = await requestCredential(token.access_token);
            expect(issued.body).toMatchObject({
                credentials: [{ credential: expect.any(String) }],
            });
            expect(ownJwks.isDone()).toBe(false);
            nock.removeInterceptor(ownJwks.interceptors[0]);
            const sessionId = issuanceSessionOf(token.access_token);
            const session = await app
                .get(SessionStore)
                .getForTenant(tenantId, sessionId);
            expect(session.credentialPayload).toMatchObject({
                flow: "authorization_code",
                credentialConfigurationIds: [CONFIG_ID],
            });
            // What the claim sources read: the presented claims, or the
            // upstream user the access token names.
            if (type === "oid4vp")
                expect(JSON.stringify(session.credentials)).toContain("ERIKA");
            else
                expect(decodeJwt(token.access_token)).toMatchObject({
                    upstream_iss: UPSTREAM,
                    upstream_sub: "user-1",
                });

            // Redeemed, so it can no longer be cancelled.
            await cancel(sessionId).expect(409);

            const refresh = (refresh_token: string) =>
                post(`${path}/token`, {
                    grant_type: "refresh_token",
                    refresh_token,
                });
            const renewed = await refresh(token.refresh_token!).expect(200);
            expect(issuanceSessionOf(renewed.body.access_token)).toBe(
                sessionId,
            );
            const again = await requestCredential(renewed.body.access_token);
            expect(again.body.credentials).toHaveLength(1);

            // Like an offer's: no refresh once retention took the claims.
            await app
                .get<SessionRepository>(SESSION_REPOSITORY)
                .removeClaimsOfSessionsCreatedBefore(
                    tenantId,
                    new Date(Date.now() + 1000),
                );
            const refused = await refresh(renewed.body.refresh_token).expect(
                400,
            );
            expect(refused.body).toMatchObject({
                error: "invalid_grant",
                error_description: expect.stringContaining(
                    "claims of its issuance session were removed",
                ),
            });
        });

        test("limits a request by scope to the matching configuration, also after a refresh", async () => {
            await configure(true);
            const token = await authorize(type, path, {
                scope: `openid ${OTHER_ID}`,
            });
            expect(token).toMatchObject({ scope: OTHER_ID });
            expect(token).not.toHaveProperty("authorization_details");
            const renewed = await post(`${path}/token`, {
                grant_type: "refresh_token",
                refresh_token: token.refresh_token,
            }).expect(200);

            for (const { access_token } of [token, renewed.body]) {
                const refused = await requestCredential(access_token);
                expect(refused.status).toBe(400);
                expect(refused.body.error_description).toContain(
                    `not authorized for credential_configuration_id '${CONFIG_ID}'`,
                );
                const issued = await requestCredential(access_token, OTHER_ID);
                expect(issued.body.credentials).toHaveLength(1);
            }
        });

        test("lists the session by the requested configuration and expires an abandoned one", async () => {
            await configure(true);
            const listed = async () => {
                const response = await get("/session")
                    .query({
                        credentialConfigurationId: CONFIG_ID,
                        type: "issuance",
                        pageSize: 100,
                        sortBy: "createdAt",
                    })
                    .set("Authorization", `Bearer ${authToken}`)
                    .expect(200);
                return response.body.items as { id: string; status: string }[];
            };
            const before = new Set((await listed()).map(({ id }) => id));
            const { access_token } = await authorize(
                type,
                path,
                requestConfiguration,
            );
            await par(path, requestConfiguration).expect(201);

            const redeemedId = issuanceSessionOf(access_token);
            const created = (await listed()).filter(
                ({ id }) => !before.has(id),
            );
            expect(created).toHaveLength(2);
            const abandonedId = created.find(({ id }) => id !== redeemedId)!.id;

            const stored = await app
                .get(SessionStore)
                .getForTenant(tenantId, abandonedId);
            const lifetime =
                stored.expiresAt!.getTime() - stored.createdAt.getTime();
            expect(lifetime).toBeGreaterThan(895_000);
            expect(lifetime).toBeLessThan(905_000);

            // The flow's lifetime is over: only the abandoned one expires.
            await app
                .get(DataSource)
                .getRepository(Session)
                .update([redeemedId, abandonedId], {
                    expiresAt: new Date(Date.now() - 1000),
                });
            await app.get(CleanupSessions).execute();
            const status = async (id: string) =>
                (await listed()).find((session) => session.id === id)?.status;
            expect(await status(abandonedId)).toBe("expired");
            expect(await status(redeemedId)).toBe("active");
            const issued = await requestCredential(access_token);
            expect(issued.body.credentials).toHaveLength(1);
        });

        const expireSessions = (since: Date) =>
            app
                .get(DataSource)
                .getRepository(Session)
                .createQueryBuilder()
                .update()
                .set({ expiresAt: new Date(Date.now() - 1000) })
                .where("tenantId = :tenantId AND expiresAt > :since", {
                    tenantId,
                    since,
                })
                .execute();

        test("redeems the code of a user who took longer than the session's lifetime", async () => {
            await configure(true);
            const code = await authorizationCode(
                type,
                path,
                requestConfiguration,
                async () => {
                    await expireSessions(new Date());
                },
            );
            const { body } = await redeem(path, code).expect(200);
            const issued = await requestCredential(body.access_token);
            expect(issued.body.credentials).toHaveLength(1);
        });

        test("refuses the code of an expired session", async () => {
            await configure(true);
            const code = await authorizationCode(
                type,
                path,
                requestConfiguration,
            );
            await expireSessions(new Date());
            const refused = await redeem(path, code).expect(400);
            expect(refused.body).toMatchObject({
                error: "invalid_grant",
                error_description: expect.stringContaining("expired"),
            });
        });

        test("refuses a request without an offer that names no configuration", async () => {
            await configure(true);
            const before = await sessionCount();
            for (const scope of [undefined, "openid"]) {
                const refused = await par(path, { scope }).expect(400);
                expect(refused.body.error).toBe("invalid_scope");
            }
            expect(await sessionCount()).toBe(before);
        });

        test("limits a request that redeems an offer to its scope and to the offer", async () => {
            await configure(false);
            const offer = async () => {
                const walletNonce = randomUUID();
                await app.get(CreateSession).execute({
                    id: randomUUID(),
                    walletNonce,
                    tenantId,
                    status: SessionStatus.Active,
                    credentialConfigurationIds: [CONFIG_ID, "citizen"],
                });
                return walletNonce;
            };
            const granted = async (scope?: string) => {
                const { access_token } = await authorize(type, path, {
                    issuer_state: await offer(),
                    scope,
                });
                return (
                    decodeJwt(access_token).authorization_details as {
                        credential_configuration_id: string;
                    }[]
                ).map((detail) => detail.credential_configuration_id);
            };
            // Other configurations share the scope "pid" but are not offered.
            expect(await granted("pid")).toEqual([CONFIG_ID]);
            expect(await granted("openid")).toEqual([CONFIG_ID, "citizen"]);
            expect(await granted()).toEqual([CONFIG_ID, "citizen"]);

            const refused = await par(path, {
                issuer_state: await offer(),
                scope: OTHER_ID,
            }).expect(400);
            expect(refused.body.error).toBe("invalid_scope");
        });

        test("seals the claims of the requested configurations", async () => {
            await configure(true, "token");

            const named = await authorize(type, path, requestConfiguration);
            expect(named.refresh_token?.split(".")).toHaveLength(5);
            const refresh = (refresh_token: string) =>
                post(`${path}/token`, {
                    grant_type: "refresh_token",
                    refresh_token,
                });
            const renewed = await refresh(named.refresh_token!).expect(200);
            const issued = await requestCredential(renewed.body.access_token);
            expect(issued.body.credentials).toHaveLength(1);

            // A disabled configuration is not renewed.
            const setDisabled = (disabled: boolean) =>
                request(app.getHttpServer())
                    .patch(`/issuer/credentials/${CONFIG_ID}`)
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .send({ disabled })
                    .expect(200);
            await setDisabled(true);
            try {
                const refused = await refresh(
                    renewed.body.refresh_token,
                ).expect(400);
                expect(refused.body).toMatchObject({
                    error: "invalid_grant",
                    error_description: expect.stringContaining(
                        `'${CONFIG_ID}' is disabled`,
                    ),
                });
            } finally {
                await setDisabled(false);
            }

            const byScope = await authorize(type, path, { scope: OTHER_ID });
            expect(byScope.refresh_token?.split(".")).toHaveLength(5);
            const again = await refresh(byScope.refresh_token!).expect(200);
            expect(
                (await requestCredential(again.body.access_token, OTHER_ID))
                    .body.credentials,
            ).toHaveLength(1);
            expect(
                (await requestCredential(again.body.access_token)).status,
            ).toBe(400);
        });

        test("refuses requests without an offer by default, but redeems offers", async () => {
            await configure(false);
            const before = await sessionCount();

            const refused = await par(path, requestConfiguration).expect(400);
            expect(refused.body).toMatchObject({
                error: "invalid_request",
                error_description: expect.stringContaining(
                    "issuer_state is required",
                ),
            });
            expect(await sessionCount()).toBe(before);

            const walletNonce = randomUUID();
            await app.get(CreateSession).execute({
                id: randomUUID(),
                walletNonce,
                tenantId,
                status: SessionStatus.Active,
                credentialConfigurationIds: [CONFIG_ID],
            });
            await par(path, {
                issuer_state: walletNonce,
                scope: undefined,
            }).expect(201);
        });

        test("sends the code only to a listed redirect_uri", async () => {
            await configure(true);
            const before = await sessionCount();

            for (const redirect_uri of [
                "https://attacker.example/cb",
                `${REDIRECT_URI}/`,
            ]) {
                const refused = await par(path, { redirect_uri }).expect(400);
                expect(refused.body).toMatchObject({
                    error: "invalid_request",
                    error_description:
                        "redirect_uri is not allowed for requests without a credential offer",
                });
            }
            expect(await sessionCount()).toBe(before);
        });

        test("continues only at the server that accepted the request", async () => {
            await configure(true);
            const other = servers.find((server) => server.type !== type)!;

            const pushed = await par(path).expect(201);
            const elsewhere = await get(`${other.path}/authorize`).query({
                client_id: "test-wallet",
                request_uri: pushed.body.request_uri,
            });
            expect(elsewhere.status).toBe(400);

            const code = await authorizationCode(type, path, {});
            const refused = await redeem(other.path, code).expect(400);
            expect(refused.body.error).toBe("invalid_grant");
            const token = await redeem(path, code).expect(200);

            const refresh = (server: string) =>
                post(`${server}/token`, {
                    grant_type: "refresh_token",
                    refresh_token: token.body.refresh_token,
                });
            expect((await refresh(other.path).expect(400)).body.error).toBe(
                "invalid_grant",
            );
            await refresh(path).expect(200);
        });

        test("issues no token once the session was cancelled", async () => {
            await configure(true);
            const code = await authorizationCode(type, path, {});
            const { issuerState } = await app
                .get(DataSource)
                .getRepository(ChainedAsSessionEntity)
                .findOneByOrFail({
                    authorizationCode: hashAuthorizationCode(code),
                });
            await cancel(issuerState).expect((response) => {
                expect([200, 201, 204]).toContain(response.status);
            });

            const refused = await redeem(path, code).expect(400);
            expect(refused.body).toMatchObject({
                error: "invalid_grant",
                error_description:
                    "The authorization request is no longer valid",
            });
        });

        test("creates no session for a request refused for its DPoP proof", async () => {
            await configure(true, "session", true);
            const before = await sessionCount();

            const refused = await par(path).expect(400);

            expect(refused.body.error).toBe("invalid_dpop_proof");
            expect(await sessionCount()).toBe(before);
        });
    });
});
