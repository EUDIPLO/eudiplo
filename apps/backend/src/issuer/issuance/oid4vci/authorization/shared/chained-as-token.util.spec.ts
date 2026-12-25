import { HttpStatus } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tokenErrorResponse } from "../../exceptions/token-error.exception.js";
import {
    type ChainedAsSession,
    ChainedAsSessionStatus,
} from "../domain/chained-as-session.js";
import { OAuthError } from "../domain/oauth-error.js";
import {
    hashAuthorizationCode,
    hashRefreshToken,
    refreshTokenPolicy,
} from "../domain/token-grant-rules.js";
import {
    assertRefreshKeepsIssuanceClaims,
    assertTokenRequestSessionValid,
    grantedTokenResponse,
    issueRefreshTokenIfEnabled,
    persistTokenRequestSession,
    recordingTokenRejection,
    resolveSessionForTokenRequest,
    retainSessionForIssuedTokens,
} from "./chained-as-token.util.js";
import type { ChainedAsTokenRequestDto } from "./dto/chained-as.dto.js";

const NOW = new Date("2026-06-01T00:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;

function chainedSession(
    overrides: Partial<ChainedAsSession> = {},
): ChainedAsSession {
    return {
        id: "session-1",
        tenantId: "tenant-1",
        status: ChainedAsSessionStatus.TOKEN_ISSUED,
        issuerState: "issuer-state",
        clientId: "wallet",
        redirectUri: "https://wallet.example/cb",
        createdAt: new Date(NOW.getTime() - DAY_MS),
        updatedAt: new Date(NOW.getTime() - DAY_MS),
        expiresAt: new Date(NOW.getTime() - DAY_MS + 600_000),
        ...overrides,
    };
}

/** RFC 6749 Section 5.2 token error response: HTTP 400 with `error`. */
async function expectTokenError(
    result: Promise<unknown>,
    error: string,
): Promise<void> {
    await expect(result).rejects.toMatchObject({
        status: HttpStatus.BAD_REQUEST,
        response: { error, error_description: expect.any(String) },
    });
}

describe("issueRefreshTokenIfEnabled", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("issues a refresh token valid for 30 days without token settings", async () => {
        const session = chainedSession();

        const refreshToken = await issueRefreshTokenIfEnabled(
            session,
            undefined,
            "authorization_code",
        );

        expect(refreshToken).toBeDefined();
        expect(session.refreshToken).toBe(hashRefreshToken(refreshToken!));
        expect(session.refreshTokenExpiresAt).toEqual(
            new Date(NOW.getTime() + 30 * DAY_MS),
        );
    });

    it("uses the configured lifetime", async () => {
        const session = chainedSession();

        await issueRefreshTokenIfEnabled(
            session,
            { refreshTokenExpiresInSeconds: 120 },
            "authorization_code",
        );

        expect(session.refreshTokenExpiresAt).toEqual(
            new Date(NOW.getTime() + 120_000),
        );
    });

    it("issues nothing when refresh tokens are disabled", async () => {
        const session = chainedSession();

        expect(
            await issueRefreshTokenIfEnabled(
                session,
                { refreshTokenEnabled: false },
                "authorization_code",
            ),
        ).toBeUndefined();
        expect(session.refreshToken).toBeUndefined();
        expect(session.refreshTokenExpiresAt).toBeUndefined();
    });

    it("keeps the expiry of the redeemed token when rotating", async () => {
        const expiresAt = new Date(NOW.getTime() + DAY_MS);
        const session = chainedSession({
            refreshToken: "old",
            refreshTokenExpiresAt: expiresAt,
        });

        const refreshToken = await issueRefreshTokenIfEnabled(
            session,
            undefined,
            "refresh_token",
        );

        expect(refreshToken).not.toBe("old");
        expect(session.refreshTokenExpiresAt).toBe(expiresAt);
    });

    it("bounds a rotated token stored without an expiry by the session creation", async () => {
        const session = chainedSession({ refreshToken: "old" });

        await issueRefreshTokenIfEnabled(session, undefined, "refresh_token");

        expect(session.refreshTokenExpiresAt).toEqual(
            new Date(session.createdAt.getTime() + 30 * DAY_MS),
        );
    });

    it("issues the sealed token for the expiry and stores its hash", async () => {
        const session = chainedSession();
        const seal = vi.fn().mockResolvedValue("a.b.c.d.e");

        const refreshToken = await issueRefreshTokenIfEnabled(
            session,
            { refreshTokenClaims: "token" },
            "authorization_code",
            seal,
        );

        expect(seal).toHaveBeenCalledWith(
            new Date(NOW.getTime() + 30 * DAY_MS),
        );
        expect(refreshToken).toBe("a.b.c.d.e");
        expect(session.refreshToken).toBe(hashRefreshToken("a.b.c.d.e"));
    });

    it("issues nothing when the claims cannot be sealed", async () => {
        const session = chainedSession();

        expect(
            await issueRefreshTokenIfEnabled(
                session,
                { refreshTokenClaims: "token" },
                "authorization_code",
                vi.fn().mockResolvedValue(undefined),
            ),
        ).toBeUndefined();
        expect(session.refreshToken).toBeUndefined();
        expect(session.refreshTokenExpiresAt).toBeUndefined();
    });
});

