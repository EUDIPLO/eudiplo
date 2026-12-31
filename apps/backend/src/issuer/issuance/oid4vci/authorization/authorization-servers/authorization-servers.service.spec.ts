import { randomUUID } from "node:crypto";
import { BadRequestException } from "@nestjs/common";
import { DataSource } from "typeorm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TypeOrmChainedAsSessionRepository } from "../adapters/typeorm-chained-as-session.repository.js";
import {
    type ChainedAsSession,
    ChainedAsSessionStatus,
} from "../domain/chained-as-session.js";
import { hashRefreshToken } from "../domain/token-grant-rules.js";
import type { ChainedAsTokenRequestDto } from "../shared/dto/chained-as.dto.js";
import { ChainedAsSessionEntity } from "../shared/entities/chained-as-session.entity.js";
import { AuthorizationServersService } from "./authorization-servers.service.js";

const NOW = new Date("2026-06-01T00:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const CODE_VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CODE_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

function authorizedSession(): ChainedAsSession {
    return {
        id: "session-1",
        tenantId: "tenant-1",
        status: ChainedAsSessionStatus.AUTHORIZED,
        issuerState: "issuer-state",
        clientId: "wallet",
        redirectUri: "https://wallet.example/cb",
        codeChallenge: CODE_CHALLENGE,
        codeChallengeMethod: "S256",
        authorizationCode: "code",
        authorizationCodeExpiresAt: new Date(NOW.getTime() + 60_000),
        createdAt: NOW,
        updatedAt: NOW,
        expiresAt: new Date(NOW.getTime() + 600_000),
    };
}

/** OID4VP authorization server `pid-auth` with the given `token` settings. */
function service(
    token: Record<string, unknown> | undefined,
    session: ChainedAsSession,
    offered = ["pid"],
) {
    const sessionRepository = {
        findAuthorizedByCode: vi.fn().mockResolvedValue(session),
        findByRefreshToken: vi.fn().mockResolvedValue(session),
        save: vi.fn(async (saved: ChainedAsSession) => saved),
    };
    const issuanceService = {
        getIssuanceConfiguration: vi.fn().mockResolvedValue({
            authorizationServers: [
                {
                    type: "oid4vp",
                    id: "pid-auth",
                    presentationConfigId: "pid",
                    token,
                },
            ],
        }),
    };
    const keyChainService = {
        resolveAuthorizationServerKeyChain: vi.fn(
            async (_tenantId: string, keyId?: string) => ({
                id: keyId ?? "authorization-server",
            }),
        ),
        getAccessTokenVerificationKeys: vi
            .fn()
            .mockResolvedValue([{ kty: "EC", kid: "access-token-1" }]),
        signJWT: vi.fn().mockResolvedValue("access-token"),
    };
    const walletAttestationService = {
        verifyWalletAttestation: vi.fn().mockResolvedValue(undefined),
    };
    const offerClaimsRemoved = { execute: vi.fn().mockResolvedValue(false) };
    const sessionStore = {
        getForTenant: vi
            .fn()
            .mockResolvedValue({ credentialConfigurationIds: offered }),
        updateIfUnconsumed: vi.fn().mockResolvedValue(true),
    };
    const authorizationServers = new AuthorizationServersService(
        { publicUrl: "https://issuer.example" } as any,
        keyChainService as any,
        {} as any,
        sessionStore as any,
        issuanceService as any,
        walletAttestationService as any,
        {} as any,
        {} as any,
        sessionRepository as any,
        { getCallbackContext: vi.fn().mockReturnValue({}) } as any,
        { register: vi.fn().mockResolvedValue(true) },
        {
            boundAmong: vi.fn(async () => []),
            unknownAmong: vi.fn().mockResolvedValue([]),
            withInteractiveSteps: vi.fn().mockResolvedValue([]),
            scopes: vi.fn().mockResolvedValue([]),
        },
        undefined,
        {
            // Refresh tokens are not sealed.
            openForRefresh: vi.fn().mockResolvedValue(undefined),
            sealFor: vi.fn().mockReturnValue(undefined),
        } as any,
        offerClaimsRemoved,
    );
    return {
        authorizationServers,
        sessionRepository,
        keyChainService,
        offerClaimsRemoved,
    };
}

const codeRequest = {
    grant_type: "authorization_code",
    code: "code",
    code_verifier: CODE_VERIFIER,
} as ChainedAsTokenRequestDto;

describe("AuthorizationServersService refresh tokens", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("issues refresh tokens valid for 30 days without token settings", async () => {
        const session = authorizedSession();
        const { authorizationServers } = service(undefined, session);

        const response = await authorizationServers.handleToken(
            "tenant-1",
            "pid-auth",
            codeRequest,
        );

        expect(response.refresh_token).toBeDefined();
        expect(session.refreshToken).toBe(
            hashRefreshToken(response.refresh_token!),
        );
        expect(session.refreshTokenExpiresAt).toEqual(
            new Date(NOW.getTime() + 30 * DAY_MS),
        );
        // Cleanup keeps the session as long as the refresh token is valid.
        expect(session.expiresAt).toEqual(session.refreshTokenExpiresAt);
    });

    it("limits a session without a stored grant to its issuance session", async () => {
        const { authorizationServers, keyChainService } = service(
            undefined,
            authorizedSession(),
        );
        await authorizationServers.handleToken(
            "tenant-1",
            "pid-auth",
            codeRequest,
        );
        expect(JSON.stringify(keyChainService.signJWT.mock.calls)).toContain(
            JSON.stringify([
                {
                    type: "openid_credential",
                    credential_configuration_id: "pid",
                    credential_identifiers: ["pid"],
                },
            ]),
        );

        const unnamed = service(undefined, authorizedSession(), []);
        await expect(
            unnamed.authorizationServers.handleToken(
                "tenant-1",
                "pid-auth",
                codeRequest,
            ),
        ).rejects.toMatchObject({
            status: 400,
            response: { error: "invalid_grant" },
        });
        expect(unnamed.keyChainService.signJWT).not.toHaveBeenCalled();
    });

    it("issues no refresh token and rejects the grant when disabled", async () => {
        const session = authorizedSession();
        const { authorizationServers, sessionRepository } = service(
            { refreshTokenEnabled: false },
            session,
        );

        const response = await authorizationServers.handleToken(
            "tenant-1",
            "pid-auth",
            codeRequest,
        );
        expect(response.refresh_token).toBeUndefined();
        // ...and as long as the access token is valid (default one hour).
        expect(session.expiresAt).toEqual(new Date(NOW.getTime() + 3600_000));

        await expect(
            authorizationServers.handleToken("tenant-1", "pid-auth", {
                grant_type: "refresh_token",
                refresh_token: "refresh",
            } as ChainedAsTokenRequestDto),
        ).rejects.toMatchObject({
            status: 400,
            response: { error: "unsupported_grant_type" },
        });
        expect(sessionRepository.findByRefreshToken).not.toHaveBeenCalled();
    });

    it("advertises the refresh_token grant only when enabled", async () => {
        const session = authorizedSession();

        await expect(
            service(undefined, session).authorizationServers.getMetadata(
                "tenant-1",
                "pid-auth",
            ),
        ).resolves.toMatchObject({
            grant_types_supported: ["authorization_code", "refresh_token"],
            jwks_uri: expect.stringMatching(
                /\/\.well-known\/jwks\.json\/issuers\/tenant-1\/authorization-servers\/pid-auth$/,
            ),
        });
        await expect(
            service(
                { refreshTokenEnabled: false },
                session,
            ).authorizationServers.getMetadata("tenant-1", "pid-auth"),
        ).resolves.toMatchObject({
            grant_types_supported: ["authorization_code"],
        });
    });
});

