import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { decodeJwt, exportJWK, generateKeyPair, SignJWT } from "jose";
import nock from "nock";
import request from "supertest";
import { App } from "supertest/types";
import { DataSource } from "typeorm";
import {
    afterAll,
    afterEach,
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
import { UpstreamOidcProvider } from "./upstream-oidc-provider.js";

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
    let upstream: UpstreamOidcProvider;
    let authToken: string;
    let tenantId: string;

    beforeAll(async () => {
        const ctx = await setupIssuanceTestApp({ exceptionFilter: true });
        app = ctx.app;
        upstream = await UpstreamOidcProvider.create(UPSTREAM, "eudiplo");
        upstream.watch(app.getHttpServer());
        authToken = ctx.authToken;
        tenantId = "root";
        await createScopedConfiguration(app, authToken, OTHER_ID);
    });

    beforeEach(() => {
        nock.cleanAll();
        upstream.mockMetadata();
        upstream.mockTokens({ sub: "user-1" });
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

    describe("credential configurations bound to authorization servers", () => {
        const chained = servers[0];
        const vp = servers[1];
        const NOT_AUTHORIZED = `This authorization server does not authorize: ${CONFIG_ID}`;

        const bind = (authorizationServers: string[] | null) =>
            request(app.getHttpServer())
                .patch(`/issuer/credentials/${CONFIG_ID}`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({ authorizationServers });

        const offer = (body: object) =>
            post("/issuer/offer", {
                response_type: "uri",
                credentialConfigurationIds: [CONFIG_ID],
                flow: "authorization_code",
                ...body,
            }).set("Authorization", `Bearer ${authToken}`);

        afterEach(async () => {
            await bind(null).expect(200);
        });

        test("issues the credential only through a server the configuration names", async () => {
            await configure(true);
            await bind(["chained-auth"]).expect(200);
            const before = await sessionCount();

            // The wallet chooses the server: another one refuses the request.
            const refused = await par(vp.path, requestConfiguration).expect(
                400,
            );
            expect(refused.body).toMatchObject({
                error: "invalid_authorization_details",
                error_description: NOT_AUTHORIZED,
            });
            expect(await sessionCount()).toBe(before);

            const token = await authorize(
                chained.type,
                chained.path,
                requestConfiguration,
            );
            const issued = await requestCredential(token.access_token);
            expect(issued.body.credentials).toHaveLength(1);
        });

        test("refuses a token another server issued before the configuration was bound", async () => {
            await configure(true);
            const token = await authorize(
                vp.type,
                vp.path,
                requestConfiguration,
            );
            await bind(["chained-auth"]).expect(200);

            const refused = await requestCredential(token.access_token);
            expect(refused.status).toBe(400);
            expect(refused.body).toMatchObject({
                error: "credential_request_denied",
                error_description: NOT_AUTHORIZED,
            });
        });

        test("offers the credential through an allowed server only", async () => {
            await configure(false);
            await bind(["vp-as"]).expect(200);

            // Not the first server of the list, which is the chained one.
            const created = await offer({}).expect(201);
            const session = await app
                .get(SessionStore)
                .getForTenant(tenantId, created.body.session);
            expect(session.authorizationServerId).toBe("vp-as");

            const named = await offer({
                authorization_server: "chained-auth",
            }).expect(400);
            expect(named.body.message).toBe(
                `Authorization server 'chained-auth' is not allowed by the credential configuration '${CONFIG_ID}' (authorizationServers)`,
            );
        });

        test("keeps the credential from the built-in server, which asks for no login", async () => {
            const builtIn = "/issuers/root/authorize";
            await post("/issuer/config", {
                walletAttestationRequired: false,
                dPopRequired: false,
                authorizationServers: [
                    { id: "built-in-as", type: "built-in" },
                    {
                        id: "chained-auth",
                        type: "chained",
                        upstream: {
                            issuer: UPSTREAM,
                            clientId: "eudiplo",
                            clientSecret: "secret",
                            scopes: ["openid"],
                        },
                    },
                ],
            })
                .set("Authorization", `Bearer ${authToken}`)
                .expect(201);

            // Unbound, any wallet gets a request_uri there without an offer.
            await par(builtIn, requestConfiguration).expect(201);

            await bind(["chained-auth"]).expect(200);
            const before = await sessionCount();
            const refused = await par(builtIn, requestConfiguration).expect(
                400,
            );
            expect(refused.body).toMatchObject({
                error: "invalid_authorization_details",
                error_description: NOT_AUTHORIZED,
            });
            expect(await sessionCount()).toBe(before);

            // Only the built-in server redeems pre-authorized codes.
            const preAuthorized = await offer({
                flow: "pre_authorized_code",
            }).expect(400);
            expect(preAuthorized.body.message).toBe(
                `No enabled authorization server that this offer can use is allowed by the credential configuration '${CONFIG_ID}' (authorizationServers)`,
            );
            // An authorization code offer uses the chained server instead.
            const created = await offer({}).expect(201);
            const session = await app
                .get(SessionStore)
                .getForTenant(tenantId, created.body.session);
            expect(session.authorizationServerId).toBe("chained-auth");

            await bind(["built-in-as"]).expect(200);
            await par(builtIn, requestConfiguration).expect(201);
            await offer({ flow: "pre_authorized_code" }).expect(201);
        });

        test("refuses an authorization server the issuance configuration does not have", async () => {
            await configure(false);
            const refused = await bind(["keycloak"]).expect(400);
            expect(refused.body.message).toBe(
                "authorizationServers names 'keycloak', which the issuance configuration does not have as an authorization server",
            );
            await bind([]).expect(400);
        });

        test("credits a chained token to the entry of its login, not to the first one now", async () => {
            const entry = (id: string) => ({
                id,
                type: "chained",
                upstream: {
                    issuer: UPSTREAM,
                    clientId: "eudiplo",
                    clientSecret: "secret",
                    scopes: ["openid"],
                },
                walletAttestationRequired: false,
                token: { refreshTokenEnabled: true },
                walletInitiatedRedirectUris: [REDIRECT_URI],
            });
            const save = (authorizationServers: object[]) =>
                post("/issuer/config", { authorizationServers })
                    .set("Authorization", `Bearer ${authToken}`)
                    .expect(201);
            const refresh = async (refreshToken: string | undefined) =>
                (
                    await post(`${chained.path}/token`, {
                        grant_type: "refresh_token",
                        refresh_token: refreshToken,
                    }).expect(200)
                ).body as { access_token: string; refresh_token: string };
            const DENIED = {
                error: "credential_request_denied",
                error_description: NOT_AUTHORIZED,
            };

            // All chained entries share one issuer and one set of endpoints.
            await save([entry("first-login"), entry("second-login")]);
            const token = await authorize(
                chained.type,
                chained.path,
                requestConfiguration,
            );

            // Another login becomes the tenant's chained server, and the
            // credential is bound to it.
            await save([entry("second-login"), entry("first-login")]);
            await bind(["second-login"]).expect(200);
            const stale = await requestCredential(token.access_token);
            expect(stale.status).toBe(400);
            expect(stale.body).toMatchObject(DENIED);
            // A refresh keeps the entry of the login.
            const refreshed = await refresh(token.refresh_token);
            const renewed = await requestCredential(refreshed.access_token);
            expect(renewed.status).toBe(400);
            expect(renewed.body).toMatchObject(DENIED);

            // The entry of the login is disabled: it authorizes nothing.
            await bind(["first-login"]).expect(200);
            await save([
                entry("second-login"),
                { ...entry("first-login"), enabled: false },
            ]);
            const disabled = await requestCredential(refreshed.access_token);
            expect(disabled.status).toBe(400);
            expect(disabled.body).toMatchObject(DENIED);

            await save([entry("second-login"), entry("first-login")]);
            const issued = await requestCredential(refreshed.access_token);
            expect(issued.body.credentials).toHaveLength(1);

            // The entry gets another identity provider under the same ID.
            const other = entry("first-login");
            await save([
                entry("second-login"),
                {
                    ...other,
                    upstream: {
                        ...other.upstream,
                        issuer: "http://other-keycloak:8080/realms/test",
                    },
                },
            ]);
            const replaced = await requestCredential(refreshed.access_token);
            expect(replaced.status).toBe(400);
            expect(replaced.body).toMatchObject(DENIED);
            // Or another client of the same identity provider.
            await save([
                entry("second-login"),
                {
                    ...other,
                    upstream: { ...other.upstream, clientId: "staff-only" },
                },
            ]);
            const otherClient = await requestCredential(refreshed.access_token);
            expect(otherClient.status).toBe(400);
            expect(otherClient.body).toMatchObject(DENIED);

            // A login counts for the entry whose upstream verified it, also
            // when the entries change while the user is at the login.
            await save([entry("first-login"), entry("second-login")]);
            await bind(null).expect(200);
            const code = await authorizationCode(
                chained.type,
                chained.path,
                requestConfiguration,
                () => save([entry("second-login"), entry("first-login")]),
            );
            const during = (await redeem(chained.path, code).expect(200))
                .body as { access_token: string };
            await bind(["first-login"]).expect(200);
            const pushedAt = await requestCredential(during.access_token);
            expect(pushedAt.status).toBe(400);
            expect(pushedAt.body).toMatchObject(DENIED);
            await bind(["second-login"]).expect(200);
            const loggedInAt = await requestCredential(during.access_token);
            expect(loggedInAt.body.credentials).toHaveLength(1);
        });

        test("keeps an authorization server that a credential configuration names", async () => {
            await configure(false);
            await bind(["vp-as"]).expect(200);
            const chainedEntry = {
                id: "chained-auth",
                type: "chained",
                upstream: {
                    issuer: UPSTREAM,
                    clientId: "eudiplo",
                    clientSecret: "secret",
                    scopes: ["openid"],
                },
            };
            const save = (authorizationServers: object[]) =>
                post("/issuer/config", { authorizationServers }).set(
                    "Authorization",
                    `Bearer ${authToken}`,
                );

            const removed = await save([chainedEntry]).expect(400);
            expect(removed.body.message).toBe(
                `Authorization servers that credential configurations name in authorizationServers cannot be removed or renamed: 'vp-as' (named by '${CONFIG_ID}'). Change authorizationServers of these credential configurations first, or disable the authorization server instead.`,
            );
            // A rename takes the ID away as well.
            const renamed = await save([
                chainedEntry,
                {
                    id: "vp-renamed",
                    type: "oid4vp",
                    presentationConfigId: "pid",
                },
            ]).expect(400);
            expect(renamed.body.message).toContain(
                `'vp-as' (named by '${CONFIG_ID}')`,
            );
            // Disabling keeps the ID.
            await save([
                chainedEntry,
                {
                    id: "vp-as",
                    type: "oid4vp",
                    presentationConfigId: "pid",
                    enabled: false,
                },
            ]).expect(201);

            await bind(null).expect(200);
            await save([chainedEntry]).expect(201);
        });
    });
});