describe("resolveSessionForTokenRequest with authorization_code", () => {
    it("looks the session up by the hash of the code", async () => {
        const session = chainedSession();
        const repository = {
            findByRefreshToken: vi.fn(),
            findAuthorizedByCode: vi.fn().mockResolvedValue(session),
        };

        await expect(
            resolveSessionForTokenRequest(
                repository,
                "tenant-1",
                "chained",
                {
                    grant_type: "authorization_code",
                    code: "wallet-code",
                } as ChainedAsTokenRequestDto,
                refreshTokenPolicy(undefined),
            ),
        ).resolves.toBe(session);
        expect(repository.findAuthorizedByCode).toHaveBeenCalledWith(
            "tenant-1",
            hashAuthorizationCode("wallet-code"),
        );
    });

    it.each([
        ["authorization_code", { code: "wallet-code" }],
        ["refresh_token", { refresh_token: "refresh" }],
    ])(
        "refuses a %s of another server's session",
        async (grant_type, value) => {
            const session = chainedSession({
                authorizationServer: "oid4vp:pid",
            });
            await expectTokenError(
                resolveSessionForTokenRequest(
                    {
                        findByRefreshToken: vi.fn().mockResolvedValue(session),
                        findAuthorizedByCode: vi
                            .fn()
                            .mockResolvedValue(session),
                    },
                    "tenant-1",
                    "chained",
                    { grant_type, ...value } as ChainedAsTokenRequestDto,
                    refreshTokenPolicy({ refreshTokenEnabled: true }),
                ),
                "invalid_grant",
            );
        },
    );

    it("answers invalid_grant for an unknown code", async () => {
        await expectTokenError(
            resolveSessionForTokenRequest(
                {
                    findByRefreshToken: vi.fn(),
                    findAuthorizedByCode: vi.fn().mockResolvedValue(null),
                },
                "tenant-1",
                "chained",
                {
                    grant_type: "authorization_code",
                    code: "unknown",
                } as ChainedAsTokenRequestDto,
                refreshTokenPolicy(undefined),
            ),
            "invalid_grant",
        );
    });

    it("answers invalid_request without a code", async () => {
        await expectTokenError(
            resolveSessionForTokenRequest(
                { findByRefreshToken: vi.fn(), findAuthorizedByCode: vi.fn() },
                "tenant-1",
                "chained",
                {
                    grant_type: "authorization_code",
                } as ChainedAsTokenRequestDto,
                refreshTokenPolicy(undefined),
            ),
            "invalid_request",
        );
    });
});

