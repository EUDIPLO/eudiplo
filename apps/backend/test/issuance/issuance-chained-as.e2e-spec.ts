import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test, TestingModule } from "@nestjs/testing";
import { createDpopHeadersForRequest } from "@openid4vc/oauth2";
import { type Jwk } from "@owf/jose";
import {
    calculateJwkThumbprint,
    decodeJwt,
    decodeProtectedHeader,
    exportJWK,
    generateKeyPair,
    importJWK,
    jwtVerify,
    SignJWT,
} from "jose";
import nock from "nock";
import request from "supertest";
import { App } from "supertest/types";
import { DataSource } from "typeorm";
import { Agent, setGlobalDispatcher } from "undici";
import {
    afterAll,
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    test,
} from "vitest";
import { AppModule } from "../../src/app.module.js";
import { Role } from "../../src/auth/roles/role.enum.js";
import { KeyChainImportDto } from "../../src/crypto/key/dto/key-chain-import.dto.js";
import { CredentialConfigCreate } from "../../src/issuer/configuration/credentials/dto/credential-config-create.dto.js";
import { IssuanceDto } from "../../src/issuer/configuration/issuance/dto/issuance.dto.js";
import { WebhookEndpointEntity } from "../../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js";
import { ChainedAsService } from "../../src/issuer/issuance/oid4vci/authorization/chained-as/chained-as.service.js";
import { ChainedAsSessionStatus } from "../../src/issuer/issuance/oid4vci/authorization/domain/chained-as-session.js";
import {
    CHAINED_AS_SESSION_REPOSITORY,
    type ChainedAsSessionRepository,
} from "../../src/issuer/issuance/oid4vci/authorization/ports/chained-as-session.repository.js";
import { StatusListService } from "../../src/issuer/status-list/status-list.service.js";
import { CleanupSessions } from "../../src/session/application/cleanup-sessions.js";
import { CreateSession } from "../../src/session/application/create-session.js";
import { LegalHolds } from "../../src/session/application/legal-holds.js";
import { SessionStore } from "../../src/session/application/session-store.js";
import { SessionStatus } from "../../src/session/domain/session-state.js";
import { Session } from "../../src/session/entities/session.entity.js";
import {
    SESSION_REPOSITORY,
    type SessionRepository,
} from "../../src/session/ports/session.repository.js";
import { createAppValidationPipe } from "../../src/shared/common/zod/zod-schema.util.js";
import { PresentationConfigCreateDto } from "../../src/verifier/presentations/dto/presentation-config-create.dto.js";
import {
    callbacks,
    getSignJwsCallback,
    getToken,
    readConfig,
} from "../utils.js";

setGlobalDispatcher(
    new Agent({
        connect: {
            rejectUnauthorized: false,
        },
    }),
);

/**
 * Mock upstream OIDC provider configuration
 */
const UPSTREAM_ISSUER = "http://mock-keycloak:8080/realms/test";
const UPSTREAM_CLIENT_ID = "eudiplo-chained";
const UPSTREAM_CLIENT_SECRET = "test-secret";

/**
 * Tenant `haip` names the environment variables starting with
 * `EUDIPLO_HAIP__` without any grant. The upstream client secret sends its
 * value out, so it names them only through a secret of the tenant.
 */
const SECRET_ENV = "EUDIPLO_HAIP__UPSTREAM_SECRET";
const SECRET_VALUE = "upstream-secret-from-env";
const MISSING_ENV = "EUDIPLO_HAIP__NOT_SET";

/**
 * Sets up nock mocks for the upstream OIDC provider
 */
function setupUpstreamOidcMocks() {
    // Mock OIDC discovery endpoint
    nock(UPSTREAM_ISSUER)
        .get("/.well-known/openid-configuration")
        .reply(200, {
            issuer: UPSTREAM_ISSUER,
            authorization_endpoint: `${UPSTREAM_ISSUER}/protocol/openid-connect/auth`,
            token_endpoint: `${UPSTREAM_ISSUER}/protocol/openid-connect/token`,
            userinfo_endpoint: `${UPSTREAM_ISSUER}/protocol/openid-connect/userinfo`,
            jwks_uri: `${UPSTREAM_ISSUER}/protocol/openid-connect/certs`,
            scopes_supported: ["openid", "profile", "email"],
            response_types_supported: ["code"],
            token_endpoint_auth_methods_supported: [
                "client_secret_post",
                "client_secret_basic",
            ],
        })
        .persist();
}

/**
 * Mock token response from upstream OIDC provider
 */
function mockUpstreamTokenResponse(idTokenClaims: Record<string, unknown>) {
    nock(UPSTREAM_ISSUER)
        .post("/protocol/openid-connect/token")
        .reply(200, {
            access_token: "mock-upstream-access-token",
            token_type: "Bearer",
            expires_in: 3600,
            // For simplicity, use a base64-encoded fake ID token
            // In real scenario, this would be a proper JWT signed by the upstream OIDC
            id_token: createFakeIdToken(idTokenClaims),
        })
        .persist();
}

/**
 * Creates a fake ID token for testing (not cryptographically valid, but parseable)
 */
function createFakeIdToken(claims: Record<string, unknown>): string {
    const header = Buffer.from(
        JSON.stringify({ alg: "none", typ: "JWT" }),
    ).toString("base64url");
    const payload = Buffer.from(
        JSON.stringify({
            iss: UPSTREAM_ISSUER,
            aud: UPSTREAM_CLIENT_ID,
            sub: claims.sub || "test-user",
            iat: Math.floor(Date.now() / 1000),
            exp: Math.floor(Date.now() / 1000) + 3600,
            ...claims,
        }),
    ).toString("base64url");
    return `${header}.${payload}.`;
}

async function holderKey() {
    const { privateKey, publicKey } = await generateKeyPair("ES256", {
        extractable: true,
    });
    return {
        privateKey,
        privateJwk: (await exportJWK(privateKey)) as Jwk,
        publicJwk: (await exportJWK(publicKey)) as Jwk,
    };
}

type HolderKey = Awaited<ReturnType<typeof holderKey>>;

/** A DPoP proof for a POST to `url`, created like a wallet does with the OAuth library. */
async function dpopProof(key: HolderKey, url: string): Promise<string> {
    const { DPoP } = await createDpopHeadersForRequest({
        request: { method: "POST", url },
        signer: { method: "jwk", alg: "ES256", publicJwk: key.publicJwk },
        callbacks: {
            ...callbacks,
            signJws: getSignJwsCallback([key.privateJwk]),
        },
    });
    return DPoP;
}

/** A hand-made DPoP proof for a POST to `url`, to break single checks. */
function craftedDpopProof(
    key: HolderKey,
    url: string,
    {
        payload = {},
        signingKey = key.privateKey,
    }: {
        payload?: Record<string, unknown>;
        signingKey?: HolderKey["privateKey"];
    } = {},
): Promise<string> {
    return new SignJWT({
        htm: "POST",
        htu: url,
        iat: Math.floor(Date.now() / 1000),
        jti: randomUUID(),
        ...payload,
    })
        .setProtectedHeader({
            alg: "ES256",
            typ: "dpop+jwt",
            jwk: key.publicJwk,
        })
        .sign(signingKey);
}

