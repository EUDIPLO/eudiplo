import { randomBytes } from "node:crypto";
import {
    clientCredentialsGrantIdentifier,
    type GenerateRandomCallback,
    Oauth2AuthorizationServer,
    Oauth2ServerErrorResponseError,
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
    UnsecuredJWT,
} from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionData } from "../../../../../session/domain/session-data.js";
import type { Oid4vciSettings } from "../../oid4vci-settings.js";
import { JoseRefreshTokenSealer } from "../adapters/jose-refresh-token-sealer.js";
import {
    hashTokenId,
    type SealedRefreshGrant,
} from "../domain/sealed-refresh-grant.js";
import {
    hashAuthorizationCode,
    hashRefreshToken,
} from "../domain/token-grant-rules.js";
import {
    ExchangeAccessToken,
    type SealedRefreshTokens,
} from "./exchange-access-token.js";
import type { SealedClaims } from "./sealed-refresh-claims.js";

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
        credentialConfigurationIds: ["pid"],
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
        sealed?: SealedRefreshTokens;
        /** Enabled configurations with their scopes. */
        scopes?: { id: string; scope: string }[];
        /** The `tx_code` attempt the request takes. */
        txCodeAttempt?: { attempts: number; last: boolean };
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
    const txCodeLockouts = { locked: vi.fn() };
    const useCase = new ExchangeAccessToken(
        servers,
        sessions as any,
        {
            reserve: vi.fn(async () => options.txCodeAttempt),
            release: vi.fn(async () => undefined),
        },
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
        {
            boundAmong: vi.fn(async () => []),
            unknownAmong: vi.fn().mockResolvedValue([]),
            scopes: vi.fn().mockResolvedValue(options.scopes ?? []),
            withInteractiveSteps: vi.fn().mockResolvedValue([]),
        },
        { publicUrl: "https://issuer.example" } as Oid4vciSettings,
        { register: vi.fn().mockResolvedValue(true) },
        events,
        {
            disabledAmong: vi.fn(async (_tenantId, ids: readonly string[]) =>
                ids.filter((id) => options.disabled?.includes(id)),
            ),
        },
        options.sealed,
        txCodeLockouts,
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
    return {
        execute,
        server,
        servers,
        sessions,
        signingKeys,
        events,
        txCodeLockouts,
    };
}