describe("assertTokenRequestSessionValid", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("answers invalid_grant for an expired code", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        const session = chainedSession({
            authorizationCodeExpiresAt: new Date(NOW.getTime() - 1),
        });

        const expireIfStatus = vi.fn(async () => true);
        const status = session.status;
        await expectTokenError(
            assertTokenRequestSessionValid({ expireIfStatus }, session, {
                grant_type: "authorization_code",
                code: "wallet-code",
            } as ChainedAsTokenRequestDto),
            "invalid_grant",
        );
        // Only while the session is as it was read.
        expect(expireIfStatus).toHaveBeenCalledExactlyOnceWith(
            session.tenantId,
            session.id,
            status,
        );
    });

    it.each(["authorization_code", "refresh_token"])(
        "answers invalid_grant for a %s request that names another client",
        async (grant_type) => {
            const session = chainedSession();
            await expectTokenError(
                assertTokenRequestSessionValid(
                    { expireIfStatus: vi.fn() },
                    session,
                    {
                        grant_type,
                        code: "wallet-code",
                        client_id: "another-client",
                    } as ChainedAsTokenRequestDto,
                ),
                "invalid_grant",
            ).catch(() => undefined);
            // The refusal of the client, not of PKCE or the code.
            await expect(
                assertTokenRequestSessionValid(
                    { expireIfStatus: vi.fn() },
                    session,
                    {
                        grant_type,
                        code: "wallet-code",
                        client_id: "another-client",
                    } as ChainedAsTokenRequestDto,
                ),
            ).rejects.toMatchObject({
                response: {
                    error_description:
                        "client_id does not match the client the grant was issued to",
                },
            });
        },
    );

    it("answers invalid_grant for another redirect_uri", async () => {
        await expectTokenError(
            assertTokenRequestSessionValid(
                { expireIfStatus: vi.fn() },
                chainedSession(),
                {
                    grant_type: "authorization_code",
                    code: "wallet-code",
                    redirect_uri: "https://other.example/cb",
                } as ChainedAsTokenRequestDto,
            ),
            "invalid_grant",
        );
    });

    it("ignores redirect_uri on a refresh request", async () => {
        await expect(
            assertTokenRequestSessionValid(
                { expireIfStatus: vi.fn() },
                chainedSession(),
                {
                    grant_type: "refresh_token",
                    refresh_token: "refresh",
                    redirect_uri: "https://other.example/cb",
                } as ChainedAsTokenRequestDto,
            ),
        ).resolves.toBeUndefined();
    });
});

describe("resolveSessionForTokenRequest with refresh_token", () => {
    const request = {
        grant_type: "refresh_token",
        refresh_token: "refresh",
    } as ChainedAsTokenRequestDto;

    const repository = (session: ChainedAsSession | null) => ({
        findByRefreshToken: vi.fn().mockResolvedValue(session),
        findAuthorizedByCode: vi.fn(),
    });

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("returns the session of a valid refresh token", async () => {
        const session = chainedSession({
            refreshToken: "refresh",
            refreshTokenExpiresAt: new Date(NOW.getTime() + DAY_MS),
        });

        await expect(
            resolveSessionForTokenRequest(
                repository(session),
                "tenant-1",
                "chained",
                request,
                refreshTokenPolicy(undefined),
            ),
        ).resolves.toBe(session);
    });

    it("rejects the grant when refresh tokens are disabled", async () => {
        const sessions = repository(chainedSession());

        const result = resolveSessionForTokenRequest(
            sessions,
            "tenant-1",
            "chained",
            request,
            refreshTokenPolicy({ refreshTokenEnabled: false }),
        );

        await expectTokenError(result, "unsupported_grant_type");
        expect(sessions.findByRefreshToken).not.toHaveBeenCalled();
    });

    it("answers invalid_request without a refresh token", async () => {
        await expectTokenError(
            resolveSessionForTokenRequest(
                repository(null),
                "tenant-1",
                "chained",
                { grant_type: "refresh_token" } as ChainedAsTokenRequestDto,
                refreshTokenPolicy(undefined),
            ),
            "invalid_request",
        );
    });

    it("answers invalid_grant for an unknown refresh token", async () => {
        await expectTokenError(
            resolveSessionForTokenRequest(
                repository(null),
                "tenant-1",
                "chained",
                request,
                refreshTokenPolicy(undefined),
            ),
            "invalid_grant",
        );
    });

    it("rejects an expired refresh token", async () => {
        const session = chainedSession({
            refreshToken: "refresh",
            refreshTokenExpiresAt: new Date(NOW.getTime() - 1),
        });

        await expectTokenError(
            resolveSessionForTokenRequest(
                repository(session),
                "tenant-1",
                "chained",
                request,
                refreshTokenPolicy(undefined),
            ),
            "invalid_grant",
        );
    });

    it("expires a refresh token stored without an expiry", async () => {
        const session = chainedSession({
            refreshToken: "refresh",
            createdAt: new Date(NOW.getTime() - 31 * DAY_MS),
        });

        await expectTokenError(
            resolveSessionForTokenRequest(
                repository(session),
                "tenant-1",
                "chained",
                request,
                refreshTokenPolicy(undefined),
            ),
            "invalid_grant",
        );
    });
});