describe("Issuance - Chained AS Flow", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let clientId: string;
    let clientSecret: string;
    let publicUrl: string;
    let sessionStore: SessionStore;

    beforeAll(async () => {
        // Delete the database
        rmSync("../../tmp/service.db", { force: true });

        // Read when the reference is used. A literal client secret stays a
        // literal.
        process.env[SECRET_ENV] = SECRET_VALUE;
        delete process.env[MISSING_ENV];

        const moduleFixture: TestingModule = await Test.createTestingModule({
            imports: [AppModule],
        }).compile();

        app = moduleFixture.createNestApplication();
        // The validation pipe bootstrap.ts installs, so DTOs are checked.
        app.useGlobalPipes(createAppValidationPipe());

        const configService = app.get(ConfigService);
        configService.set("CONFIG_IMPORT_MODE", "disabled");
        configService.set("LOG_LEVEL", "debug");

        clientId = configService.getOrThrow<string>("AUTH_CLIENT_ID");
        clientSecret = configService.getOrThrow<string>("AUTH_CLIENT_SECRET");
        publicUrl = configService.getOrThrow<string>("PUBLIC_URL");

        await app.init();

        sessionStore = app.get(SessionStore);

        authToken = await getToken(app, clientId, clientSecret, "haip", [
            Role.Secrets,
        ]);

        const configFolder = resolve(__dirname + "/../fixtures");

        await request(app.getHttpServer())
            .post("/key-chain/import")
            .set("Authorization", `Bearer ${authToken}`)
            .send(
                readConfig<KeyChainImportDto>(
                    join(configFolder, "haip/key-chains/access.json"),
                ),
            )
            .expect(201);

        await request(app.getHttpServer())
            .post("/key-chain/import")
            .set("Authorization", `Bearer ${authToken}`)
            .send(
                readConfig<KeyChainImportDto>(
                    join(configFolder, "haip/key-chains/attestation.json"),
                ),
            )
            .expect(201);

        await request(app.getHttpServer())
            .post("/key-chain/import")
            .set("Authorization", `Bearer ${authToken}`)
            .send(
                readConfig<KeyChainImportDto>(
                    join(configFolder, "haip/key-chains/status-list.json"),
                ),
            )
            .expect(201);

        await request(app.getHttpServer())
            .post("/key-chain/import")
            .set("Authorization", `Bearer ${authToken}`)
            .send(
                readConfig<KeyChainImportDto>(
                    join(configFolder, "haip/key-chains/trust-list.json"),
                ),
            )
            .expect(201);

        // Import image
        await request(app.getHttpServer())
            .post("/storage")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .attach("file", join(configFolder, "haip/images/company.png"))
            .expect(201);

        // Import issuance config (disable wallet attestation for non-OIDF tests)
        await request(app.getHttpServer())
            .post("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                ...readConfig<IssuanceDto>(
                    join(configFolder, "haip/issuance/issuance.json"),
                ),
                walletAttestationRequired: false,
                dPopRequired: false,
            })
            .expect(201);

        // Import the pid credential configuration
        await request(app.getHttpServer())
            .post("/issuer/credentials")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send(
                readConfig<CredentialConfigCreate>(
                    join(
                        configFolder,
                        "haip/issuance/credentials/pid-no-key.json",
                    ),
                ),
            )
            .expect(201);
    });

    beforeEach(() => {
        // Enable nock to intercept HTTP requests
        nock.disableNetConnect();
        // Allow local connections for the test app
        nock.enableNetConnect(/127\.0\.0\.1|localhost/);
    });

    afterEach(() => {
        nock.cleanAll();
        nock.enableNetConnect();
    });

    afterAll(async () => {
        await app?.close();
        delete process.env[SECRET_ENV];
    });

    async function configureChainedAs(
        refreshTokenEnabled = false,
        upstreamClientSecret:
            | string
            | { secretRef: string } = UPSTREAM_CLIENT_SECRET,
        refreshTokenClaims?: "session" | "token",
    ): Promise<void> {
        // First get the current issuance config
        const currentConfigResponse = await request(app.getHttpServer())
            .get("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);

        const currentConfig = currentConfigResponse.body;

        // Update issuance config with Chained AS settings (POST replaces the config)
        await request(app.getHttpServer())
            .post("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                ...currentConfig,
                authorizationServers: [
                    {
                        id: "chained-auth",
                        type: "chained",
                        enabled: true,
                        upstream: {
                            issuer: UPSTREAM_ISSUER,
                            clientId: UPSTREAM_CLIENT_ID,
                            clientSecret: upstreamClientSecret,
                            scopes: ["openid", "profile", "email"],
                        },
                        token: {
                            lifetimeSeconds: 3600,
                            refreshTokenEnabled,
                            ...(refreshTokenClaims
                                ? { refreshTokenClaims }
                                : {}),
                        },
                        requireDPoP: false,
                        walletInitiatedRedirectUris: [
                            "http://wallet.example.com/callback",
                        ],
                    },
                ],
            })
            .expect(201);
    }

    test("rejects the removed OID4VP-backed chained authorization server", async () => {
        const response = await request(app.getHttpServer())
            .post("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                authorizationServers: [
                    {
                        id: "chained-auth",
                        type: "chained",
                        vp: {
                            enabled: true,
                            presentationConfigId: "pid-no-hook",
                        },
                    },
                ],
            })
            .expect(400);

        expect(JSON.stringify(response.body.errors)).toContain("'oid4vp'");
    });

    test("OID4VP authorization server binds the token to the PAR DPoP key", async () => {
        await request(app.getHttpServer())
            .post("/verifier/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send(
                readConfig<PresentationConfigCreateDto>(
                    join(
                        resolve(__dirname + "/../fixtures"),
                        "haip/presentation/pid-no-hook.json",
                    ),
                ),
            )
            .expect(201);
        const currentConfigResponse = await request(app.getHttpServer())
            .get("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        await request(app.getHttpServer())
            .post("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                ...currentConfigResponse.body,
                authorizationServers: [
                    {
                        id: "vp-as",
                        type: "oid4vp",
                        presentationConfigId: "pid-no-hook",
                        token: { lifetimeSeconds: 3600 },
                        requireDPoP: false,
                        walletInitiatedRedirectUris: [
                            "http://wallet.example.com/callback",
                        ],
                    },
                ],
            })
            .expect(201);

        const path = "/issuers/haip/authorization-servers/vp-as";
        const key = await holderKey();
        const parResponse = await request(app.getHttpServer())
            .post(`${path}/par`)
            .trustLocalhost()
            .set("DPoP", await dpopProof(key, `${publicUrl}${path}/par`))
            .send({
                response_type: "code",
                client_id: "test-wallet",
                redirect_uri: "http://wallet.example.com/callback",
                code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                code_challenge_method: "S256",
                scope: "pid",
            })
            .expect(201);
        await request(app.getHttpServer())
            .get(`${path}/authorize`)
            .query({
                client_id: "test-wallet",
                request_uri: parResponse.body.request_uri,
            })
            .trustLocalhost()
            .expect(200);
        const sessionId = parResponse.body.request_uri.replace(
            "urn:ietf:params:oauth:request_uri:",
            "",
        );
        // `cas` is the verifier session ID, which the management API lists:
        // calls without the response_code leave the authorization pending.
        for (const query of [
            { cas: sessionId, error: "access_denied" },
            { cas: sessionId },
        ]) {
            await request(app.getHttpServer())
                .get(`${path}/vp-callback`)
                .query(query)
                .trustLocalhost()
                .redirects(0)
                .expect(400);
        }
        await sessionStore.updateForTenant("haip", sessionId, {
            status: SessionStatus.Completed,
            responseCode: "vp-response-code",
        });
        await request(app.getHttpServer())
            .get(`${path}/vp-callback`)
            .query({ cas: sessionId, response_code: "guessed" })
            .trustLocalhost()
            .redirects(0)
            .expect(400);
        const callbackResponse = await request(app.getHttpServer())
            .get(`${path}/vp-callback`)
            .query({ cas: sessionId, response_code: "vp-response-code" })
            .trustLocalhost()
            .redirects(0)
            .expect(302);
        const tokenRequest = {
            grant_type: "authorization_code",
            code: new URL(callbackResponse.headers.location).searchParams.get(
                "code",
            ),
            redirect_uri: "http://wallet.example.com/callback",
            code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
        };

        const otherKey = await request(app.getHttpServer())
            .post(`${path}/token`)
            .trustLocalhost()
            .set(
                "DPoP",
                await dpopProof(await holderKey(), `${publicUrl}${path}/token`),
            )
            .send(tokenRequest)
            .expect(400);
        expect(otherKey.body.error).toBe("invalid_dpop_proof");

        const tokenResponse = await request(app.getHttpServer())
            .post(`${path}/token`)
            .trustLocalhost()
            .set("DPoP", await dpopProof(key, `${publicUrl}${path}/token`))
            .send(tokenRequest)
            .expect(200);
        expect(tokenResponse.body.token_type).toBe("DPoP");
        // RFC 6749 Section 5.1
        expect(tokenResponse.headers["cache-control"]).toBe("no-store");
        expect(tokenResponse.headers.pragma).toBe("no-cache");
        expect(decodeJwt(tokenResponse.body.access_token).cnf).toEqual({
            jkt: await calculateJwkThumbprint(key.publicJwk, "sha256"),
        });
    });

    test("the chained and OID4VP authorization servers refuse authorization_details naming a configuration the wallet may not get", async () => {
        // The presentation configuration of the OID4VP server is imported by
        // the test before; import it only when this test runs alone.
        const presentation = await request(app.getHttpServer())
            .get("/verifier/config/pid-no-hook")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`);
        if (presentation.status === 404) {
            await request(app.getHttpServer())
                .post("/verifier/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send(
                    readConfig<PresentationConfigCreateDto>(
                        join(
                            resolve(__dirname + "/../fixtures"),
                            "haip/presentation/pid-no-hook.json",
                        ),
                    ),
                )
                .expect(201);
        }
        const currentConfig = await request(app.getHttpServer())
            .get("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        const saveServers = (requireDPoP: boolean) =>
            request(app.getHttpServer())
                .post("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    ...currentConfig.body,
                    authorizationServers: [
                        {
                            id: "chained-auth",
                            type: "chained",
                            upstream: {
                                issuer: UPSTREAM_ISSUER,
                                clientId: UPSTREAM_CLIENT_ID,
                                clientSecret: UPSTREAM_CLIENT_SECRET,
                                scopes: ["openid"],
                            },
                            token: { lifetimeSeconds: 3600 },
                            requireDPoP,
                            walletInitiatedRedirectUris: [
                                "http://wallet.example.com/callback",
                            ],
                        },
                        {
                            id: "vp-as",
                            type: "oid4vp",
                            presentationConfigId: "pid-no-hook",
                            token: { lifetimeSeconds: 3600 },
                            requireDPoP,
                            walletInitiatedRedirectUris: [
                                "http://wallet.example.com/callback",
                            ],
                        },
                    ],
                })
                .expect(201);
        await saveServers(false);
        const walletNonce = randomUUID();
        await app.get(CreateSession).execute({
            id: randomUUID(),
            walletNonce,
            tenantId: "haip",
            status: SessionStatus.Active,
            credentialConfigurationIds: ["pid-no-key"],
        });
        const details = (id: string) => [
            { type: "openid_credential", credential_configuration_id: id },
        ];

        for (const path of [
            "/issuers/haip/chained-as",
            "/issuers/haip/authorization-servers/vp-as",
        ]) {
            const par = (body: Record<string, unknown>) =>
                request(app.getHttpServer())
                    .post(`${path}/par`)
                    .trustLocalhost()
                    .send({
                        response_type: "code",
                        client_id: "test-wallet",
                        redirect_uri: "http://wallet.example.com/callback",
                        code_challenge:
                            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                        code_challenge_method: "S256",
                        ...body,
                    });

            const outsideOffer = await par({
                issuer_state: walletNonce,
                authorization_details: details("does-not-exist"),
            }).expect(400);
            expect(outsideOffer.body).toMatchObject({
                error: "invalid_authorization_details",
                error_description:
                    "authorization_details names a credential configuration that is not in the credential offer: does-not-exist",
            });
            const unknown = await par({
                authorization_details: details("does-not-exist"),
            }).expect(400);
            expect(unknown.body).toMatchObject({
                error: "invalid_authorization_details",
                error_description:
                    "Unknown credential configuration: does-not-exist",
            });

            await par({
                issuer_state: walletNonce,
                authorization_details: details("pid-no-key"),
            }).expect(201);
            await par({
                authorization_details: details("pid-no-key"),
            }).expect(201);
            await par({ issuer_state: walletNonce }).expect(201);

            // Form-encoded (RFC 9126), the value is a JSON string: checked
            // like the array, and stored as normalized entries.
            const form = (authorizationDetails: string) =>
                request(app.getHttpServer())
                    .post(`${path}/par`)
                    .trustLocalhost()
                    .type("form")
                    .send({
                        response_type: "code",
                        client_id: "test-wallet",
                        redirect_uri: "http://wallet.example.com/callback",
                        code_challenge:
                            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                        code_challenge_method: "S256",
                        issuer_state: walletNonce,
                        authorization_details: authorizationDetails,
                    });
            const otherType = await form(
                JSON.stringify([{ type: "other" }]),
            ).expect(400);
            expect(otherType.body).toMatchObject({
                error: "invalid_authorization_details",
            });
            const formParResponse = await form(
                JSON.stringify([
                    ...details("pid-no-key"),
                    ...details("pid-no-key"),
                ]),
            ).expect(201);
            const stored = await app
                .get<ChainedAsSessionRepository>(CHAINED_AS_SESSION_REPOSITORY)
                .findForTenant(
                    "haip",
                    formParResponse.body.request_uri.replace(
                        "urn:ietf:params:oauth:request_uri:",
                        "",
                    ),
                    ChainedAsSessionStatus.PENDING_AUTHORIZE,
                );
            expect(stored?.authorizationDetails).toEqual(details("pid-no-key"));

            // A refused request leaves its DPoP proof unused.
            const key = await holderKey();
            const proof = await dpopProof(key, `${publicUrl}${path}/par`);
            await par({
                issuer_state: walletNonce,
                authorization_details: details("does-not-exist"),
            })
                .set("DPoP", proof)
                .expect(400);
            const noOffer = await par({ issuer_state: "no-such-offer" })
                .set("DPoP", proof)
                .expect(400);
            // RFC 9126 Section 2.3: an OAuth error response.
            expect(noOffer.body).toMatchObject({
                error: "invalid_request",
                error_description: "Invalid issuer_state",
            });
            await par({ issuer_state: walletNonce })
                .set("DPoP", proof)
                .expect(201);
        }

        // With requireDPoP, a request without a proof is refused.
        await saveServers(true);
        try {
            for (const path of [
                "/issuers/haip/chained-as",
                "/issuers/haip/authorization-servers/vp-as",
            ]) {
                const par = (dpop?: string) => {
                    const req = request(app.getHttpServer())
                        .post(`${path}/par`)
                        .trustLocalhost();
                    if (dpop) req.set("DPoP", dpop);
                    return req.send({
                        response_type: "code",
                        client_id: "test-wallet",
                        redirect_uri: "http://wallet.example.com/callback",
                        code_challenge:
                            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                        code_challenge_method: "S256",
                        scope: "pid",
                    });
                };
                const withoutProof = await par().expect(400);
                expect(withoutProof.body).toEqual(
                    expect.objectContaining({
                        error: "invalid_dpop_proof",
                        error_description: "Missing required DPoP proof",
                    }),
                );
                expect(withoutProof.body.message).toBeUndefined();
                await par(
                    await dpopProof(
                        await holderKey(),
                        `${publicUrl}${path}/par`,
                    ),
                ).expect(201);
            }
        } finally {
            await saveServers(false);
        }

        // A disabled configuration is refused like an unknown one.
        const setDisabled = (disabled: boolean) =>
            request(app.getHttpServer())
                .patch("/issuer/credentials/pid-no-key")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({ disabled })
                .expect(200);
        await setDisabled(true);
        try {
            for (const path of [
                "/issuers/haip/chained-as",
                "/issuers/haip/authorization-servers/vp-as",
            ]) {
                const disabled = await request(app.getHttpServer())
                    .post(`${path}/par`)
                    .trustLocalhost()
                    .send({
                        response_type: "code",
                        client_id: "test-wallet",
                        redirect_uri: "http://wallet.example.com/callback",
                        code_challenge:
                            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                        code_challenge_method: "S256",
                        authorization_details: details("pid-no-key"),
                    })
                    .expect(400);
                expect(disabled.body).toMatchObject({
                    error: "invalid_authorization_details",
                    error_description:
                        "Unknown credential configuration: pid-no-key",
                });
            }
        } finally {
            await setDisabled(false);
        }
    });

    test("token endpoint supports refresh_token grant in Chained AS flow", async () => {
        setupUpstreamOidcMocks();
        mockUpstreamTokenResponse({ sub: "refresh-token-user" });
        await configureChainedAs(true);

        // Complete the Chained AS authorization_code flow to get initial tokens
        const parResponse = await request(app.getHttpServer())
            .post("/issuers/haip/chained-as/par")
            .trustLocalhost()
            .send({
                response_type: "code",
                client_id: "test-wallet",
                redirect_uri: "http://wallet.example.com/callback",
                code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                code_challenge_method: "S256",
                scope: "pid",
            })
            .expect(201);

        const authorizeResponse = await request(app.getHttpServer())
            .get("/issuers/haip/chained-as/authorize")
            .query({
                client_id: "test-wallet",
                request_uri: parResponse.body.request_uri,
            })
            .trustLocalhost()
            .redirects(0)
            .expect(302);

        const upstreamUrl = new URL(authorizeResponse.headers.location);
        const upstreamState = upstreamUrl.searchParams.get("state")!;

        const callbackResponse = await request(app.getHttpServer())
            .get("/issuers/haip/chained-as/callback")
            .query({
                code: "upstream-auth-code",
                state: upstreamState,
            })
            .trustLocalhost()
            .redirects(0)
            .expect(302);

        const walletRedirectUrl = new URL(callbackResponse.headers.location);
        const authorizationCode = walletRedirectUrl.searchParams.get("code")!;

        const initialTokenResponse = await request(app.getHttpServer())
            .post("/issuers/haip/chained-as/token")
            .trustLocalhost()
            .send({
                grant_type: "authorization_code",
                code: authorizationCode,
                redirect_uri: "http://wallet.example.com/callback",
                code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
            })
            .expect(200);

        expect(initialTokenResponse.body.refresh_token).toBeDefined();
        // RFC 6749 Section 5.1
        expect(initialTokenResponse.headers["cache-control"]).toBe("no-store");
        expect(typeof initialTokenResponse.body.refresh_token).toBe("string");

        const refreshToken = initialTokenResponse.body.refresh_token;

        // Exchange refresh token for a new access token
        const refreshedTokenResponse = await request(app.getHttpServer())
            .post("/issuers/haip/chained-as/token")
            .trustLocalhost()
            .send({
                grant_type: "refresh_token",
                refresh_token: refreshToken,
            })
            .expect(200);

        expect(refreshedTokenResponse.body.access_token).toBeDefined();
        expect(refreshedTokenResponse.body.token_type).toBe("Bearer");
        expect(refreshedTokenResponse.body.refresh_token).toBeDefined();
        expect(refreshedTokenResponse.body.refresh_token).not.toBe(
            refreshToken,
        );

        const refreshedTokenPayload = decodeJwt(
            refreshedTokenResponse.body.access_token,
        );
        expect(refreshedTokenPayload.issuer_state).toBeDefined();
    });

    /** PAR and authorize as a wallet; returns the state of the upstream redirect. */
    async function startChainedLogin(): Promise<string> {
        const parResponse = await request(app.getHttpServer())
            .post("/issuers/haip/chained-as/par")
            .trustLocalhost()
            .send({
                response_type: "code",
                client_id: "test-wallet",
                redirect_uri: "http://wallet.example.com/callback",
                code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                code_challenge_method: "S256",
                scope: "pid",
            })
            .expect(201);
        const authorizeResponse = await request(app.getHttpServer())
            .get("/issuers/haip/chained-as/authorize")
            .query({
                client_id: "test-wallet",
                request_uri: parResponse.body.request_uri,
            })
            .trustLocalhost()
            .redirects(0)
            .expect(302);
        return new URL(authorizeResponse.headers.location).searchParams.get(
            "state",
        )!;
    }

    /** The bodies of the upstream token requests, answered with tokens. */
    function captureUpstreamTokenRequests(): URLSearchParams[] {
        const bodies: URLSearchParams[] = [];
        nock(UPSTREAM_ISSUER)
            .post("/protocol/openid-connect/token", (body) => {
                bodies.push(new URLSearchParams(body));
                return true;
            })
            .reply(200, {
                access_token: "mock-upstream-access-token",
                token_type: "Bearer",
                expires_in: 3600,
                id_token: createFakeIdToken({ sub: "referenced-secret-user" }),
            })
            .persist();
        return bodies;
    }

    /** A secret of the tenant that reads `variable` for the upstream client secret. */
    async function upstreamSecret(id: string, variable: string) {
        await request(app.getHttpServer())
            .post("/secrets")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                id,
                source: { type: "env", name: variable },
                uses: [
                    "IssuanceConfig:authorizationServers.*.upstream.clientSecret",
                ],
                destinations: [new URL(UPSTREAM_ISSUER).origin],
            })
            .expect(201);
        return { secretRef: id };
    }

    test("sends the value of a secret of the tenant as the upstream client secret", async () => {
        setupUpstreamOidcMocks();
        const tokenRequests = captureUpstreamTokenRequests();
        await configureChainedAs(
            false,
            await upstreamSecret("upstream", SECRET_ENV),
        );

        const upstreamState = await startChainedLogin();
        const callbackResponse = await request(app.getHttpServer())
            .get("/issuers/haip/chained-as/callback")
            .query({ code: "upstream-auth-code", state: upstreamState })
            .trustLocalhost()
            .redirects(0)
            .expect(302);

        expect(tokenRequests).toHaveLength(1);
        expect(tokenRequests[0].get("client_id")).toBe(UPSTREAM_CLIENT_ID);
        expect(tokenRequests[0].get("client_secret")).toBe(SECRET_VALUE);
        expect(tokenRequests[0].get("code")).toBe("upstream-auth-code");

        const walletRedirect = new URL(callbackResponse.headers.location);
        expect(walletRedirect.searchParams.get("error")).toBeNull();
        const code = walletRedirect.searchParams.get("code");
        expect(code).toEqual(expect.any(String));

        const tokenResponse = await request(app.getHttpServer())
            .post("/issuers/haip/chained-as/token")
            .trustLocalhost()
            .send({
                grant_type: "authorization_code",
                code,
                redirect_uri: "http://wallet.example.com/callback",
                code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
            })
            .expect(200);
        expect(decodeJwt(tokenResponse.body.access_token)).toMatchObject({
            upstream_iss: UPSTREAM_ISSUER,
            upstream_sub: "referenced-secret-user",
        });
    });

    test("ends the login with server_error when a referenced secret has no value", async () => {
        setupUpstreamOidcMocks();
        const tokenRequests = captureUpstreamTokenRequests();
        // The tenant's own variable, so it can be stored; it is not set.
        await configureChainedAs(
            false,
            await upstreamSecret("upstream-missing", MISSING_ENV),
        );

        const upstreamState = await startChainedLogin();
        const callbackResponse = await request(app.getHttpServer())
            .get("/issuers/haip/chained-as/callback")
            .query({ code: "upstream-auth-code", state: upstreamState })
            .trustLocalhost()
            .redirects(0)
            .expect(302);

        const walletRedirect = new URL(callbackResponse.headers.location);
        expect(walletRedirect.searchParams.get("error")).toBe("server_error");
        expect(walletRedirect.searchParams.get("code")).toBeNull();
        expect(tokenRequests).toHaveLength(0);
    });

    test("refuses to store a reference the tenant's secret policy does not grant, and one of its own", async () => {
        const current = await request(app.getHttpServer())
            .get("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        const store = (clientSecret: string) =>
            request(app.getHttpServer())
                .post("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    ...current.body,
                    authorizationServers: [
                        {
                            id: "chained-auth",
                            type: "chained",
                            enabled: true,
                            upstream: {
                                issuer: UPSTREAM_ISSUER,
                                clientId: UPSTREAM_CLIENT_ID,
                                clientSecret,
                            },
                            requireDPoP: false,
                            walletInitiatedRedirectUris: [
                                "http://wallet.example.com/callback",
                            ],
                        },
                    ],
                })
                .expect(400);
        // Not under EUDIPLO_HAIP__, and no setting of EUDIPLO.
        const response = await store("${env:OTHER_UPSTREAM_SECRET}");
        expect(JSON.stringify(response.body)).toContain(
            "authorizationServers[0].upstream.clientSecret",
        );
        expect(response.body.message).toContain(
            'no grant of tenant \'haip\' covers it; name a secret of the tenant instead: { "secretRef": "<id>" }',
        );
        // A variable of the tenant no secret reads: only through a secret.
        const own = await store("${env:EUDIPLO_HAIP__OTHER_UPSTREAM}");
        expect(own.body.message).toContain(
            "only through a secret of the tenant",
        );
        expect(JSON.stringify(own.body)).not.toContain(SECRET_VALUE);
    });

    test("disabled refresh tokens are neither advertised nor accepted in Chained AS flow", async () => {
        await configureChainedAs(false);

        const metadataResponse = await request(app.getHttpServer())
            .get(
                "/.well-known/oauth-authorization-server/issuers/haip/chained-as",
            )
            .trustLocalhost()
            .expect(200);
        expect(metadataResponse.body.grant_types_supported).toEqual([
            "authorization_code",
        ]);

        const refreshResponse = await request(app.getHttpServer())
            .post("/issuers/haip/chained-as/token")
            .trustLocalhost()
            .send({
                grant_type: "refresh_token",
                refresh_token: "any-refresh-token",
            })
            .expect(400);
        expect(refreshResponse.body.error).toBe("unsupported_grant_type");
    });

    test("chained AS metadata endpoint returns correct configuration", async () => {
        await configureChainedAs();

        const metadataResponse = await request(app.getHttpServer())
            .get(
                "/.well-known/oauth-authorization-server/issuers/haip/chained-as",
            )
            .trustLocalhost()
            .expect(200);

        expect(metadataResponse.body.issuer).toContain(
            "/issuers/haip/chained-as",
        );
        expect(metadataResponse.body.authorization_endpoint).toContain(
            "/issuers/haip/chained-as/authorize",
        );
        expect(metadataResponse.body.token_endpoint).toContain(
            "/issuers/haip/chained-as/token",
        );
        expect(
            metadataResponse.body.pushed_authorization_request_endpoint,
        ).toContain("/issuers/haip/chained-as/par");
        expect(metadataResponse.body.response_types_supported).toContain(
            "code",
        );
        expect(metadataResponse.body.grant_types_supported).toContain(
            "authorization_code",
        );
        expect(metadataResponse.body.code_challenge_methods_supported).toEqual([
            "S256",
        ]);
    });

    test("PAR endpoint accepts authorization request and returns request_uri", async () => {
        setupUpstreamOidcMocks();
        await configureChainedAs();

        // Submit PAR request (without issuer_state: wallet-initiated)
        const parResponse = await request(app.getHttpServer())
            .post("/issuers/haip/chained-as/par")
            .trustLocalhost()
            .send({
                response_type: "code",
                client_id: "test-wallet",
                redirect_uri: "http://wallet.example.com/callback",
                code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                code_challenge_method: "S256",
                scope: "openid pid",
            })
            .expect(201);

        expect(parResponse.body.request_uri).toBeDefined();
        expect(parResponse.body.request_uri).toMatch(
            /^urn:ietf:params:oauth:request_uri:/,
        );
        expect(parResponse.body.expires_in).toBeGreaterThan(0);
    });

    test("PAR endpoint rejects a request without code_challenge", async () => {
        setupUpstreamOidcMocks();
        await configureChainedAs();

        const parResponse = await request(app.getHttpServer())
            .post("/issuers/haip/chained-as/par")
            .trustLocalhost()
            .send({
                response_type: "code",
                client_id: "test-wallet",
                redirect_uri: "http://wallet.example.com/callback",
                scope: "openid pid",
            })
            .expect(400);

        expect(parResponse.body.error).toBe("invalid_request");
        expect(parResponse.body.error_description).toContain("code_challenge");
    });

    test("PAR endpoint rejects code_challenge_method plain", async () => {
        setupUpstreamOidcMocks();
        await configureChainedAs();

        const parResponse = await request(app.getHttpServer())
            .post("/issuers/haip/chained-as/par")
            .trustLocalhost()
            .send({
                response_type: "code",
                client_id: "test-wallet",
                redirect_uri: "http://wallet.example.com/callback",
                code_challenge: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
                code_challenge_method: "plain",
                scope: "openid pid",
            })
            .expect(400);

        expect(parResponse.body.error).toBe("invalid_request");
        expect(parResponse.body.error_description).toContain("S256");
    });

    test("PAR, authorize and token endpoints ignore unknown parameters and validate the known ones", async () => {
        setupUpstreamOidcMocks();
        // The OID4VP server needs its presentation configuration; another
        // test may have imported it already.
        const presentation = await request(app.getHttpServer())
            .get("/verifier/config/pid-no-hook")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`);
        if (presentation.status === 404) {
            await request(app.getHttpServer())
                .post("/verifier/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send(
                    readConfig<PresentationConfigCreateDto>(
                        join(
                            resolve(__dirname + "/../fixtures"),
                            "haip/presentation/pid-no-hook.json",
                        ),
                    ),
                )
                .expect(201);
        }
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
                authorizationServers: [
                    {
                        id: "chained-auth",
                        type: "chained",
                        upstream: {
                            issuer: UPSTREAM_ISSUER,
                            clientId: UPSTREAM_CLIENT_ID,
                            clientSecret: UPSTREAM_CLIENT_SECRET,
                            scopes: ["openid"],
                        },
                        token: { lifetimeSeconds: 3600 },
                        requireDPoP: false,
                        walletInitiatedRedirectUris: [
                            "http://wallet.example.com/callback",
                        ],
                    },
                    {
                        id: "vp-as",
                        type: "oid4vp",
                        presentationConfigId: "pid-no-hook",
                        token: { lifetimeSeconds: 3600 },
                        requireDPoP: false,
                        walletInitiatedRedirectUris: [
                            "http://wallet.example.com/callback",
                        ],
                    },
                ],
            })
            .expect(201);

        const valid = {
            response_type: "code",
            client_id: "test-wallet",
            redirect_uri: "http://wallet.example.com/callback",
            code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
            code_challenge_method: "S256",
            scope: "pid",
            state: "wallet-state",
        };
        for (const path of [
            "/issuers/haip/chained-as",
            "/issuers/haip/authorization-servers/vp-as",
        ]) {
            const par = (body: Record<string, string>) =>
                request(app.getHttpServer())
                    .post(`${path}/par`)
                    .trustLocalhost()
                    .type("form")
                    .send(body);

            // OID4VCI 1.0 Section 5.1.3: unrecognized parameters are ignored.
            const accepted = await par({
                ...valid,
                random_parameter: "ignored",
            }).expect(201);
            const sessionId = accepted.body.request_uri.replace(
                "urn:ietf:params:oauth:request_uri:",
                "",
            );
            const stored = await app
                .get<ChainedAsSessionRepository>(CHAINED_AS_SESSION_REPOSITORY)
                .findForTenant(
                    "haip",
                    sessionId,
                    ChainedAsSessionStatus.PENDING_AUTHORIZE,
                );
            expect(stored).toMatchObject({
                clientId: "test-wallet",
                redirectUri: "http://wallet.example.com/callback",
                walletState: "wallet-state",
            });

            // The body is validated: required parameters must be present.
            for (const missing of [
                "response_type",
                "client_id",
                "redirect_uri",
            ] as const) {
                const { [missing]: _omitted, ...rest } = valid;
                const refused = await par(rest).expect(400);
                // RFC 9126 Section 2.3: an OAuth error response.
                expect(refused.body.error).toBe("invalid_request");
                expect(refused.body.error_description).toContain(missing);
                expect(refused.body.errors).toEqual(
                    expect.arrayContaining([
                        expect.objectContaining({ path: [missing] }),
                    ]),
                );
            }
            // Known parameters must be strings.
            const notString = await request(app.getHttpServer())
                .post(`${path}/par`)
                .trustLocalhost()
                .send({ ...valid, state: 1 })
                .expect(400);
            expect(notString.body.error).toBe("invalid_request");
            expect(notString.body.errors).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({ path: ["state"] }),
                ]),
            );
            // authorization_details is left to the service, which answers
            // with the RFC 9396 error.
            const malformed = await par({
                ...valid,
                authorization_details: "not json",
            }).expect(400);
            expect(malformed.body).toMatchObject({
                error: "invalid_authorization_details",
            });
            // RFC 9126 Section 2.3 and RFC 6749 Section 4.1.2.1: another
            // response_type is unsupported.
            const otherResponseType = await par({
                ...valid,
                response_type: "token",
            }).expect(400);
            expect(otherResponseType.body).toMatchObject({
                error: "unsupported_response_type",
                error_description: expect.any(String),
            });

            // The authorize endpoint ignores unknown query parameters too.
            const authorize = await request(app.getHttpServer())
                .get(`${path}/authorize`)
                .query({
                    client_id: "test-wallet",
                    request_uri: accepted.body.request_uri,
                    random_parameter: "ignored",
                })
                .trustLocalhost()
                .redirects(0);
            if (path.endsWith("/chained-as")) {
                expect(authorize.status).toBe(302);
                expect(authorize.headers.location).toContain(UPSTREAM_ISSUER);
            } else {
                // The OID4VP server answers with the wallet invocation page.
                expect(authorize.status).toBe(200);
                expect(authorize.text).toContain("openid4vp://");
            }

            // So does the token endpoint: an unknown code is refused as
            // such, not for the extra parameter.
            const token = await request(app.getHttpServer())
                .post(`${path}/token`)
                .trustLocalhost()
                .type("form")
                .send({
                    grant_type: "authorization_code",
                    code: "unknown-code",
                    redirect_uri: valid.redirect_uri,
                    code_verifier:
                        "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
                    random_parameter: "ignored",
                });
            // RFC 6749 Section 5.2: an unknown code is an invalid grant.
            expect(token.status).toBe(400);
            expect(token.body).toMatchObject({
                error: "invalid_grant",
                error_description: "Invalid authorization code",
            });

            // The other token errors of RFC 6749 Section 5.2.
            const tokenRequest = (body: Record<string, string>) =>
                request(app.getHttpServer())
                    .post(`${path}/token`)
                    .trustLocalhost()
                    .type("form")
                    .send(body)
                    .expect(400);
            for (const [body, error] of [
                [
                    { grant_type: "password", code: "unknown-code" },
                    "unsupported_grant_type",
                ],
                [{ grant_type: "authorization_code" }, "invalid_request"],
                [{ grant_type: "refresh_token" }, "invalid_request"],
                [
                    { grant_type: "refresh_token", refresh_token: "unknown" },
                    "invalid_grant",
                ],
            ] as const) {
                const refused = await tokenRequest(body);
                expect(refused.body).toMatchObject({
                    error,
                    error_description: expect.any(String),
                });
            }

            // Their known parameters are validated as well.
            const authorizeMissing = await request(app.getHttpServer())
                .get(`${path}/authorize`)
                .query({ request_uri: accepted.body.request_uri })
                .trustLocalhost()
                .redirects(0)
                .expect(400);
            expect(authorizeMissing.body.error).toBe("invalid_request");
            expect(authorizeMissing.body.errors).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({ path: ["client_id"] }),
                ]),
            );
            const tokenMissing = await request(app.getHttpServer())
                .post(`${path}/token`)
                .trustLocalhost()
                .type("form")
                .send({ code: "unknown-code" })
                .expect(400);
            expect(tokenMissing.body.error).toBe("invalid_request");
            expect(tokenMissing.body.errors).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({ path: ["grant_type"] }),
                ]),
            );
        }
    });

    test("authorize endpoint redirects to upstream OIDC provider", async () => {
        setupUpstreamOidcMocks();
        await configureChainedAs();

        // Submit PAR (without issuer_state)
        const parResponse = await request(app.getHttpServer())
            .post("/issuers/haip/chained-as/par")
            .trustLocalhost()
            .send({
                response_type: "code",
                client_id: "test-wallet",
                redirect_uri: "http://wallet.example.com/callback",
                code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                code_challenge_method: "S256",
                scope: "pid",
            })
            .expect(201);

        // Call authorize endpoint - should redirect to upstream
        const authorizeResponse = await request(app.getHttpServer())
            .get("/issuers/haip/chained-as/authorize")
            .query({
                client_id: "test-wallet",
                request_uri: parResponse.body.request_uri,
            })
            .trustLocalhost()
            .redirects(0)
            .expect(302);

        // Should redirect to upstream OIDC provider
        expect(authorizeResponse.headers.location).toContain(UPSTREAM_ISSUER);
        expect(authorizeResponse.headers.location).toContain(
            "response_type=code",
        );
        expect(authorizeResponse.headers.location).toContain(
            `client_id=${UPSTREAM_CLIENT_ID}`,
        );
    });

    test("callback exchanges upstream code and redirects wallet with code", async () => {
        setupUpstreamOidcMocks();
        mockUpstreamTokenResponse({
            sub: "user-456",
            given_name: "Jane",
            family_name: "Smith",
            email: "jane.smith@example.com",
        });
        await configureChainedAs();

        // Submit PAR (without issuer_state)
        const parResponse = await request(app.getHttpServer())
            .post("/issuers/haip/chained-as/par")
            .trustLocalhost()
            .send({
                response_type: "code",
                client_id: "test-wallet",
                redirect_uri: "http://wallet.example.com/callback",
                code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                code_challenge_method: "S256",
                scope: "pid",
                state: "wallet-state-123",
            })
            .expect(201);

        // Get authorize redirect to extract upstream state
        const authorizeResponse = await request(app.getHttpServer())
            .get("/issuers/haip/chained-as/authorize")
            .query({
                client_id: "test-wallet",
                request_uri: parResponse.body.request_uri,
            })
            .trustLocalhost()
            .redirects(0)
            .expect(302);

        const upstreamUrl = new URL(authorizeResponse.headers.location);
        const upstreamState = upstreamUrl.searchParams.get("state")!;

        // Simulate upstream callback
        const callbackResponse = await request(app.getHttpServer())
            .get("/issuers/haip/chained-as/callback")
            .query({
                code: "upstream-auth-code",
                state: upstreamState,
            })
            .trustLocalhost()
            .redirects(0)
            .expect(302);

        // Should redirect back to wallet with our code
        const walletRedirectUrl = new URL(callbackResponse.headers.location);
        expect(walletRedirectUrl.origin).toBe("http://wallet.example.com");
        expect(walletRedirectUrl.searchParams.get("state")).toBe(
            "wallet-state-123",
        );
        expect(walletRedirectUrl.searchParams.get("code")).toBeDefined();
    });

    test("token endpoint issues access token with issuer_state", async () => {
        setupUpstreamOidcMocks();
        mockUpstreamTokenResponse({
            sub: "user-789",
            given_name: "Bob",
            family_name: "Wilson",
        });
        await configureChainedAs();

        // Full flow to get a code (without issuer_state)
        const parResponse = await request(app.getHttpServer())
            .post("/issuers/haip/chained-as/par")
            .trustLocalhost()
            .send({
                response_type: "code",
                client_id: "test-wallet",
                redirect_uri: "http://wallet.example.com/callback",
                code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                code_challenge_method: "S256",
                scope: "pid",
                state: "wallet-state",
            })
            .expect(201);

        const authorizeResponse = await request(app.getHttpServer())
            .get("/issuers/haip/chained-as/authorize")
            .query({
                client_id: "test-wallet",
                request_uri: parResponse.body.request_uri,
            })
            .trustLocalhost()
            .redirects(0)
            .expect(302);

        const upstreamUrl = new URL(authorizeResponse.headers.location);
        const upstreamState = upstreamUrl.searchParams.get("state")!;

        const callbackResponse = await request(app.getHttpServer())
            .get("/issuers/haip/chained-as/callback")
            .query({
                code: "upstream-auth-code",
                state: upstreamState,
            })
            .trustLocalhost()
            .redirects(0)
            .expect(302);

        const walletRedirectUrl = new URL(callbackResponse.headers.location);
        const authorizationCode = walletRedirectUrl.searchParams.get("code")!;

        // Exchange code for token
        const tokenResponse = await request(app.getHttpServer())
            .post("/issuers/haip/chained-as/token")
            .trustLocalhost()
            .send({
                grant_type: "authorization_code",
                code: authorizationCode,
                redirect_uri: "http://wallet.example.com/callback",
                code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
            })
            .expect(200);

        expect(tokenResponse.body.access_token).toBeDefined();
        expect(tokenResponse.body.token_type).toBe("Bearer");

        // Verify the token contains issuer_state
        const tokenPayload = decodeJwt(tokenResponse.body.access_token);
        expect(tokenPayload.issuer_state).toBeDefined();

        // Signed by the tenant's authorization server key chain, published in the
        // chained AS JWKS.
        const { kid, alg } = decodeProtectedHeader(
            tokenResponse.body.access_token,
        );
        const jwks = await request(app.getHttpServer())
            .get("/.well-known/jwks.json/issuers/haip/chained-as")
            .expect(200);
        const key = jwks.body.keys.find(
            (candidate: { kid?: string }) => candidate.kid === kid,
        );
        expect(key).toBeDefined();
        await expect(
            jwtVerify(
                tokenResponse.body.access_token,
                await importJWK(key, alg),
                { clockTolerance: 5 },
            ),
        ).resolves.toBeDefined();
        const authorizationServerKeyChains = await request(app.getHttpServer())
            .get("/key-chain")
            .query({ usageType: "authorizationServer" })
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(
            authorizationServerKeyChains.body.map(
                (keyChain: { activePublicKey: { kid?: string } }) =>
                    keyChain.activePublicKey.kid,
            ),
        ).toContain(kid);
    });

    test("a form-encoded authorization_details reaches the token response with credential_identifiers", async () => {
        setupUpstreamOidcMocks();
        mockUpstreamTokenResponse({ sub: "form-user" });
        await configureChainedAs();

        const parResponse = await request(app.getHttpServer())
            .post("/issuers/haip/chained-as/par")
            .trustLocalhost()
            .type("form")
            .send({
                response_type: "code",
                client_id: "test-wallet",
                redirect_uri: "http://wallet.example.com/callback",
                code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                code_challenge_method: "S256",
                authorization_details: JSON.stringify([
                    {
                        type: "openid_credential",
                        credential_configuration_id: "pid-no-key",
                    },
                ]),
            })
            .expect(201);
        const authorizeResponse = await request(app.getHttpServer())
            .get("/issuers/haip/chained-as/authorize")
            .query({
                client_id: "test-wallet",
                request_uri: parResponse.body.request_uri,
            })
            .trustLocalhost()
            .redirects(0)
            .expect(302);
        const callbackResponse = await request(app.getHttpServer())
            .get("/issuers/haip/chained-as/callback")
            .query({
                code: "upstream-auth-code",
                state: new URL(
                    authorizeResponse.headers.location,
                ).searchParams.get("state")!,
            })
            .trustLocalhost()
            .redirects(0)
            .expect(302);
        const tokenResponse = await request(app.getHttpServer())
            .post("/issuers/haip/chained-as/token")
            .trustLocalhost()
            .send({
                grant_type: "authorization_code",
                code: new URL(
                    callbackResponse.headers.location,
                ).searchParams.get("code"),
                redirect_uri: "http://wallet.example.com/callback",
                code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
            })
            .expect(200);

        // OID4VCI 1.0 Section 6.2: required once the request used
        // authorization_details, with the identifiers for Section 8.2.
        const granted = [
            {
                type: "openid_credential",
                credential_configuration_id: "pid-no-key",
                credential_identifiers: ["pid-no-key"],
            },
        ];
        expect(tokenResponse.body.authorization_details).toEqual(granted);
        expect(
            decodeJwt(tokenResponse.body.access_token).authorization_details,
        ).toEqual(granted);
    });

    test("an offer's issuer_state links the token to the offer session, its session ID does not", async () => {
        setupUpstreamOidcMocks();
        mockUpstreamTokenResponse({ sub: "offer-user" });
        await configureChainedAs();
        const sessionId = randomUUID();
        const walletNonce = randomUUID();
        await app.get(CreateSession).execute({
            id: sessionId,
            walletNonce,
            tenantId: "haip",
            status: SessionStatus.Active,
            credentialConfigurationIds: ["pid-no-key"],
        });
        const par = (issuerState: string) =>
            request(app.getHttpServer())
                .post("/issuers/haip/chained-as/par")
                .trustLocalhost()
                .send({
                    response_type: "code",
                    client_id: "test-wallet",
                    redirect_uri: "http://wallet.example.com/callback",
                    code_challenge:
                        "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                    code_challenge_method: "S256",
                    issuer_state: issuerState,
                });

        const rejected = await par(sessionId).expect(400);
        // RFC 9126 Section 2.3: an OAuth error response.
        expect(rejected.body).toMatchObject({
            error: "invalid_request",
            error_description: "Invalid issuer_state",
        });

        const parResponse = await par(walletNonce).expect(201);
        const authorizeResponse = await request(app.getHttpServer())
            .get("/issuers/haip/chained-as/authorize")
            .query({
                client_id: "test-wallet",
                request_uri: parResponse.body.request_uri,
            })
            .trustLocalhost()
            .redirects(0)
            .expect(302);
        const upstreamState = new URL(
            authorizeResponse.headers.location,
        ).searchParams.get("state")!;
        const callbackResponse = await request(app.getHttpServer())
            .get("/issuers/haip/chained-as/callback")
            .query({ code: "upstream-auth-code", state: upstreamState })
            .trustLocalhost()
            .redirects(0)
            .expect(302);
        const tokenResponse = await request(app.getHttpServer())
            .post("/issuers/haip/chained-as/token")
            .trustLocalhost()
            .send({
                grant_type: "authorization_code",
                code: new URL(
                    callbackResponse.headers.location,
                ).searchParams.get("code"),
                redirect_uri: "http://wallet.example.com/callback",
                code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
            })
            .expect(200);

        // The token names the session by ID, which the credential endpoint
        // resolves; the wallet only ever sent the wallet reference.
        expect(decodeJwt(tokenResponse.body.access_token).issuer_state).toBe(
            sessionId,
        );
    });

    /**
     * Chained AS flow for an offer with inline claims under the default
     * `refreshTokenClaims: "session"`; returns the issuance session and the
     * first token response.
     */
    async function sessionModeTokens() {
        setupUpstreamOidcMocks();
        mockUpstreamTokenResponse({ sub: "session-mode-user" });
        // The default: refreshes issue claims from the issuance session.
        await configureChainedAs(true);
        const sessionId = randomUUID();
        const walletNonce = randomUUID();
        await app.get(CreateSession).execute({
            id: sessionId,
            walletNonce,
            tenantId: "haip",
            status: SessionStatus.Active,
            credentialConfigurationIds: ["pid-no-key"],
            credentialPayload: {
                response_type: "uri",
                flow: "authorization_code",
                credentialConfigurationIds: ["pid-no-key"],
                credentialClaims: {
                    "pid-no-key": {
                        type: "inline",
                        claims: { given_name: "OFFER" },
                    },
                },
            },
        });
        const parResponse = await request(app.getHttpServer())
            .post("/issuers/haip/chained-as/par")
            .trustLocalhost()
            .send({
                response_type: "code",
                client_id: "test-wallet",
                redirect_uri: "http://wallet.example.com/callback",
                code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                code_challenge_method: "S256",
                issuer_state: walletNonce,
            })
            .expect(201);
        const authorizeResponse = await request(app.getHttpServer())
            .get("/issuers/haip/chained-as/authorize")
            .query({
                client_id: "test-wallet",
                request_uri: parResponse.body.request_uri,
            })
            .trustLocalhost()
            .redirects(0)
            .expect(302);
        const callbackResponse = await request(app.getHttpServer())
            .get("/issuers/haip/chained-as/callback")
            .query({
                code: "upstream-auth-code",
                state: new URL(
                    authorizeResponse.headers.location,
                ).searchParams.get("state"),
            })
            .trustLocalhost()
            .redirects(0)
            .expect(302);
        const token = (body: Record<string, string>) =>
            request(app.getHttpServer())
                .post("/issuers/haip/chained-as/token")
                .trustLocalhost()
                .send(body);
        const first = await token({
            grant_type: "authorization_code",
            code: new URL(callbackResponse.headers.location).searchParams.get(
                "code",
            )!,
            redirect_uri: "http://wallet.example.com/callback",
            code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
        }).expect(200);
        return { sessionId, first, token };
    }

    /** The chained AS session that authorizes the issuance session. */
    async function chainedSessionOf(sessionId: string) {
        const [chained] = await app
            .get<ChainedAsSessionRepository>(CHAINED_AS_SESSION_REPOSITORY)
            .findTokenIssued("haip", sessionId);
        expect(chained).toBeDefined();
        return chained;
    }

    test("a refresh through the issuance session is refused once retention removed its claims", async () => {
        const { sessionId, first, token } = await sessionModeTokens();
        // Opaque: the claims stay on the issuance session.
        expect(first.body.refresh_token.split(".")).toHaveLength(1);

        // While the session holds its claims, the refresh goes through.
        const refreshed = await token({
            grant_type: "refresh_token",
            refresh_token: first.body.refresh_token,
        }).expect(200);
        expect(decodeJwt(refreshed.body.access_token).issuer_state).toBe(
            sessionId,
        );

        // Retention clears the issuance session's claims and keeps the
        // session, as for a kept issuance record or in anonymize mode.
        await app
            .get<SessionRepository>(SESSION_REPOSITORY)
            .removeClaimsOfSessionsCreatedBefore(
                "haip",
                new Date(Date.now() + 1000),
            );
        await expect(
            app.get(SessionStore).getForTenant("haip", sessionId),
        ).resolves.toMatchObject({ id: sessionId });

        const refused = await token({
            grant_type: "refresh_token",
            refresh_token: refreshed.body.refresh_token,
        }).expect(400);
        expect(refused.body.error).toBe("invalid_grant");
        // The refresh token is gone, as the built-in server's goes with the
        // claims.
        expect((await chainedSessionOf(sessionId)).refreshToken).toBeNull();
    });

    test("a refresh through the issuance session is refused once a credential of the session is revoked", async () => {
        const { sessionId, first, token } = await sessionModeTokens();
        const refreshed = await token({
            grant_type: "refresh_token",
            refresh_token: first.body.refresh_token,
        }).expect(200);

        // A credential issued in the session, then revoked by the operator.
        await app
            .get(StatusListService)
            .createEntry(
                { id: sessionId, tenantId: "haip" } as Session,
                "pid-no-key",
            );
        await request(app.getHttpServer())
            .post("/session/revoke")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({ sessionId, status: 1 })
            .expect(204);

        const refused = await token({
            grant_type: "refresh_token",
            refresh_token: refreshed.body.refresh_token,
        }).expect(400);
        expect(refused.body).toMatchObject({
            error: "invalid_grant",
            error_description:
                "The credentials of this refresh_token were revoked",
        });
    });

    test("a refresh through the issuance session is refused once its claims are due, unless a legal hold keeps them", async () => {
        const { sessionId, first, token } = await sessionModeTokens();
        // Older than the claim retention; the retention job has not run.
        await app
            .get(DataSource)
            .getRepository(Session)
            .update({ id: sessionId }, { createdAt: new Date("2000-01-01") });

        // A legal hold keeps the claims, and the refresh keeps working.
        const hold = await app.get(LegalHolds).set({
            tenantId: "haip",
            target: { sessionId },
            reason: "e2e",
            actor: { type: "system" },
        });
        const held = await token({
            grant_type: "refresh_token",
            refresh_token: first.body.refresh_token,
        }).expect(200);

        await app.get(LegalHolds).lift({
            tenantId: "haip",
            id: hold.id,
            actor: { type: "system" },
        });
        const refused = await token({
            grant_type: "refresh_token",
            refresh_token: held.body.refresh_token,
        }).expect(400);
        expect(refused.body.error).toBe("invalid_grant");
        // Refused before the job removed the claims.
        const session = await app
            .get(SessionStore)
            .getForTenant("haip", sessionId);
        expect(session.credentialPayload).toBeDefined();
        expect((await chainedSessionOf(sessionId)).refreshToken).toBeNull();
    });

    test("retention clears the upstream claims with the claims of the issuance session, unless a legal hold keeps them", async () => {
        const { sessionId, first, token } = await sessionModeTokens();
        expect(decodeJwt(first.body.access_token).upstream_sub).toBe(
            "session-mode-user",
        );
        const chainedAs = app.get(ChainedAsService);
        const origin = decodeJwt(first.body.access_token);
        // Within the claim retention, the credential endpoint reads the
        // person's upstream identity.
        await expect(
            chainedAs.getUpstreamIdentity("haip", sessionId, origin),
        ).resolves.toMatchObject({ sub: "session-mode-user" });

        // Older than the claim retention, under a legal hold.
        await app
            .get(DataSource)
            .getRepository(Session)
            .update({ id: sessionId }, { createdAt: new Date("2000-01-01") });
        const hold = await app.get(LegalHolds).set({
            tenantId: "haip",
            target: { sessionId },
            reason: "e2e",
            actor: { type: "system" },
        });
        await app.get(CleanupSessions).execute();
        expect(
            (await chainedSessionOf(sessionId)).upstreamIdTokenClaims,
        ).toMatchObject({ sub: "session-mode-user" });

        await app.get(LegalHolds).lift({
            tenantId: "haip",
            id: hold.id,
            actor: { type: "system" },
        });
        await app.get(CleanupSessions).execute();

        // The default `full` mode deletes the issuance session; the chained
        // session stays for its refresh token, without the person's claims.
        const chained = await chainedSessionOf(sessionId);
        expect(chained.upstreamIdTokenClaims).toBeNull();
        expect(chained.upstreamAccessTokenClaims).toBeNull();
        expect(chained.refreshToken).toBeTruthy();
        await expect(
            chainedAs.getUpstreamIdentity("haip", sessionId, origin),
        ).resolves.toBeUndefined();
        // Without the session, the refresh is accepted (its credential
        // request fails), and the new access token names no upstream user.
        const refreshed = await token({
            grant_type: "refresh_token",
            refresh_token: first.body.refresh_token,
        }).expect(200);
        expect(
            decodeJwt(refreshed.body.access_token).upstream_sub,
        ).toBeUndefined();
    });

    test("a refresh token that carries the claims renews through a new issuance session after retention", async () => {
        setupUpstreamOidcMocks();
        mockUpstreamTokenResponse({ sub: "sealed-user" });
        await configureChainedAs(true, UPSTREAM_CLIENT_SECRET, "token");
        const sessionId = randomUUID();
        const walletNonce = randomUUID();
        const claims = { given_name: "SEALED" };
        // The offer names a webhook endpoint that has no recorded side.
        const endpoints = app
            .get(DataSource)
            .getRepository(WebhookEndpointEntity);
        await request(app.getHttpServer())
            .post("/issuer/webhook-endpoints")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                id: "chained-renewals",
                name: "Renewals",
                url: "https://receiver.example/renewals",
                auth: { type: "none" },
            })
            .expect(201);
        const sidesOfEndpoint = async () =>
            (await endpoints.findOneByOrFail({ id: "chained-renewals" })).sides;
        expect(await sidesOfEndpoint()).toEqual([]);
        await app.get(CreateSession).execute({
            id: sessionId,
            walletNonce,
            tenantId: "haip",
            status: SessionStatus.Active,
            credentialConfigurationIds: ["pid-no-key"],
            webhookEndpointId: "chained-renewals",
            credentialPayload: {
                response_type: "uri",
                flow: "authorization_code",
                credentialConfigurationIds: ["pid-no-key"],
                webhookEndpointId: "chained-renewals",
                credentialClaims: {
                    "pid-no-key": { type: "inline", claims },
                },
            },
        });
        const parResponse = await request(app.getHttpServer())
            .post("/issuers/haip/chained-as/par")
            .trustLocalhost()
            .send({
                response_type: "code",
                client_id: "test-wallet",
                redirect_uri: "http://wallet.example.com/callback",
                code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                code_challenge_method: "S256",
                issuer_state: walletNonce,
            })
            .expect(201);
        const authorizeResponse = await request(app.getHttpServer())
            .get("/issuers/haip/chained-as/authorize")
            .query({
                client_id: "test-wallet",
                request_uri: parResponse.body.request_uri,
            })
            .trustLocalhost()
            .redirects(0)
            .expect(302);
        const callbackResponse = await request(app.getHttpServer())
            .get("/issuers/haip/chained-as/callback")
            .query({
                code: "upstream-auth-code",
                state: new URL(
                    authorizeResponse.headers.location,
                ).searchParams.get("state"),
            })
            .trustLocalhost()
            .redirects(0)
            .expect(302);
        const token = (body: Record<string, string>) =>
            request(app.getHttpServer())
                .post("/issuers/haip/chained-as/token")
                .trustLocalhost()
                .send(body);
        const first = await token({
            grant_type: "authorization_code",
            code: new URL(callbackResponse.headers.location).searchParams.get(
                "code",
            )!,
            redirect_uri: "http://wallet.example.com/callback",
            code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
        }).expect(200);
        const refreshToken: string = first.body.refresh_token;
        expect(refreshToken.split(".")).toHaveLength(5);
        expect(refreshToken).not.toContain("SEALED");
        // The upstream identity is not kept once the claims are sealed.
        const [chained] = await app
            .get<ChainedAsSessionRepository>(CHAINED_AS_SESSION_REPOSITORY)
            .findTokenIssued("haip", sessionId);
        expect(chained?.upstreamIdTokenClaims ?? null).toBeNull();

        // Retention clears the issuance session's claims.
        await app
            .get<SessionRepository>(SESSION_REPOSITORY)
            .removeClaimsOfSessionsCreatedBefore(
                "haip",
                new Date(Date.now() + 1000),
            );

        const beforeRefresh = Date.now();
        const refreshed = await token({
            grant_type: "refresh_token",
            refresh_token: refreshToken,
        }).expect(200);
        const renewalId = decodeJwt(refreshed.body.access_token)
            .issuer_state as string;
        expect(renewalId).not.toBe(sessionId);
        const renewal = await app
            .get(SessionStore)
            .getForTenant("haip", renewalId);
        expect(renewal.credentialPayload?.credentialClaims).toEqual({
            "pid-no-key": { type: "inline", claims, sealed: true },
        });
        // The renewal reports to the offer's endpoint and keeps it for
        // issuance.
        expect(renewal.webhookEndpointId).toBe("chained-renewals");
        expect(await sidesOfEndpoint()).toEqual(["issuance"]);
        // Its claims go a minute after the one-hour access token expired.
        const claimsExpireAt = renewal.claimsExpireAt!.getTime();
        expect(claimsExpireAt).toBeGreaterThanOrEqual(
            beforeRefresh + 3_659_000,
        );
        expect(claimsExpireAt).toBeLessThanOrEqual(Date.now() + 3_661_000);
        expect(
            (await app.get(SessionStore).getForTenant("haip", sessionId))
                .claimsExpireAt ?? null,
        ).toBeNull();
        // Rotated: the new token is sealed too, the old one is spent.
        expect(refreshed.body.refresh_token.split(".")).toHaveLength(5);
        expect(refreshed.body.refresh_token).not.toBe(refreshToken);
        await token({
            grant_type: "refresh_token",
            refresh_token: refreshToken,
        }).expect(400);
        // An endpoint that is by now one of the presentation side alone
        // does not get the events of the renewal; the token still renews.
        await endpoints.update(
            { id: "chained-renewals" },
            { sides: ["presentation"] },
        );
        const again = await token({
            grant_type: "refresh_token",
            refresh_token: refreshed.body.refresh_token,
        }).expect(200);
        const withoutEndpoint = await app
            .get(SessionStore)
            .getForTenant(
                "haip",
                decodeJwt(again.body.access_token).issuer_state as string,
            );
        expect(withoutEndpoint.webhookEndpointId ?? null).toBeNull();
        expect(
            withoutEndpoint.credentialPayload?.webhookEndpointId ?? null,
        ).toBeNull();
        expect(await sidesOfEndpoint()).toEqual(["presentation"]);

        // Once the configuration requires approval, the grant is refused
        // without spending the token; it renews again once approval is gone.
        const setApproval = (approval: object | null) =>
            request(app.getHttpServer())
                .patch("/issuer/credentials/pid-no-key")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({ approval })
                .expect(200);
        await setApproval({});
        try {
            const refused = await token({
                grant_type: "refresh_token",
                refresh_token: again.body.refresh_token,
            }).expect(400);
            expect(refused.body).toMatchObject({
                error: "invalid_grant",
                error_description:
                    "A credential configuration of this refresh_token requires approval",
            });
        } finally {
            await setApproval(null);
        }

        // The renewal belongs to the grant: stopping it through the renewal
        // session refuses the latest refresh token.
        expect(renewal.refreshGrantId).toBe(chained?.id);
        await request(app.getHttpServer())
            .post(`/session/${renewalId}/revoke-refresh`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(204);
        const stopped = await token({
            grant_type: "refresh_token",
            refresh_token: again.body.refresh_token,
        }).expect(400);
        expect(stopped.body.error).toBe("invalid_grant");
    });

    test("token endpoint validates PKCE code verifier", async () => {
        setupUpstreamOidcMocks();
        mockUpstreamTokenResponse({ sub: "pkce-test-user" });
        await configureChainedAs();

        // Get a valid code through the flow (without issuer_state)
        const parResponse = await request(app.getHttpServer())
            .post("/issuers/haip/chained-as/par")
            .trustLocalhost()
            .send({
                response_type: "code",
                client_id: "test-wallet",
                redirect_uri: "http://wallet.example.com/callback",
                code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                code_challenge_method: "S256",
                scope: "pid",
            })
            .expect(201);

        const authorizeResponse = await request(app.getHttpServer())
            .get("/issuers/haip/chained-as/authorize")
            .query({
                client_id: "test-wallet",
                request_uri: parResponse.body.request_uri,
            })
            .trustLocalhost()
            .redirects(0)
            .expect(302);

        const upstreamUrl = new URL(authorizeResponse.headers.location);
        const upstreamState = upstreamUrl.searchParams.get("state")!;

        const callbackResponse = await request(app.getHttpServer())
            .get("/issuers/haip/chained-as/callback")
            .query({
                code: "upstream-auth-code",
                state: upstreamState,
            })
            .trustLocalhost()
            .redirects(0)
            .expect(302);

        const walletRedirectUrl = new URL(callbackResponse.headers.location);
        const authorizationCode = walletRedirectUrl.searchParams.get("code")!;

        // Try to exchange with wrong code verifier
        const tokenResponse = await request(app.getHttpServer())
            .post("/issuers/haip/chained-as/token")
            .trustLocalhost()
            .send({
                grant_type: "authorization_code",
                code: authorizationCode,
                redirect_uri: "http://wallet.example.com/callback",
                code_verifier: "wrong-code-verifier",
            })
            .expect(400);

        // RFC 7636 Section 4.6: a failed verification is an invalid grant.
        expect(tokenResponse.body).toMatchObject({
            error: "invalid_grant",
            error_description: "Invalid code_verifier",
        });
    });

    test("callback handles upstream errors gracefully", async () => {
        setupUpstreamOidcMocks();
        await configureChainedAs();

        // Submit PAR (without issuer_state)
        const parResponse = await request(app.getHttpServer())
            .post("/issuers/haip/chained-as/par")
            .trustLocalhost()
            .send({
                response_type: "code",
                client_id: "test-wallet",
                redirect_uri: "http://wallet.example.com/callback",
                code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                code_challenge_method: "S256",
                scope: "pid",
                state: "wallet-state-error",
            })
            .expect(201);

        // Get authorize redirect to extract upstream state
        const authorizeResponse = await request(app.getHttpServer())
            .get("/issuers/haip/chained-as/authorize")
            .query({
                client_id: "test-wallet",
                request_uri: parResponse.body.request_uri,
            })
            .trustLocalhost()
            .redirects(0)
            .expect(302);

        const upstreamUrl = new URL(authorizeResponse.headers.location);
        const upstreamState = upstreamUrl.searchParams.get("state")!;

        // Simulate upstream error callback
        const callbackResponse = await request(app.getHttpServer())
            .get("/issuers/haip/chained-as/callback")
            .query({
                error: "access_denied",
                error_description: "User denied access",
                state: upstreamState,
            })
            .trustLocalhost()
            .redirects(0)
            .expect(302);

        // Should redirect back to wallet with error
        const walletRedirectUrl = new URL(callbackResponse.headers.location);
        expect(walletRedirectUrl.origin).toBe("http://wallet.example.com");
        expect(walletRedirectUrl.searchParams.get("error")).toBe(
            "access_denied",
        );
        expect(walletRedirectUrl.searchParams.get("error_description")).toBe(
            "User denied access",
        );
        expect(walletRedirectUrl.searchParams.get("state")).toBe(
            "wallet-state-error",
        );
    });

    test.each([
        {
            type: "chained" as const,
            path: "/issuers/haip/chained-as",
        },
        {
            type: "oid4vp" as const,
            path: "/issuers/haip/authorization-servers/vp-as",
        },
    ])(
        "$type authorization server answers a rejected wallet attestation with invalid_client",
        async ({ type, path }) => {
            setupUpstreamOidcMocks();
            // An earlier test may have created it; a create refuses a taken ID.
            const stored = await request(app.getHttpServer())
                .get("/verifier/config/pid-no-hook")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`);
            expect([200, 404]).toContain(stored.status);
            if (type === "oid4vp" && stored.status === 404) {
                await request(app.getHttpServer())
                    .post("/verifier/config")
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .send(
                        readConfig<PresentationConfigCreateDto>(
                            join(
                                resolve(__dirname + "/../fixtures"),
                                "haip/presentation/pid-no-hook.json",
                            ),
                        ),
                    )
                    .expect(201);
            }
            const server =
                type === "chained"
                    ? {
                          id: "chained-auth",
                          type: "chained",
                          enabled: true,
                          upstream: {
                              issuer: UPSTREAM_ISSUER,
                              clientId: UPSTREAM_CLIENT_ID,
                              clientSecret: UPSTREAM_CLIENT_SECRET,
                              scopes: ["openid"],
                          },
                          token: { lifetimeSeconds: 3600 },
                          requireDPoP: false,
                          walletInitiatedRedirectUris: [
                              "http://wallet.example.com/callback",
                          ],
                      }
                    : {
                          id: "vp-as",
                          type: "oid4vp",
                          presentationConfigId: "pid-no-hook",
                          token: { lifetimeSeconds: 3600 },
                          requireDPoP: false,
                          walletInitiatedRedirectUris: [
                              "http://wallet.example.com/callback",
                          ],
                      };
            const currentConfig = await request(app.getHttpServer())
                .get("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            const saveServer = (walletAttestationRequired?: boolean) =>
                request(app.getHttpServer())
                    .post("/issuer/config")
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .send({
                        ...currentConfig.body,
                        authorizationServers: [
                            { ...server, walletAttestationRequired },
                        ],
                    })
                    .expect(201);
            await saveServer(true);

            // RFC 6749 Section 5.2: an OAuth error, without the reason.
            const expected = {
                error: "invalid_client",
                error_description: "Client attestation validation failed",
            };
            try {
                const par = await request(app.getHttpServer())
                    .post(`${path}/par`)
                    .trustLocalhost()
                    .send({
                        response_type: "code",
                        client_id: "test-wallet",
                        redirect_uri: "http://wallet.example.com/callback",
                        code_challenge:
                            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                        code_challenge_method: "S256",
                    })
                    .expect(400);
                expect(par.body).toMatchObject(expected);

                // A request failing both checks gets the attestation error:
                // the attestation is checked before the DPoP proof.
                const parWithBadDpop = await request(app.getHttpServer())
                    .post(`${path}/par`)
                    .trustLocalhost()
                    .set("DPoP", "not-a-dpop-proof")
                    .send({
                        response_type: "code",
                        client_id: "test-wallet",
                        redirect_uri: "http://wallet.example.com/callback",
                        code_challenge:
                            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                        code_challenge_method: "S256",
                    })
                    .expect(400);
                expect(parWithBadDpop.body).toMatchObject(expected);

                const token = await request(app.getHttpServer())
                    .post(`${path}/token`)
                    .trustLocalhost()
                    .send({
                        grant_type: "authorization_code",
                        code: "unknown-code",
                        redirect_uri: "http://wallet.example.com/callback",
                        code_verifier:
                            "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
                    })
                    .expect(401);
                expect(token.body).toMatchObject(expected);
            } finally {
                // Later tests copy the current config; leave no server behind
                // that requires an attestation.
                await saveServer(undefined);
            }
        },
    );

    describe("DPoP", () => {
        const parUrl = () => `${publicUrl}/issuers/haip/chained-as/par`;
        const tokenUrl = () => `${publicUrl}/issuers/haip/chained-as/token`;

        const par = (dpop?: string) => {
            const req = request(app.getHttpServer())
                .post("/issuers/haip/chained-as/par")
                .trustLocalhost();
            if (dpop) req.set("DPoP", dpop);
            return req.send({
                response_type: "code",
                client_id: "test-wallet",
                redirect_uri: "http://wallet.example.com/callback",
                code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                code_challenge_method: "S256",
                scope: "pid",
            });
        };

        /** PAR, authorization and upstream callback; returns the wallet's code. */
        async function authorizationCode(parDpop?: string): Promise<string> {
            const parResponse = await par(parDpop).expect(201);
            const authorizeResponse = await request(app.getHttpServer())
                .get("/issuers/haip/chained-as/authorize")
                .query({
                    client_id: "test-wallet",
                    request_uri: parResponse.body.request_uri,
                })
                .trustLocalhost()
                .redirects(0)
                .expect(302);
            const callbackResponse = await request(app.getHttpServer())
                .get("/issuers/haip/chained-as/callback")
                .query({
                    code: "upstream-auth-code",
                    state: new URL(
                        authorizeResponse.headers.location,
                    ).searchParams.get("state"),
                })
                .trustLocalhost()
                .redirects(0)
                .expect(302);
            return new URL(callbackResponse.headers.location).searchParams.get(
                "code",
            )!;
        }

        const token = (body: Record<string, string>, dpop?: string) => {
            const req = request(app.getHttpServer())
                .post("/issuers/haip/chained-as/token")
                .trustLocalhost();
            if (dpop) req.set("DPoP", dpop);
            return req.send(body);
        };

        const codeGrant = (code: string) => ({
            grant_type: "authorization_code",
            code,
            redirect_uri: "http://wallet.example.com/callback",
            code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
        });

        beforeEach(async () => {
            setupUpstreamOidcMocks();
            mockUpstreamTokenResponse({ sub: "dpop-user" });
            await configureChainedAs(true);
        });

        test("binds the access and refresh token to the verified DPoP key", async () => {
            const key = await holderKey();
            const code = await authorizationCode(
                await dpopProof(key, parUrl()),
            );

            const tokenResponse = await token(
                codeGrant(code),
                await dpopProof(key, tokenUrl()),
            ).expect(200);
            expect(tokenResponse.body.token_type).toBe("DPoP");
            expect(decodeJwt(tokenResponse.body.access_token).cnf).toEqual({
                jkt: await calculateJwkThumbprint(key.publicJwk, "sha256"),
            });

            const refreshGrant = {
                grant_type: "refresh_token",
                refresh_token: tokenResponse.body.refresh_token,
            };
            const withoutProof = await token(refreshGrant).expect(400);
            expect(withoutProof.body.error).toBe("invalid_dpop_proof");
            const otherKey = await token(
                refreshGrant,
                await dpopProof(await holderKey(), tokenUrl()),
            ).expect(400);
            expect(otherKey.body.error).toBe("invalid_dpop_proof");

            const refreshed = await token(
                refreshGrant,
                await dpopProof(key, tokenUrl()),
            ).expect(200);
            expect(refreshed.body.token_type).toBe("DPoP");
        });

        test.each<[string, (key: HolderKey) => Promise<string>]>([
            [
                "a forged signature",
                async (key) =>
                    craftedDpopProof(key, parUrl(), {
                        signingKey: (await holderKey()).privateKey,
                    }),
            ],
            [
                "the wrong htm",
                (key) =>
                    craftedDpopProof(key, parUrl(), {
                        payload: { htm: "GET" },
                    }),
            ],
            ["the wrong htu", (key) => craftedDpopProof(key, tokenUrl())],
            [
                "a stale iat",
                (key) =>
                    craftedDpopProof(key, parUrl(), {
                        payload: { iat: Math.floor(Date.now() / 1000) - 3600 },
                    }),
            ],
            [
                "no signature",
                async (key) => {
                    const [, payload] = (
                        await craftedDpopProof(key, parUrl())
                    ).split(".");
                    const header = Buffer.from(
                        JSON.stringify({
                            alg: "none",
                            typ: "dpop+jwt",
                            jwk: key.publicJwk,
                        }),
                    ).toString("base64url");
                    return `${header}.${payload}.`;
                },
            ],
            ["a malformed value", async () => "not-a-dpop-proof"],
        ])("rejects a PAR DPoP proof with %s", async (_, createProof) => {
            const response = await par(
                await createProof(await holderKey()),
            ).expect(400);
            expect(response.body.error).toBe("invalid_dpop_proof");
        });

        test("rejects a replayed PAR DPoP proof", async () => {
            const proof = await dpopProof(await holderKey(), parUrl());
            await par(proof).expect(201);

            const replay = await par(proof).expect(400);
            expect(replay.body.error).toBe("invalid_dpop_proof");
        });

        test("requires a DPoP proof with the PAR-bound key at the token endpoint", async () => {
            const key = await holderKey();
            const code = await authorizationCode(
                await dpopProof(key, parUrl()),
            );

            const withoutProof = await token(codeGrant(code)).expect(400);
            expect(withoutProof.body.error).toBe("invalid_dpop_proof");
            const otherKey = await token(
                codeGrant(code),
                await dpopProof(await holderKey(), tokenUrl()),
            ).expect(400);
            expect(otherKey.body.error).toBe("invalid_dpop_proof");

            await token(codeGrant(code), await dpopProof(key, tokenUrl()))
                .expect(200)
                .expect(({ body }) => expect(body.token_type).toBe("DPoP"));
        });

        test("never issues a DPoP token for an invalid proof", async () => {
            const forged = await craftedDpopProof(
                await holderKey(),
                tokenUrl(),
                { signingKey: (await holderKey()).privateKey },
            );

            const response = await token(
                codeGrant(await authorizationCode()),
                forged,
            ).expect(400);
            expect(response.body.error).toBe("invalid_dpop_proof");
        });

        test("rejects a replayed DPoP proof at the token endpoint", async () => {
            const proof = await dpopProof(await holderKey(), tokenUrl());
            await token(codeGrant(await authorizationCode()), proof).expect(
                200,
            );

            const replay = await token(
                codeGrant(await authorizationCode()),
                proof,
            ).expect(400);
            expect(replay.body.error).toBe("invalid_dpop_proof");
        });
    });
});
