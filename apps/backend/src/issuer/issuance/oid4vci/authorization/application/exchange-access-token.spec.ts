import { randomBytes } from "node:crypto";
import {
    clientCredentialsGrantIdentifier,
    type GenerateRandomCallback,
    Oauth2AuthorizationServer,
    preAuthorizedCodeGrantIdentifier,
    refreshTokenGrantIdentifier,
} from "@openid4vc/oauth2";
import { base64url } from "@owf/identity-common";
import { type Jwk, type SignJwsCallback } from "@owf/jose";
import {
    decodeProtectedHeader,
    exportJWK,
    generateKeyPair,
    jwtVerify,
} from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionData } from "../../../../../session/domain/session-data.js";
import type { Oid4vciSettings } from "../../oid4vci-settings.js";
import {
    hashAuthorizationCode,
    hashRefreshToken,
} from "../domain/token-grant-rules.js";
import { ExchangeAccessToken } from "./exchange-access-token.js";

const NOW = new Date("2026-06-01T00:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const ISSUER = "https://issuer.example/issuers/tenant-1";

const preAuthorizedCodeRequest = {
    grant: {
        grantType: preAuthorizedCodeGrantIdentifier,
        preAuthorizedCode: "code",
    },
    accessTokenRequest: {
        grant_type: preAuthorizedCodeGrantIdentifier,
        "pre-authorized_code": "code",
    },
};

const refreshTokenRequest = {
    grant: { grantType: refreshTokenGrantIdentifier, refreshToken: "refresh" },
    accessTokenRequest: {
        grant_type: refreshTokenGrantIdentifier,
        refresh_token: "refresh",
    },
};

function issuanceSession(overrides: Partial<SessionData> = {}): SessionData {
    return {
        id: "session-1",
        tenantId: "tenant-1",
        createdAt: new Date(NOW.getTime() - DAY_MS),
        authorization_code: hashAuthorizationCode("code"),
        credentialPayload: { flow: "pre_authorized_code" },
        ...overrides,
    } as SessionData;
}

/** Built-in token endpoint with fake ports. */
function exchange(
    issuanceConfig: Record<string, unknown>,
    parsed: object,
    session: SessionData,
    options: {
        publicJwk?: Jwk;
        createAccessTokenResponse?: Oauth2AuthorizationServer["createAccessTokenResponse"];
        verifyClientAttestation?: () => Promise<void>;
        disabled?: string[];
    } = {},
) {
    const server = {
        parseAccessTokenRequest: vi.fn().mockReturnValue(parsed),
        verifyPreAuthorizedCodeAccessTokenRequest: vi
            .fn()
            .mockResolvedValue({}),
        verifyRefreshTokenAccessTokenRequest: vi.fn().mockResolvedValue({}),
        createAccessTokenResponse: vi.fn(
            options.createAccessTokenResponse ??
                (async (options) => ({
                    access_token: "access-token",
                    token_type: "Bearer",
                    expires_in: options.expiresInSeconds,
                    ...(options.refreshToken
                        ? { refresh_token: "new-refresh" }
                        : {}),
                })),
        ),
    };
    const sessions = {
        getByAuthorizationCode: vi.fn().mockResolvedValue(session),
        getByRefreshToken: vi.fn().mockResolvedValue(session),
        updateForTenant: vi.fn(),
        updateIfUnconsumed: vi.fn().mockResolvedValue(true),
    };
    const signingKeys = {
        resolve: vi.fn(async (_tenantId: string, keyId?: string) => ({
            keyId: keyId ?? "authorization-server",
            publicJwk:
                options.publicJwk ?? ({ kty: "EC", crv: "P-256" } as Jwk),
        })),
    };
    const servers = {
        forTenant: vi.fn(() => server as unknown as Oauth2AuthorizationServer),
    };
    const events = {
        record: vi.fn(async () => undefined),
        recordQuietly: vi.fn(async () => undefined),
        keyedDigest: vi.fn(async () => ""),
    };
    const useCase = new ExchangeAccessToken(
        servers,
        sessions as any,
        { execute: vi.fn() },
        {
            issuanceConfiguration: vi.fn().mockResolvedValue(issuanceConfig),
            statusListAggregationEnabled: vi.fn().mockResolvedValue(false),
            sessionTtlSeconds: vi.fn().mockResolvedValue(3600),
        } as any,
        {
            execute: vi.fn().mockResolvedValue({
                issuer: ISSUER,
                dpop_signing_alg_values_supported: ["ES256"],
            }),
        },
        {
            verify: vi.fn(
                options.verifyClientAttestation ?? (async () => undefined),
            ),
        },
        signingKeys,
        { publicUrl: "https://issuer.example" } as Oid4vciSettings,
        { register: vi.fn().mockResolvedValue(true) },
        events,
        {
            disabledAmong: vi.fn(async (_tenantId, ids: readonly string[]) =>
                ids.filter((id) => options.disabled?.includes(id)),
            ),
        },
    );
    const execute = () =>
        useCase.execute({
            tenantId: "tenant-1",
            body: {},
            request: {
                url: `${ISSUER}/authorize/token`,
                method: "POST",
                headers: new Headers(),
            },
        });
    return { execute, server, servers, sessions, signingKeys, events };
}

describe("ExchangeAccessToken", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("issues five minute access tokens with the authorization server key chain and a 30 day refresh token", async () => {
        const { execute, server, sessions, signingKeys } = exchange(
            { authorizationServers: [{ type: "built-in", id: "built-in" }] },
            preAuthorizedCodeRequest,
            issuanceSession(),
        );

        await execute();

        expect(
            server.verifyPreAuthorizedCodeAccessTokenRequest.mock.calls[0][0]
                .dpop.required,
        ).toBe(false);
        expect(signingKeys.resolve).toHaveBeenCalledWith("tenant-1", undefined);
        expect(server.createAccessTokenResponse).toHaveBeenCalledWith(
            expect.objectContaining({
                expiresInSeconds: 300,
                refreshToken: true,
                signer: expect.objectContaining({
                    kid: "authorization-server",
                }),
            }),
        );
        expect(sessions.updateIfUnconsumed).toHaveBeenCalledWith(
            "tenant-1",
            "session-1",
            expect.objectContaining({
                refresh_token: hashRefreshToken("new-refresh"),
                refresh_token_expires_at: new Date(NOW.getTime() + 30 * DAY_MS),
            }),
        );
    });

    it("honors the token settings and requireDPoP of the built-in server", async () => {
        const { execute, server, signingKeys } = exchange(
            {
                authorizationServers: [
                    {
                        type: "built-in",
                        id: "built-in",
                        token: {
                            lifetimeSeconds: 900,
                            signingKeyId: "as-key",
                            refreshTokenEnabled: false,
                        },
                        requireDPoP: true,
                    },
                ],
            },
            preAuthorizedCodeRequest,
            issuanceSession(),
        );

        await execute();

        expect(
            server.verifyPreAuthorizedCodeAccessTokenRequest.mock.calls[0][0]
                .dpop.required,
        ).toBe(true);
        expect(signingKeys.resolve).toHaveBeenCalledWith("tenant-1", "as-key");
        expect(server.createAccessTokenResponse).toHaveBeenCalledWith(
            expect.objectContaining({
                expiresInSeconds: 900,
                refreshToken: false,
                signer: expect.objectContaining({ kid: "as-key" }),
            }),
        );
    });

    it("names the published kid in the header and signs it with the key chain", async () => {
        const { execute, server, servers } = exchange(
            { authorizationServers: [{ type: "built-in", id: "built-in" }] },
            preAuthorizedCodeRequest,
            issuanceSession(),
            { publicJwk: { kty: "EC", crv: "P-256", kid: "published" } as Jwk },
        );

        await execute();

        expect(server.createAccessTokenResponse).toHaveBeenCalledWith(
            expect.objectContaining({
                signer: { method: "custom", alg: "ES256", kid: "published" },
            }),
        );
        expect(servers.forTenant).toHaveBeenCalledWith(
            "tenant-1",
            "session-1",
            { published: "authorization-server" },
        );
    });

    it("signs the access token with ES384 when the signing key is on P-384", async () => {
        const { publicKey, privateKey } = await generateKeyPair("ES384");
        const publicJwk = (await exportJWK(publicKey)) as Jwk;
        // A real library server whose JWT signer uses the P-384 private key,
        // so the asserted header is the one the library writes from `signer`.
        const signJws: SignJwsCallback = async (
            _signer,
            { signingInputBytes },
        ) => ({
            signature: base64url.encode(
                new Uint8Array(
                    await crypto.subtle.sign(
                        { name: "ECDSA", hash: "SHA-384" },
                        privateKey as CryptoKey,
                        signingInputBytes,
                    ),
                ),
            ),
            signerJwk: publicJwk,
        });
        const generateRandom: GenerateRandomCallback = (length) =>
            randomBytes(length);
        const library = new Oauth2AuthorizationServer({
            // Only the callbacks createAccessTokenResponse calls.
            callbacks: { signJws, generateRandom } as never,
        });
        const { execute, server } = exchange(
            { authorizationServers: [{ type: "built-in", id: "built-in" }] },
            preAuthorizedCodeRequest,
            issuanceSession(),
            {
                publicJwk,
                createAccessTokenResponse: (options) =>
                    library.createAccessTokenResponse(options),
            },
        );

        await execute();

        expect(server.createAccessTokenResponse).toHaveBeenCalledWith(
            expect.objectContaining({
                signer: expect.objectContaining({
                    method: "custom",
                    alg: "ES384",
                }),
            }),
        );
        const { access_token } =
            await server.createAccessTokenResponse.mock.results[0].value;
        expect(decodeProtectedHeader(access_token).alg).toBe("ES384");
        await expect(
            jwtVerify(access_token, publicKey, { currentDate: NOW }),
        ).resolves.toBeDefined();
    });

    // The description reaches the wallet; the server-side reason only the log.
    it("answers a rejected attestation with its message and logs the reason it keeps as cause", async () => {
        const reason =
            "Failed to fetch trust list from http://eudiplo-internal:3000/issuers/tenant-1/trust-list/w: connect ECONNREFUSED";
        const { execute } = exchange(
            { authorizationServers: [{ type: "built-in", id: "built-in" }] },
            preAuthorizedCodeRequest,
            issuanceSession(),
            {
                verifyClientAttestation: () =>
                    Promise.reject(
                        new Error(
                            "Wallet provider trust lists could not be loaded",
                            { cause: new Error(reason) },
                        ),
                    ),
            },
        );

        await expect(execute()).rejects.toMatchObject({
            code: "invalid_client",
            description: "Wallet provider trust lists could not be loaded",
            clientAuthenticationFailed: true,
            logDetail: `Client attestation validation failed for the token endpoint of tenant tenant-1: Wallet provider trust lists could not be loaded: ${reason}`,
        });
    });

    it("refuses grants it does not serve, such as client_credentials with a stolen authorization code", async () => {
        const { execute, server, sessions } = exchange(
            {},
            {
                grant: { grantType: clientCredentialsGrantIdentifier },
                accessTokenRequest: {
                    grant_type: clientCredentialsGrantIdentifier,
                    code: "code",
                },
            },
            issuanceSession({
                credentialPayload: { flow: "authorization_code" },
            } as Partial<SessionData>),
        );

        await expect(execute()).rejects.toMatchObject({
            code: "unsupported_grant_type",
        });
        expect(sessions.getByAuthorizationCode).not.toHaveBeenCalled();
        expect(sessions.updateIfUnconsumed).not.toHaveBeenCalled();
        expect(server.createAccessTokenResponse).not.toHaveBeenCalled();
    });

    it("rejects refresh grants when refresh tokens are disabled", async () => {
        const { execute, server } = exchange(
            {
                authorizationServers: [
                    {
                        type: "built-in",
                        id: "built-in",
                        token: { refreshTokenEnabled: false },
                    },
                ],
            },
            refreshTokenRequest,
            issuanceSession({ consumed: true, refresh_token: "refresh" }),
        );

        await expect(execute()).rejects.toMatchObject({
            code: "unsupported_grant_type",
        });
        expect(
            server.verifyRefreshTokenAccessTokenRequest,
        ).not.toHaveBeenCalled();
    });

    it("refuses a refresh token of a session that includes a disabled credential configuration", async () => {
        const { execute, server, events } = exchange(
            { authorizationServers: [{ type: "built-in", id: "built-in" }] },
            refreshTokenRequest,
            issuanceSession({
                consumed: true,
                refresh_token: hashRefreshToken("refresh"),
                credentialConfigurationIds: ["pid", "mdl"],
            }),
            { disabled: ["pid"] },
        );

        await expect(execute()).rejects.toMatchObject({
            code: "invalid_grant",
            description:
                "The refresh_token cannot be used: credential configuration 'pid' is disabled",
        });
        // Refused only after the grant was verified, before any token.
        expect(server.verifyRefreshTokenAccessTokenRequest).toHaveBeenCalled();
        expect(server.createAccessTokenResponse).not.toHaveBeenCalled();
        expect(events.recordQuietly).toHaveBeenCalledWith(
            expect.objectContaining({
                type: "issuance.rejected",
                details: { endpoint: "token", error: "invalid_grant" },
            }),
        );
    });

    it("refuses a code whose authorization_details, chosen by the wallet, name a disabled configuration", async () => {
        const { execute } = exchange(
            { authorizationServers: [{ type: "built-in", id: "built-in" }] },
            preAuthorizedCodeRequest,
            issuanceSession({
                auth_queries: {
                    authorization_details: [
                        {
                            type: "openid_credential",
                            credential_configuration_id: "mdl",
                        },
                    ],
                },
            } as never),
            { disabled: ["mdl"] },
        );

        await expect(execute()).rejects.toMatchObject({
            code: "invalid_grant",
        });
    });

    it("refuses a grant whose authorization request named none of the offer's configurations", async () => {
        for (const [grant, overrides] of [
            [preAuthorizedCodeRequest, {}],
            [
                refreshTokenRequest,
                {
                    consumed: true,
                    refresh_token: hashRefreshToken("refresh"),
                },
            ],
        ] as const) {
            const { execute, server } = exchange(
                {
                    authorizationServers: [
                        { type: "built-in", id: "built-in" },
                    ],
                },
                grant,
                issuanceSession({
                    ...overrides,
                    credentialConfigurationIds: ["pid"],
                    auth_queries: {
                        authorization_details: [
                            {
                                type: "openid_credential",
                                credential_configuration_id: "mdl",
                            },
                        ],
                    },
                } as never),
            );

            await expect(execute()).rejects.toMatchObject({
                code: "invalid_grant",
            });
            expect(server.createAccessTokenResponse).not.toHaveBeenCalled();
        }
    });

    it("refuses to redeem an offer whose configuration was disabled after it was created", async () => {
        const { execute, server } = exchange(
            { authorizationServers: [{ type: "built-in", id: "built-in" }] },
            preAuthorizedCodeRequest,
            issuanceSession({ credentialConfigurationIds: ["pid"] }),
            { disabled: ["pid"] },
        );

        await expect(execute()).rejects.toMatchObject({
            code: "invalid_grant",
            description:
                "The authorization grant cannot be used: credential configuration 'pid' is disabled",
        });
        expect(server.createAccessTokenResponse).not.toHaveBeenCalled();
    });

    it("finds the session by the refresh token hash and verifies the presented token", async () => {
        const session = issuanceSession({
            consumed: true,
            refresh_token: hashRefreshToken("refresh"),
        });
        const { execute, server, sessions } = exchange(
            { authorizationServers: [{ type: "built-in", id: "built-in" }] },
            refreshTokenRequest,
            session,
        );

        await execute();

        expect(sessions.getByRefreshToken).toHaveBeenCalledWith(
            "tenant-1",
            hashRefreshToken("refresh"),
        );
        expect(
            server.verifyRefreshTokenAccessTokenRequest.mock.calls[0][0]
                .expectedRefreshToken,
        ).toBe("refresh");
    });

    it("enforces an expiry for refresh tokens stored without one", async () => {
        const session = issuanceSession({
            consumed: true,
            refresh_token: hashRefreshToken("refresh"),
        });
        const { execute, server } = exchange(
            { authorizationServers: [{ type: "built-in", id: "built-in" }] },
            refreshTokenRequest,
            session,
        );

        await execute();

        expect(
            server.verifyRefreshTokenAccessTokenRequest.mock.calls[0][0]
                .refreshTokenExpiresAt,
        ).toEqual(new Date(session.createdAt.getTime() + 30 * DAY_MS));
    });

    describe("event register", () => {
        it("records the issued token", async () => {
            const { execute, events } = exchange(
                {
                    authorizationServers: [
                        { type: "built-in", id: "built-in" },
                    ],
                },
                preAuthorizedCodeRequest,
                issuanceSession(),
            );
            await execute();
            expect(events.recordQuietly).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    tenantId: "tenant-1",
                    type: "token.issued",
                    details: expect.objectContaining({ dpopBound: false }),
                }),
            );
        });

        it("records a rejected client attestation and the rejection", async () => {
            const { execute, events } = exchange(
                {
                    authorizationServers: [
                        { type: "built-in", id: "built-in" },
                    ],
                },
                preAuthorizedCodeRequest,
                issuanceSession(),
                {
                    verifyClientAttestation: () =>
                        Promise.reject(new Error("Attestation expired")),
                },
            );
            await expect(execute()).rejects.toMatchObject({
                code: "invalid_client",
            });
            expect(
                events.recordQuietly.mock.calls.map(
                    ([input]) => (input as { type: string }).type,
                ),
            ).toEqual(["wallet_attestation.checked", "issuance.rejected"]);
            expect(events.recordQuietly).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    outcome: "failure",
                    reason: "Attestation expired",
                    details: { endpoint: "token", error: "invalid_client" },
                }),
            );
        });

        it("records nothing for a replayed, already used offer", async () => {
            const { execute, events } = exchange(
                {
                    authorizationServers: [
                        { type: "built-in", id: "built-in" },
                    ],
                },
                preAuthorizedCodeRequest,
                issuanceSession({ consumed: true }),
            );
            await expect(execute()).rejects.toMatchObject({
                code: "invalid_grant",
            });
            expect(events.recordQuietly).not.toHaveBeenCalled();
            expect(events.record).not.toHaveBeenCalled();
        });
    });
});