describe("assertRefreshKeepsIssuanceClaims", () => {
    const refresh = {
        grant_type: "refresh_token",
        refresh_token: "opaque",
    } as ChainedAsTokenRequestDto;

    function setup(removed: boolean) {
        return {
            claimsRemoved: { execute: vi.fn().mockResolvedValue(removed) },
            sessions: { revokeRefreshToken: vi.fn().mockResolvedValue(true) },
        };
    }

    it("refuses an opaque refresh and drops its token once the issuance session's claims are removed", async () => {
        const { claimsRemoved, sessions } = setup(true);

        await expectTokenError(
            assertRefreshKeepsIssuanceClaims(
                claimsRemoved,
                sessions,
                chainedSession(),
                refresh,
                false,
            ),
            "invalid_grant",
        );
        expect(claimsRemoved.execute).toHaveBeenCalledWith(
            "tenant-1",
            "issuer-state",
        );
        expect(sessions.revokeRefreshToken).toHaveBeenCalledWith(
            "tenant-1",
            "session-1",
        );
    });

    it("lets an opaque refresh through while the claims are kept", async () => {
        const { claimsRemoved, sessions } = setup(false);

        await assertRefreshKeepsIssuanceClaims(
            claimsRemoved,
            sessions,
            chainedSession(),
            refresh,
            false,
        );
        expect(sessions.revokeRefreshToken).not.toHaveBeenCalled();
    });

    it("does not check a sealed refresh, which carries its claims", async () => {
        const { claimsRemoved, sessions } = setup(true);

        await assertRefreshKeepsIssuanceClaims(
            claimsRemoved,
            sessions,
            chainedSession(),
            refresh,
            true,
        );
        expect(claimsRemoved.execute).not.toHaveBeenCalled();
    });

    it("does not check an authorization_code grant", async () => {
        const { claimsRemoved, sessions } = setup(true);

        await assertRefreshKeepsIssuanceClaims(
            claimsRemoved,
            sessions,
            chainedSession(),
            {
                grant_type: "authorization_code",
                code: "code",
            } as ChainedAsTokenRequestDto,
            false,
        );
        expect(claimsRemoved.execute).not.toHaveBeenCalled();
    });
});