describe("AuthorizationServersService sealed refresh", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it.each([
        [{ lifetimeSeconds: 120 }, 120],
        [undefined, 3600],
    ])(
        "renews a sealed grant with the access token lifetime (%o)",
        async (token, lifetime) => {
            const session = {
                ...authorizedSession(),
                status: ChainedAsSessionStatus.TOKEN_ISSUED,
                refreshToken: hashRefreshToken("refresh"),
                refreshTokenExpiresAt: new Date(NOW.getTime() + DAY_MS),
            };
            const { authorizationServers } = service(token, session);
            const grant = { gid: session.id, cfg: ["pid"] };
            const renew = vi.fn().mockRejectedValue(new Error("stop"));
            (authorizationServers as any).hostedSealedRefresh = {
                openForRefresh: vi.fn().mockResolvedValue(grant),
                renew,
            };

            await expect(
                authorizationServers.handleToken("tenant-1", "pid-auth", {
                    grant_type: "refresh_token",
                    refresh_token: "refresh",
                } as ChainedAsTokenRequestDto),
            ).rejects.toThrow("stop");
            expect(renew).toHaveBeenCalledWith(grant, session, lifetime);
        },
    );
});

describe("AuthorizationServersService authorization server key", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("signs with the tenant's authorization server key chain without token.signingKeyId", async () => {
        const { authorizationServers, keyChainService } = service(
            undefined,
            authorizedSession(),
        );

        await authorizationServers.handleToken(
            "tenant-1",
            "pid-auth",
            codeRequest,
        );

        expect(
            keyChainService.resolveAuthorizationServerKeyChain,
        ).toHaveBeenCalledWith("tenant-1", undefined);
        expect(keyChainService.signJWT).toHaveBeenCalledWith(
            expect.anything(),
            { typ: "at+jwt" },
            "tenant-1",
            "authorization-server",
        );
    });

    it("signs with the named key chain and publishes it for the token lifetime", async () => {
        const { authorizationServers, keyChainService } = service(
            { signingKeyId: "as-key", lifetimeSeconds: 900 },
            authorizedSession(),
        );

        await authorizationServers.handleToken(
            "tenant-1",
            "pid-auth",
            codeRequest,
        );
        await expect(
            authorizationServers.getJwks("tenant-1", "pid-auth"),
        ).resolves.toEqual({ keys: [{ kty: "EC", kid: "access-token-1" }] });

        expect(keyChainService.signJWT).toHaveBeenCalledWith(
            expect.anything(),
            { typ: "at+jwt" },
            "tenant-1",
            "as-key",
        );
        expect(
            keyChainService.getAccessTokenVerificationKeys,
        ).toHaveBeenCalledWith("tenant-1", "as-key", 900);
    });
});