describe("ExchangeAccessToken", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it.each([
        ["the last attempt with a wrong code", true, "0000", 1],
        ["an earlier attempt with a wrong code", false, "0000", 0],
        ["the last attempt with the right code", true, "1234", 0],
    ])(
        "reports a tx_code lockout for %s",
        async (_case, last, txCode, times) => {
            const { execute, server, txCodeLockouts } = exchange(
                {
                    authorizationServers: [
                        { type: "built-in", id: "built-in" },
                    ],
                },
                {
                    ...preAuthorizedCodeRequest,
                    grant: { ...preAuthorizedCodeRequest.grant, txCode },
                },
                issuanceSession({
                    credentialPayload: {
                        flow: "pre_authorized_code",
                        tx_code: "1234",
                    } as SessionData["credentialPayload"],
                }),
                { txCodeAttempt: { attempts: last ? 5 : 1, last } },
            );
            // With the right code, the request fails for another reason.
            server.verifyPreAuthorizedCodeAccessTokenRequest.mockRejectedValue({
                errorResponse: { error: "invalid_grant" },
            });

            await expect(execute()).rejects.toMatchObject({
                code: "invalid_grant",
            });

            expect(txCodeLockouts.locked).toHaveBeenCalledTimes(times);
            if (times)
                expect(txCodeLockouts.locked).toHaveBeenCalledWith("tenant-1");
        },
    );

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

    it("logs client attestation headers it cannot parse like a rejected attestation", async () => {
        const { execute, server } = exchange(
            {},
            preAuthorizedCodeRequest,
            issuanceSession(),
        );
        server.parseAccessTokenRequest.mockImplementation(() => {
            throw new Oauth2ServerErrorResponseError({
                error: "invalid_client",
                error_description: "Malformed attestation header",
            });
        });

        await expect(execute()).rejects.toMatchObject({
            code: "invalid_client",
            description: "Malformed attestation header",
            clientAuthenticationFailed: true,
            logDetail:
                "Client attestation validation failed for the token endpoint of tenant tenant-1: Malformed attestation header",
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

    it.each([
        ["disabled", { type: "built-in", id: "built-in", enabled: false }],
        ["not configured", { type: "oid4vp", id: "vp" }],
    ])(
        "serves no grant when the built-in server is %s",
        async (_label, entry) => {
            const { execute, server } = exchange(
                { authorizationServers: [entry] },
                refreshTokenRequest,
                issuanceSession({ consumed: true, refresh_token: "refresh" }),
            );

            await expect(execute()).rejects.toMatchObject({
                code: "unsupported_grant_type",
                description:
                    "The built-in authorization server is not enabled for this issuer",
            });
            expect(server.createAccessTokenResponse).not.toHaveBeenCalled();
        },
    );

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

    describe("a scope request", () => {
        const config = {
            authorizationServers: [{ type: "built-in", id: "built-in" }],
        };
        const refreshable = (
            auth_queries: SessionData["auth_queries"],
            offered: string[],
        ) =>
            issuanceSession({
                consumed: true,
                refresh_token: hashRefreshToken("refresh"),
                credentialPayload: undefined,
                credentialConfigurationIds: offered,
                auth_queries,
            });
        const pidGrant = [
            {
                type: "openid_credential",
                credential_configuration_id: "pid",
                credential_identifiers: ["pid"],
            },
        ];

        it("limits the token to the stored grant and returns the granted scope", async () => {
            const { execute, server } = exchange(
                config,
                refreshTokenRequest,
                refreshable(
                    {
                        scope: "pid",
                        authorization_details: [
                            {
                                type: "openid_credential",
                                credential_configuration_id: "pid",
                                granted_by: "scope",
                            },
                        ],
                    },
                    ["pid", "mdl"],
                ),
            );
            await execute();
            expect(server.createAccessTokenResponse).toHaveBeenCalledWith(
                expect.objectContaining({
                    additionalAccessTokenPayload: {
                        authorization_details: pidGrant,
                    },
                    additionalAccessTokenResponsePayload: { scope: "pid" },
                }),
            );
        });

        it("does not return the requested scope of a session of an older version as granted", async () => {
            const { execute, server } = exchange(
                config,
                refreshTokenRequest,
                refreshable(
                    {
                        scope: "openid",
                        authorization_details: JSON.stringify([
                            {
                                type: "openid_credential",
                                credential_configuration_id: "pid",
                            },
                        ]),
                    },
                    ["pid"],
                ),
            );
            await execute();
            expect(server.createAccessTokenResponse).toHaveBeenCalledWith(
                expect.objectContaining({
                    additionalAccessTokenResponsePayload: {
                        authorization_details: pidGrant,
                    },
                }),
            );
        });

        it("resolves the scope of a wallet-initiated session of an older version", async () => {
            const scopes = [{ id: "pid", scope: "pid" }];
            const known = exchange(
                config,
                refreshTokenRequest,
                refreshable({ scope: "openid pid" }, []),
                { scopes },
            );
            await known.execute();
            expect(known.server.createAccessTokenResponse).toHaveBeenCalledWith(
                expect.objectContaining({
                    additionalAccessTokenPayload: {
                        authorization_details: pidGrant,
                    },
                }),
            );

            const unknown = exchange(
                config,
                refreshTokenRequest,
                refreshable({ scope: "openid" }, []),
                { scopes },
            );
            await expect(unknown.execute()).rejects.toMatchObject({
                code: "invalid_grant",
            });
            expect(
                unknown.server.createAccessTokenResponse,
            ).not.toHaveBeenCalled();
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
                    reason: "The client authentication was refused",
                    diagnosis: "Attestation expired",
                    details: { endpoint: "token", error: "invalid_client" },
                }),
            );
        });

        it("keeps the unverified issuer of a refused attestation out of the register", async () => {
            const { execute, events } = exchange(
                {
                    authorizationServers: [
                        { type: "built-in", id: "built-in" },
                    ],
                },
                {
                    ...preAuthorizedCodeRequest,
                    clientAttestation: {
                        clientAttestationJwt: new UnsecuredJWT({
                            iss: "https://claimed.example",
                        }).encode(),
                    },
                },
                issuanceSession(),
                {
                    verifyClientAttestation: () =>
                        Promise.reject(new Error("Not trusted")),
                },
            );
            await expect(execute()).rejects.toMatchObject({
                code: "invalid_client",
                logDetail: expect.stringContaining("claimed.example"),
            });
            const [{ diagnosis, ...stored }] = events.recordQuietly.mock
                .calls[0] as [Record<string, unknown>];
            expect(stored.details).toEqual({
                endpoint: "token",
                walletProvider: null,
            });
            expect(JSON.stringify(stored)).not.toContain("claimed.example");
            expect(diagnosis).toContain("https://claimed.example");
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

/** Sealed refresh tokens with a real sealer and fake other ports. */
function sealedPorts(
    claims: Record<string, Record<string, unknown>> | undefined,
) {
    const sealer = new JoseRefreshTokenSealer({
        name: "test",
        getKey: () => Promise.resolve(randomBytes(32)),
    });
    const grants = {
        create: vi.fn(async () => undefined),
        findActive: vi.fn(),
    };
    const resolve = {
        execute: vi.fn(
            async (): Promise<SealedClaims | undefined> =>
                claims ? { claims } : undefined,
        ),
        markedEndpoint: vi.fn(async (_tenantId: string, id?: string) =>
            id === "hook" ? id : undefined,
        ),
        requiresApproval: vi.fn(async () => false),
    };
    const statuses = {
        statuses: vi.fn(async (): Promise<number[]> => []),
        sessionStatuses: vi.fn(async (): Promise<number[]> => []),
    };
    const createSession = {
        execute: vi.fn(async (session: Partial<SessionData>) => ({
            createdAt: NOW,
            notifications: [],
            txCodeFailedAttempts: 0,
            ...session,
        })),
    };
    return {
        sealer,
        grants,
        resolve,
        createSession,
        statuses,
        ports: {
            sealer,
            grants,
            claims: resolve,
            sessions: createSession,
            statuses,
        } as unknown as SealedRefreshTokens,
    };
}

const SEALED_CONFIG = {
    authorizationServers: [
        {
            type: "built-in",
            id: "built-in",
            token: { refreshTokenClaims: "token" },
        },
    ],
};

function sealedRefreshRequest(token: string) {
    return {
        grant: { grantType: refreshTokenGrantIdentifier, refreshToken: token },
        accessTokenRequest: {
            grant_type: refreshTokenGrantIdentifier,
            refresh_token: token,
        },
    };
}

describe("ExchangeAccessToken with refreshTokenClaims token", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("seals the resolved claims into the refresh token and issues the first batch from them", async () => {
        const sealed = sealedPorts({ pid: { given_name: "Erika" } });
        sealed.resolve.execute.mockResolvedValue({
            claims: { pid: { given_name: "Erika" } },
            validUntil: { pid: "2027-06-30T12:00:00.000Z" },
        });
        const { execute, server, sessions } = exchange(
            SEALED_CONFIG,
            preAuthorizedCodeRequest,
            issuanceSession({
                credentialConfigurationIds: ["pid"],
                reference: "order-7",
            }),
            {
                sealed: sealed.ports,
                createAccessTokenResponse: async (options) => ({
                    access_token: "access-token",
                    token_type: "Bearer",
                    refresh_token: options.refreshToken as string,
                }),
            },
        );

        const response = await execute();

        const token = response.refresh_token as string;
        expect(token.split(".")).toHaveLength(5);
        const grant = (await sealed.sealer.open(
            "tenant-1",
            token,
        )) as SealedRefreshGrant;
        expect(grant).toMatchObject({
            tid: "tenant-1",
            srv: "built-in",
            cfg: ["pid"],
            ref: "order-7",
            flow: "pre_authorized_code",
            claims: { pid: { given_name: "Erika" } },
            vu: { pid: "2027-06-30T12:00:00.000Z" },
            exp: Math.floor((NOW.getTime() + 30 * DAY_MS) / 1000),
        });
        expect(sealed.grants.create).toHaveBeenCalledWith({
            id: grant.gid,
            tenantId: "tenant-1",
            tokenIdHash: hashTokenId(grant.jti),
            expiresAt: new Date(NOW.getTime() + 30 * DAY_MS),
        });
        const update = sessions.updateIfUnconsumed.mock.calls[0][2];
        // Found by opening it, so no hash is stored on the session.
        expect(update.refresh_token).toBeUndefined();
        expect(update.credentialPayload.credentialClaims).toEqual({
            pid: {
                type: "inline",
                claims: { given_name: "Erika" },
                validUntil: "2027-06-30T12:00:00.000Z",
            },
        });
        // Its credentials are checked before the grant refreshes.
        expect(update.refreshGrantId).toBe(grant.gid);
        expect(server.createAccessTokenResponse).toHaveBeenCalledTimes(1);
    });

    it("issues no refresh token when a source defers", async () => {
        const sealed = sealedPorts(undefined);
        const { execute, server } = exchange(
            SEALED_CONFIG,
            preAuthorizedCodeRequest,
            issuanceSession({ credentialConfigurationIds: ["pid"] }),
            { sealed: sealed.ports },
        );

        await execute();

        expect(server.createAccessTokenResponse).toHaveBeenCalledWith(
            expect.objectContaining({ refreshToken: false }),
        );
        expect(sealed.grants.create).not.toHaveBeenCalled();
    });

    it("seals the client the authorization request bound", async () => {
        const sealed = sealedPorts({ pid: { given_name: "Erika" } });
        const { execute } = exchange(
            SEALED_CONFIG,
            preAuthorizedCodeRequest,
            issuanceSession({
                credentialConfigurationIds: ["pid"],
                auth_queries: { client_id: "par-wallet" },
            }),
            {
                sealed: sealed.ports,
                createAccessTokenResponse: async (options) => ({
                    access_token: "access-token",
                    token_type: "Bearer",
                    refresh_token: options.refreshToken as string,
                }),
            },
        );

        const response = await execute();

        const grant = await sealed.sealer.open(
            "tenant-1",
            response.refresh_token as string,
        );
        expect(grant?.cid).toBe("par-wallet");
    });

    it("issues no refresh token when the sealed claims would not fit a token request", async () => {
        const sealed = sealedPorts({ pid: { portrait: "x".repeat(70_000) } });
        const { execute, server } = exchange(
            SEALED_CONFIG,
            preAuthorizedCodeRequest,
            issuanceSession({ credentialConfigurationIds: ["pid"] }),
            { sealed: sealed.ports },
        );

        await execute();

        expect(server.createAccessTokenResponse).toHaveBeenCalledWith(
            expect.objectContaining({ refreshToken: false }),
        );
        expect(sealed.grants.create).not.toHaveBeenCalled();
    });

    it("issues the token without a refresh token when the claims cannot be resolved", async () => {
        const sealed = sealedPorts(undefined);
        const { CredentialClaimsResolutionError } = await import(
            "../../../../configuration/credentials/domain/credential-claims.js"
        );
        sealed.resolve.execute.mockRejectedValue(
            new CredentialClaimsResolutionError(
                "claims_unavailable",
                "No permitted source supplied a usable value for: given_name",
            ),
        );
        const { execute, server, sessions } = exchange(
            SEALED_CONFIG,
            preAuthorizedCodeRequest,
            issuanceSession({ credentialConfigurationIds: ["pid"] }),
            { sealed: sealed.ports },
        );

        await execute();

        // The credential endpoint resolves them again and reports why.
        expect(server.createAccessTokenResponse).toHaveBeenCalledWith(
            expect.objectContaining({ refreshToken: false }),
        );
        expect(sealed.grants.create).not.toHaveBeenCalled();
        expect(
            sessions.updateIfUnconsumed.mock.calls[0][2].credentialPayload,
        ).toBeUndefined();
    });

    it("passes other failures while resolving the claims through", async () => {
        const sealed = sealedPorts(undefined);
        sealed.resolve.execute.mockRejectedValue(new Error("database down"));
        const { execute } = exchange(
            SEALED_CONFIG,
            preAuthorizedCodeRequest,
            issuanceSession({ credentialConfigurationIds: ["pid"] }),
            { sealed: sealed.ports },
        );

        await expect(execute()).rejects.toThrow("database down");
    });

    it("seals the status entries of the wallet attestation for renewed credentials", async () => {
        const sealed = sealedPorts({ pid: { given_name: "Erika" } });
        const status = { status_list: { idx: 7, uri: "https://wp/list" } };
        const { execute } = exchange(
            SEALED_CONFIG,
            preAuthorizedCodeRequest,
            issuanceSession({ credentialConfigurationIds: ["pid"] }),
            {
                sealed: sealed.ports,
                verifyClientAttestation: async () => status as any,
                createAccessTokenResponse: async (options) => ({
                    access_token: "access-token",
                    token_type: "Bearer",
                    refresh_token: options.refreshToken as string,
                }),
            },
        );

        const response = await execute();

        const grant = await sealed.sealer.open(
            "tenant-1",
            response.refresh_token as string,
        );
        expect(grant?.wis).toEqual(status);
    });

    async function sealedToken(
        sealed: ReturnType<typeof sealedPorts>,
        overrides: Partial<SealedRefreshGrant> = {},
    ) {
        const grant: SealedRefreshGrant = {
            v: 1,
            gid: "6c1b2f2e-1a3b-4c5d-8e9f-0a1b2c3d4e5f",
            jti: "token-1",
            tid: "tenant-1",
            srv: "built-in",
            exp: Math.floor((NOW.getTime() + DAY_MS) / 1000),
            flow: "pre_authorized_code",
            cid: "wallet",
            dpop_jkt: "jkt-1",
            cfg: ["pid"],
            claims: { pid: { given_name: "Erika" } },
            ref: "order-7",
            ...overrides,
        };
        sealed.grants.findActive.mockResolvedValue({
            id: grant.gid,
            tenantId: grant.tid,
            tokenIdHash: hashTokenId(grant.jti),
            expiresAt: new Date(grant.exp * 1000),
        });
        return { grant, token: await sealed.sealer.seal(grant) };
    }

    it("refuses a sealed token once the built-in server is disabled", async () => {
        const sealed = sealedPorts(undefined);
        const { token } = await sealedToken(sealed);
        const { execute } = exchange(
            {
                authorizationServers: [
                    { type: "built-in", id: "built-in", enabled: false },
                ],
            },
            sealedRefreshRequest(token),
            issuanceSession(),
            { sealed: sealed.ports },
        );

        await expect(execute()).rejects.toMatchObject({
            code: "unsupported_grant_type",
            description: expect.stringContaining("not enabled"),
        });
        expect(sealed.createSession.execute).not.toHaveBeenCalled();
    });

    it.each([
        ["hook", "hook"],
        ["unmarked", undefined],
    ])(
        "renews with the webhook endpoint %s only when it is marked",
        async (wh, expected) => {
            const sealed = sealedPorts(undefined);
            const { token } = await sealedToken(sealed, { wh });
            const { execute } = exchange(
                SEALED_CONFIG,
                sealedRefreshRequest(token),
                issuanceSession(),
                { sealed: sealed.ports },
            );

            await execute();

            expect(sealed.resolve.markedEndpoint).toHaveBeenCalledWith(
                "tenant-1",
                wh,
            );
            const stored = sealed.createSession.execute.mock.calls[0][0];
            expect(stored.webhookEndpointId).toBe(expected);
            expect(stored.credentialPayload?.webhookEndpointId).toBe(expected);
        },
    );

    it("renews through a new issuance session after the first session is gone", async () => {
        const sealed = sealedPorts(undefined);
        const { token } = await sealedToken(sealed);
        const { execute, server, sessions } = exchange(
            SEALED_CONFIG,
            sealedRefreshRequest(token),
            issuanceSession(),
            { sealed: sealed.ports },
        );
        sessions.getByRefreshToken.mockRejectedValue(new Error("not found"));

        await execute();

        expect(sessions.getByRefreshToken).not.toHaveBeenCalled();
        expect(sealed.grants.findActive).toHaveBeenCalledWith(
            "tenant-1",
            "6c1b2f2e-1a3b-4c5d-8e9f-0a1b2c3d4e5f",
            hashTokenId("token-1"),
            NOW,
        );
        expect(sealed.statuses.statuses).toHaveBeenCalledWith(
            "tenant-1",
            "6c1b2f2e-1a3b-4c5d-8e9f-0a1b2c3d4e5f",
        );
        // The grant covers every batch; its sessions are not read one by one.
        expect(sealed.statuses.sessionStatuses).not.toHaveBeenCalled();
        const renewal = sealed.createSession.execute.mock.calls[0][0];
        expect(renewal).toMatchObject({
            tenantId: "tenant-1",
            reference: "order-7",
            refreshGrantId: "6c1b2f2e-1a3b-4c5d-8e9f-0a1b2c3d4e5f",
            consumed: true,
            // The claims go a minute after the five-minute access token expired.
            claimsExpireAt: new Date(NOW.getTime() + 360_000),
            credentialConfigurationIds: ["pid"],
            dpop_jkt: "jkt-1",
            auth_queries: { client_id: "wallet" },
            credentialPayload: {
                flow: "pre_authorized_code",
                credentialClaims: {
                    pid: {
                        type: "inline",
                        claims: { given_name: "Erika" },
                        sealed: true,
                    },
                },
            },
        });
        const verify =
            server.verifyRefreshTokenAccessTokenRequest.mock.calls[0][0];
        expect(verify.expectedRefreshToken).toBe(token);
        expect(verify.dpop.expectedJwkThumbprint).toBe("jkt-1");
        expect(verify.refreshTokenExpiresAt).toEqual(
            new Date(NOW.getTime() + DAY_MS),
        );
        expect(server.createAccessTokenResponse).toHaveBeenCalledWith(
            expect.objectContaining({
                subject: renewal.id,
                refreshToken: false,
            }),
        );
    });

    it("keeps the claims of a renewal while the configured access token lives", async () => {
        const sealed = sealedPorts(undefined);
        const { token } = await sealedToken(sealed);
        const { execute } = exchange(
            {
                authorizationServers: [
                    {
                        ...SEALED_CONFIG.authorizationServers[0],
                        token: {
                            refreshTokenClaims: "token",
                            lifetimeSeconds: 900,
                        },
                    },
                ],
            },
            sealedRefreshRequest(token),
            issuanceSession(),
            { sealed: sealed.ports },
        );

        await execute();

        expect(
            sealed.createSession.execute.mock.calls[0][0].claimsExpireAt,
        ).toEqual(new Date(NOW.getTime() + 960_000));
    });

    it("refuses a sealed token without a live grant record", async () => {
        const sealed = sealedPorts(undefined);
        const { token } = await sealedToken(sealed);
        sealed.grants.findActive.mockResolvedValue(null);
        const { execute } = exchange(
            SEALED_CONFIG,
            sealedRefreshRequest(token),
            issuanceSession(),
            { sealed: sealed.ports },
        );

        await expect(execute()).rejects.toMatchObject({
            code: "invalid_grant",
        });
        expect(sealed.createSession.execute).not.toHaveBeenCalled();
    });

    it("refuses a sealed token once a credential of the grant is revoked or suspended", async () => {
        for (const status of [1, 2]) {
            const sealed = sealedPorts(undefined);
            const { token } = await sealedToken(sealed);
            sealed.statuses.statuses.mockResolvedValue([status]);
            const { execute } = exchange(
                SEALED_CONFIG,
                sealedRefreshRequest(token),
                issuanceSession(),
                { sealed: sealed.ports },
            );

            await expect(execute()).rejects.toMatchObject({
                code: "invalid_grant",
            });
            expect(sealed.createSession.execute).not.toHaveBeenCalled();
        }
    });

    it("refuses a refresh token without claims once a credential of its session is revoked or suspended", async () => {
        for (const [status, description] of [
            [1, "The credentials of this refresh_token were revoked"],
            [2, "The credentials of this refresh_token are suspended"],
        ] as const) {
            const sealed = sealedPorts(undefined);
            sealed.statuses.sessionStatuses.mockResolvedValue([status]);
            const { execute, server, sessions } = exchange(
                {
                    authorizationServers: [
                        { type: "built-in", id: "built-in" },
                    ],
                },
                refreshTokenRequest,
                issuanceSession({
                    consumed: true,
                    refresh_token: hashRefreshToken("refresh"),
                }),
                { sealed: sealed.ports },
            );

            await expect(execute()).rejects.toMatchObject({
                code: "invalid_grant",
                description,
            });
            expect(
                sealed.statuses.sessionStatuses,
            ).toHaveBeenCalledExactlyOnceWith("tenant-1", "session-1");
            // Refused only after the grant was verified, before any token.
            expect(
                server.verifyRefreshTokenAccessTokenRequest,
            ).toHaveBeenCalled();
            expect(server.createAccessTokenResponse).not.toHaveBeenCalled();
            expect(sessions.updateForTenant).not.toHaveBeenCalled();
        }
    });

    it("refreshes a token without claims while the credentials of its session are valid", async () => {
        const sealed = sealedPorts(undefined);
        const { execute, server } = exchange(
            { authorizationServers: [{ type: "built-in", id: "built-in" }] },
            refreshTokenRequest,
            issuanceSession({
                consumed: true,
                refresh_token: hashRefreshToken("refresh"),
            }),
            { sealed: sealed.ports },
        );

        await execute();

        expect(server.createAccessTokenResponse).toHaveBeenCalled();
        expect(sealed.statuses.statuses).not.toHaveBeenCalled();
    });

    it("refuses a sealed token once a configuration of the grant requires approval", async () => {
        const sealed = sealedPorts(undefined);
        const { token } = await sealedToken(sealed);
        sealed.resolve.requiresApproval.mockResolvedValue(true);
        const { execute } = exchange(
            SEALED_CONFIG,
            sealedRefreshRequest(token),
            issuanceSession(),
            { sealed: sealed.ports },
        );

        await expect(execute()).rejects.toMatchObject({
            code: "invalid_grant",
        });
        expect(sealed.resolve.requiresApproval).toHaveBeenCalledWith(
            "tenant-1",
            ["pid"],
        );
        expect(sealed.createSession.execute).not.toHaveBeenCalled();
    });

    it("refuses sealed tokens once the server no longer seals them", async () => {
        const sealed = sealedPorts(undefined);
        const { token } = await sealedToken(sealed);
        const { execute } = exchange(
            { authorizationServers: [{ type: "built-in", id: "built-in" }] },
            sealedRefreshRequest(token),
            issuanceSession(),
            { sealed: sealed.ports },
        );

        await expect(execute()).rejects.toMatchObject({
            code: "invalid_grant",
        });
        expect(sealed.createSession.execute).not.toHaveBeenCalled();
    });

    it("refuses a sealed token of another authorization server or an expired one", async () => {
        for (const overrides of [
            { srv: "chained" },
            { exp: Math.floor(NOW.getTime() / 1000) },
        ]) {
            const sealed = sealedPorts(undefined);
            const { token } = await sealedToken(sealed, overrides);
            const { execute } = exchange(
                SEALED_CONFIG,
                sealedRefreshRequest(token),
                issuanceSession(),
                { sealed: sealed.ports },
            );

            await expect(execute()).rejects.toMatchObject({
                code: "invalid_grant",
            });
            expect(sealed.grants.findActive).not.toHaveBeenCalled();
        }
    });

    it("keeps the sealed wallet attestation status when the refresh presents none", async () => {
        const sealed = sealedPorts(undefined);
        const status = { status_list: { idx: 7, uri: "https://wp/list" } };
        const { token } = await sealedToken(sealed, { wis: status as any });
        const { execute } = exchange(
            SEALED_CONFIG,
            sealedRefreshRequest(token),
            issuanceSession(),
            { sealed: sealed.ports },
        );

        await execute();

        expect(
            sealed.createSession.execute.mock.calls[0][0].walletInstanceStatus,
        ).toEqual(status);
    });

    it("refuses sealed tokens with unsupported_grant_type once refresh tokens are off", async () => {
        const sealed = sealedPorts(undefined);
        const { token } = await sealedToken(sealed);
        const { execute } = exchange(
            {
                authorizationServers: [
                    {
                        type: "built-in",
                        id: "built-in",
                        token: { refreshTokenEnabled: false },
                    },
                ],
            },
            sealedRefreshRequest(token),
            issuanceSession(),
            { sealed: sealed.ports },
        );

        await expect(execute()).rejects.toMatchObject({
            code: "unsupported_grant_type",
        });
        expect(sealed.createSession.execute).not.toHaveBeenCalled();
    });

    it("creates no session when a later check refuses the refresh, and keeps its webhook endpoint for nobody", async () => {
        const sealed = sealedPorts(undefined);
        const { token } = await sealedToken(sealed, { wh: "hook" });
        const { execute, server, events } = exchange(
            SEALED_CONFIG,
            sealedRefreshRequest(token),
            issuanceSession(),
            { sealed: sealed.ports },
        );
        server.verifyRefreshTokenAccessTokenRequest.mockRejectedValue(
            new Error("DPoP proof invalid"),
        );

        await expect(execute()).rejects.toBeDefined();
        expect(sealed.createSession.execute).not.toHaveBeenCalled();
        expect(sealed.resolve.markedEndpoint).not.toHaveBeenCalled();
        // Nothing is recorded for a session that was never created.
        expect(events.recordQuietly).not.toHaveBeenCalledWith(
            expect.objectContaining({ type: "issuance.rejected" }),
        );
    });

    it("refuses a sealed refresh that names a disabled configuration", async () => {
        const sealed = sealedPorts(undefined);
        const { token } = await sealedToken(sealed);
        const { execute } = exchange(
            SEALED_CONFIG,
            sealedRefreshRequest(token),
            issuanceSession(),
            { sealed: sealed.ports, disabled: ["pid"] },
        );

        await expect(execute()).rejects.toMatchObject({
            code: "invalid_grant",
        });
        expect(sealed.createSession.execute).not.toHaveBeenCalled();
    });
});