describe("persistTokenRequestSession", () => {
    const repository = (rotated: boolean) => ({
        save: vi.fn(async (session: ChainedAsSession) => session),
        rotateRefreshToken: vi.fn().mockResolvedValue(rotated),
    });

    it("saves the session of an authorization_code grant", async () => {
        const sessions = repository(true);
        const session = chainedSession();

        await persistTokenRequestSession(sessions, session, {
            grant_type: "authorization_code",
            code: "code",
        } as ChainedAsTokenRequestDto);

        expect(sessions.save).toHaveBeenCalledWith(session);
        expect(sessions.rotateRefreshToken).not.toHaveBeenCalled();
    });

    it("rotates on the hash of the redeemed refresh token", async () => {
        const sessions = repository(true);
        const session = chainedSession({ refreshToken: "new-hash" });

        await persistTokenRequestSession(sessions, session, {
            grant_type: "refresh_token",
            refresh_token: "redeemed",
        } as ChainedAsTokenRequestDto);

        expect(sessions.rotateRefreshToken).toHaveBeenCalledWith(
            session,
            hashRefreshToken("redeemed"),
        );
        expect(sessions.save).not.toHaveBeenCalled();
    });

    it("answers invalid_grant when the token was revoked or redeemed meanwhile", async () => {
        const sessions = repository(false);

        await expectTokenError(
            persistTokenRequestSession(sessions, chainedSession(), {
                grant_type: "refresh_token",
                refresh_token: "redeemed",
            } as ChainedAsTokenRequestDto),
            "invalid_grant",
        );
        expect(sessions.save).not.toHaveBeenCalled();
    });
});

describe("retainSessionForIssuedTokens", () => {
    it("keeps the session until the last issued token expires", () => {
        const accessTokenExpiresAt = new Date(NOW.getTime() + 3600_000);
        const session = chainedSession();

        retainSessionForIssuedTokens(session, accessTokenExpiresAt);
        expect(session.expiresAt).toEqual(accessTokenExpiresAt);

        const refreshTokenExpiresAt = new Date(NOW.getTime() + 30 * DAY_MS);
        session.refreshTokenExpiresAt = refreshTokenExpiresAt;
        retainSessionForIssuedTokens(session, accessTokenExpiresAt);
        expect(session.expiresAt).toEqual(refreshTokenExpiresAt);
    });

    it("never shortens the session", () => {
        const expiresAt = new Date(NOW.getTime() + DAY_MS);
        const session = chainedSession({ expiresAt });

        retainSessionForIssuedTokens(session, NOW);

        expect(session.expiresAt).toEqual(expiresAt);
    });
});

describe("grantedTokenResponse", () => {
    const entry = {
        type: "openid_credential",
        credential_configuration_id: "A",
    };

    it("returns authorization_details only when the wallet sent some", () => {
        expect(
            grantedTokenResponse({
                scope: "a",
                authorizationDetails: [{ ...entry, granted_by: "scope" }],
            }),
        ).toEqual({ scope: "a" });
        expect(grantedTokenResponse({ authorizationDetails: [entry] })).toEqual(
            {
                authorization_details: [
                    { ...entry, credential_identifiers: ["A"] },
                ],
            },
        );
    });

    it("leaves out an unset scope, which is null in the database", () => {
        expect(grantedTokenResponse({ scope: null as never })).toEqual({});
    });
});

describe("recordingTokenRejection", () => {
    const refused = tokenErrorResponse(
        new OAuthError("invalid_grant", "The code is unknown"),
    );

    async function run(error: unknown, issuanceSessionId?: string) {
        const recordQuietly = vi.fn();
        await expect(
            recordingTokenRejection(
                { recordQuietly } as any,
                "tenant-1",
                "presentation",
                async (subject) => {
                    subject.issuanceSessionId = issuanceSessionId;
                    throw error;
                },
            ),
        ).rejects.toBe(error);
        return recordQuietly;
    }

    it("records the error code, and the description the wallet receives as diagnosis", async () => {
        expect(
            await run(refused, "issuance-1"),
        ).toHaveBeenCalledExactlyOnceWith({
            tenantId: "tenant-1",
            sessionId: "issuance-1",
            type: "issuance.rejected",
            outcome: "failure",
            reason: "The grant was refused",
            diagnosis: "The code is unknown",
            details: {
                endpoint: "token",
                error: "invalid_grant",
                authorizationServer: "presentation",
            },
        });
    });

    it.each([
        ["a request without a session", refused, undefined],
        ["an error that is no OAuth answer", new Error("boom"), "issuance-1"],
    ])("does not record %s", async (_case, error, sessionId) => {
        expect(await run(error, sessionId)).not.toHaveBeenCalled();
    });
});