describe("AuthorizationServersService OID4VP callback", () => {
    /** A pending callback whose verifier session is in the given state. */
    function callback(verifierSession: Record<string, unknown>) {
        const session = {
            ...authorizedSession(),
            status: ChainedAsSessionStatus.PENDING_VP_CALLBACK,
            authorizationCode: undefined,
            authorizationCodeExpiresAt: undefined,
            walletState: "wallet-state",
        };
        const sessionRepository = {
            findForTenant: vi.fn().mockResolvedValue(session),
            save: vi.fn(async (saved: ChainedAsSession) => saved),
            // The conditional update of the adapter, on the one session.
            expireIfStatus: vi.fn(
                async (
                    _tenantId: string,
                    _id: string,
                    status: ChainedAsSessionStatus,
                ) => {
                    if (session.status !== status) return false;
                    session.status = ChainedAsSessionStatus.EXPIRED;
                    return true;
                },
            ),
        };
        const sessionStore = {
            getForTenant: vi.fn().mockResolvedValue({
                id: "session-1",
                ...verifierSession,
            }),
            updateForTenant: vi.fn(),
        };
        const authorizationServers = new AuthorizationServersService(
            { publicUrl: "https://issuer.example" } as any,
            {} as any,
            {} as any,
            sessionStore as any,
            {
                getIssuanceConfiguration: vi.fn().mockResolvedValue({
                    authorizationServers: [
                        {
                            type: "oid4vp",
                            id: "pid-auth",
                            presentationConfigId: "pid",
                        },
                    ],
                }),
            } as any,
            {} as any,
            {} as any,
            {} as any,
            sessionRepository as any,
            {} as any,
            { register: vi.fn().mockResolvedValue(true) },
            {
                boundAmong: vi.fn(async () => []),
                unknownAmong: vi.fn().mockResolvedValue([]),
                withInteractiveSteps: vi.fn().mockResolvedValue([]),
                scopes: vi.fn().mockResolvedValue([]),
            },
        );
        const recordQuietly = vi.fn();
        (authorizationServers as any).events = { recordQuietly };
        const call = (
            responseCode?: string,
            error?: string,
            errorDescription?: string,
        ) =>
            authorizationServers.handleVerifierCallback(
                "tenant-1",
                "pid-auth",
                "session-1",
                responseCode,
                error,
                errorDescription,
            );
        return { call, session, sessionRepository, recordQuietly };
    }

    it.each([
        ["without a response_code", "completed", undefined, undefined],
        ["with a wrong response_code", "completed", "guess", undefined],
        [
            "with an error while the presentation is open",
            "active",
            undefined,
            "access_denied",
        ],
        [
            "before the presentation ended",
            "fetched",
            "response-code",
            undefined,
        ],
    ])(
        "keeps the authorization pending for a call %s",
        async (_case, status, responseCode, error) => {
            const { call, session, sessionRepository } = callback({
                status,
                responseCode: "response-code",
            });

            await expect(call(responseCode, error)).rejects.toBeInstanceOf(
                BadRequestException,
            );
            expect(session.status).toBe(
                ChainedAsSessionStatus.PENDING_VP_CALLBACK,
            );
            expect(sessionRepository.save).not.toHaveBeenCalled();
        },
    );

    it("ends the authorization with the wallet's error once the presentation failed", async () => {
        const { call, session } = callback({ status: "failed" });

        const location = new URL(
            await call(undefined, "access_denied", "user said no"),
        );

        expect(location.searchParams.get("error")).toBe("access_denied");
        expect(location.searchParams.get("error_description")).toBe(
            "user said no",
        );
        expect(location.searchParams.get("state")).toBe("wallet-state");
        expect(session.status).toBe(ChainedAsSessionStatus.EXPIRED);
    });

    it.each(["expired", "cancelled"])(
        "ends the authorization with invalid_request once the presentation is %s",
        async (status) => {
            const { call, session, sessionRepository, recordQuietly } =
                callback({ status });

            const location = new URL(await call());

            expect(location.searchParams.get("error")).toBe("invalid_request");
            expect(location.searchParams.get("error_description")).toBe(
                "OID4VP verification did not complete successfully",
            );
            expect(session.status).toBe(ChainedAsSessionStatus.EXPIRED);
            expect(recordQuietly).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    outcome: "failure",
                    reason: `The presentation session is ${status}`,
                }),
            );
            // Ended only while the presentation was still awaited.
            expect(sessionRepository.expireIfStatus).toHaveBeenCalledWith(
                "tenant-1",
                session.id,
                ChainedAsSessionStatus.PENDING_VP_CALLBACK,
            );
            expect(sessionRepository.save).not.toHaveBeenCalled();
        },
    );

    it("records a failed presentation without text the wallet or the caller chose", async () => {
        const { call, recordQuietly } = callback({
            status: "failed",
            errorReason: "Wallet error: access_denied: Jane Doe said no",
        });

        await call(undefined, "access_denied", "free text");

        expect(recordQuietly).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                sessionId: "issuer-state",
                type: "presentation.verified",
                outcome: "failure",
                reason: "The presentation could not be verified",
                // Session log only.
                diagnosis: "Wallet error: access_denied: Jane Doe said no",
            }),
        );
        expect(JSON.stringify(recordQuietly.mock.calls)).not.toContain(
            "free text",
        );
    });

    it("issues the code for the verifier session's response_code", async () => {
        const { call, session } = callback({
            status: "completed",
            responseCode: "response-code",
        });

        // An error parameter does not override the verified presentation.
        const location = new URL(await call("response-code", "access_denied"));

        expect(location.searchParams.get("code")).toEqual(expect.any(String));
        expect(session.status).toBe(ChainedAsSessionStatus.AUTHORIZED);
    });
});

describe("AuthorizationServersService refresh token rotation", () => {
    let db: DataSource;

    beforeEach(async () => {
        db = await new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: [ChainedAsSessionEntity],
            synchronize: true,
        }).initialize();
    });

    afterEach(async () => {
        if (db?.isInitialized) await db.destroy();
    });

    /** Service on a stored session that holds the refresh token `refresh`. */
    async function refreshable() {
        const id = randomUUID();
        await db.getRepository(ChainedAsSessionEntity).save({
            id,
            tenantId: "tenant-1",
            status: ChainedAsSessionStatus.TOKEN_ISSUED,
            issuerState: "issuer-state",
            clientId: "wallet",
            redirectUri: "https://wallet.example/cb",
            expiresAt: new Date(Date.now() + 600_000),
            refreshToken: hashRefreshToken("refresh"),
            refreshTokenExpiresAt: new Date(Date.now() + DAY_MS),
        });
        const repository = new TypeOrmChainedAsSessionRepository(
            db.getRepository(ChainedAsSessionEntity),
        );
        const { authorizationServers, keyChainService, offerClaimsRemoved } =
            service(undefined, authorizedSession());
        (authorizationServers as any).sessionRepository = repository;
        return {
            id,
            authorizationServers,
            keyChainService,
            repository,
            offerClaimsRemoved,
        };
    }

    const refreshRequest = {
        grant_type: "refresh_token",
        refresh_token: "refresh",
    } as ChainedAsTokenRequestDto;

    it("rotates the refresh token", async () => {
        const { authorizationServers, repository } = await refreshable();

        const response = await authorizationServers.handleToken(
            "tenant-1",
            "pid-auth",
            refreshRequest,
        );

        expect(response.refresh_token).toBeDefined();
        await expect(
            repository.findByRefreshToken(
                "tenant-1",
                hashRefreshToken(response.refresh_token!),
            ),
        ).resolves.not.toBeNull();
        await expect(
            repository.findByRefreshToken(
                "tenant-1",
                hashRefreshToken("refresh"),
            ),
        ).resolves.toBeNull();
    });

    it("refuses the refresh and drops the token once retention removed the claims of the issuance session", async () => {
        const {
            authorizationServers,
            keyChainService,
            repository,
            offerClaimsRemoved,
        } = await refreshable();
        offerClaimsRemoved.execute.mockResolvedValue(true);

        await expect(
            authorizationServers.handleToken(
                "tenant-1",
                "pid-auth",
                refreshRequest,
            ),
        ).rejects.toMatchObject({
            response: { error: "invalid_grant" },
        });

        expect(offerClaimsRemoved.execute).toHaveBeenCalledWith(
            "tenant-1",
            "issuer-state",
        );
        expect(keyChainService.signJWT).not.toHaveBeenCalled();
        await expect(
            repository.findByRefreshToken(
                "tenant-1",
                hashRefreshToken("refresh"),
            ),
        ).resolves.toBeNull();
    });

    it("refuses the refresh when the token is revoked while it runs", async () => {
        const { id, authorizationServers, keyChainService, repository } =
            await refreshable();
        // Revocation after the lookup, before the rotation is stored.
        keyChainService.signJWT.mockImplementationOnce(async () => {
            await repository.revokeRefreshToken("tenant-1", id);
            return "access-token";
        });

        await expect(
            authorizationServers.handleToken(
                "tenant-1",
                "pid-auth",
                refreshRequest,
            ),
        ).rejects.toMatchObject({
            status: 400,
            response: { error: "invalid_grant" },
        });
        const stored = await db
            .getRepository(ChainedAsSessionEntity)
            .findOneByOrFail({ id });
        expect(stored.refreshToken).toBeNull();
    });

    type ChainedAsTokenResponse = Awaited<
        ReturnType<AuthorizationServersService["handleToken"]>
    >;

    it("lets only one of two concurrent refreshes with the same token succeed", async () => {
        const { id, authorizationServers, keyChainService } =
            await refreshable();
        // Both requests have looked the session up before either stores it.
        let release!: () => void;
        const bothLookedUp = new Promise<void>((resolve) => {
            release = resolve;
        });
        let waiting = 0;
        keyChainService.signJWT.mockImplementation(async () => {
            if (++waiting === 2) release();
            await bothLookedUp;
            return "access-token";
        });

        const results = await Promise.allSettled([
            authorizationServers.handleToken(
                "tenant-1",
                "pid-auth",
                refreshRequest,
            ),
            authorizationServers.handleToken(
                "tenant-1",
                "pid-auth",
                refreshRequest,
            ),
        ]);

        const fulfilled = results.filter(
            (
                result,
            ): result is PromiseFulfilledResult<ChainedAsTokenResponse> =>
                result.status === "fulfilled",
        );
        const rejected = results.filter(
            (result): result is PromiseRejectedResult =>
                result.status === "rejected",
        );
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect(rejected[0].reason).toMatchObject({
            status: 400,
            response: { error: "invalid_grant" },
        });
        const stored = await db
            .getRepository(ChainedAsSessionEntity)
            .findOneByOrFail({ id });
        expect(stored.refreshToken).toBe(
            hashRefreshToken(fulfilled[0].value.refresh_token!),
        );
    });
});

describe("AuthorizationServersService refused token requests", () => {
    beforeEach(() => {
        vi.useFakeTimers({ now: NOW });
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    async function refused(
        offer: Record<string, unknown>,
        codeVerifier = CODE_VERIFIER,
    ) {
        const { authorizationServers } = service(
            undefined,
            authorizedSession(),
        );
        const recordQuietly = vi.fn();
        Object.assign(authorizationServers as any, {
            events: { recordQuietly },
            sessionStore: {
                getForTenant: vi.fn().mockResolvedValue({
                    credentialConfigurationIds: ["pid"],
                    ...offer,
                }),
            },
        });
        await expect(
            authorizationServers.handleToken("tenant-1", "pid-auth", {
                ...codeRequest,
                code_verifier: codeVerifier,
            } as ChainedAsTokenRequestDto),
        ).rejects.toMatchObject({ response: { error: "invalid_grant" } });
        return recordQuietly;
    }

    it("are recorded for the issuance session", async () => {
        expect(
            await refused({}, "w".repeat(43)),
        ).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                sessionId: "issuer-state",
                type: "issuance.rejected",
                details: expect.objectContaining({
                    authorizationServer: "presentation",
                }),
            }),
        );
    });

    it("are not recorded once the offer is redeemed", async () => {
        expect(await refused({ consumed: true })).not.toHaveBeenCalled();
    });
});
