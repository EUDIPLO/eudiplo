import { randomUUID } from "node:crypto";
import {
    createLocalJWKSet,
    exportJWK,
    generateKeyPair,
    type JWTPayload,
    SignJWT,
} from "jose";
import type { MetricService } from "nestjs-otel";
import { DataSource } from "typeorm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubSecretReferences } from "../../../../../../test/secrets/secret-test-sources.js";
import { memorySecretStore } from "../../../../../../test/secrets/tenant-secret-test-store.js";
import { SecretReferences } from "../../../../../platform/secrets/application/secret-references.js";
import { SecretFieldValues } from "../../../../../platform/secrets/tenant-secrets/application/secret-field-values.js";
import { TypeOrmChainedAsSessionRepository } from "../adapters/typeorm-chained-as-session.repository.js";
import { ChainedAsSessionStatus } from "../domain/chained-as-session.js";
import { hashRefreshToken } from "../domain/token-grant-rules.js";
import type { ChainedAsTokenRequestDto } from "../shared/dto/chained-as.dto.js";
import { ChainedAsSessionEntity } from "../shared/entities/chained-as-session.entity.js";
import { ChainedAsService } from "./chained-as.service.js";
import type { OidcDiscoveryResolver } from "./ports/oidc-discovery-resolver.js";

describe("ChainedAsService upstream discovery caching & deduplication", () => {
    let service: ChainedAsService;
    let discoveryResolver: OidcDiscoveryResolver;
    let metricService: MetricService;
    const addCounterMock = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        discoveryResolver = { resolve: vi.fn() };

        metricService = {
            getCounter: vi.fn(() => ({
                add: addCounterMock,
            })),
        } as unknown as MetricService;

        service = Object.assign(
            Object.create(ChainedAsService.prototype) as ChainedAsService,
            {
                oidcDiscoveryResolver: discoveryResolver,
                metricService,
                discoveryCache: new Map(),
                inFlightDiscoveryRequests: new Map(),
                logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
                issuanceService: {
                    getIssuanceConfiguration: vi.fn().mockResolvedValue({}),
                },
                assertFederationTrustForUpstreamIssuer: vi
                    .fn()
                    .mockResolvedValue(undefined),
                discoveryHitsCounter: metricService.getCounter(),
                discoveryMissesCounter: metricService.getCounter(),
                discoveryStaleCounter: metricService.getCounter(),
                discoveryFetchesCounter: metricService.getCounter(),
            },
        );
    });

    it("fetches upstream OIDC discovery and caches the result", async () => {
        vi.mocked(discoveryResolver.resolve).mockResolvedValue({
            issuer: "https://upstream.example.org",
            authorization_endpoint: "https://upstream.example.org/auth",
            token_endpoint: "https://upstream.example.org/token",
            jwks_uri: "https://upstream.example.org/jwks",
        });

        const doc1 = await service.getUpstreamDiscovery(
            "tenant-1",
            "https://upstream.example.org",
        );

        expect(doc1.issuer).toBe("https://upstream.example.org");
        expect(discoveryResolver.resolve).toHaveBeenCalledTimes(1);

        // Second call hits cache
        const doc2 = await service.getUpstreamDiscovery(
            "tenant-1",
            "https://upstream.example.org",
        );

        expect(doc2.issuer).toBe("https://upstream.example.org");
        expect(discoveryResolver.resolve).toHaveBeenCalledTimes(1);
    });

    it("deduplicates concurrent in-flight discovery requests", async () => {
        vi.mocked(discoveryResolver.resolve).mockResolvedValue({
            issuer: "https://upstream.example.org",
            authorization_endpoint: "https://upstream.example.org/auth",
            token_endpoint: "https://upstream.example.org/token",
            jwks_uri: "https://upstream.example.org/jwks",
        });

        const [d1, d2, d3] = await Promise.all([
            service.getUpstreamDiscovery(
                "tenant-1",
                "https://upstream.example.org",
            ),
            service.getUpstreamDiscovery(
                "tenant-1",
                "https://upstream.example.org",
            ),
            service.getUpstreamDiscovery(
                "tenant-1",
                "https://upstream.example.org",
            ),
        ]);

        expect(d1.issuer).toBe("https://upstream.example.org");
        expect(d2.issuer).toBe("https://upstream.example.org");
        expect(d3.issuer).toBe("https://upstream.example.org");
        expect(discoveryResolver.resolve).toHaveBeenCalledTimes(1);
    });

    it("returns stale cached discovery document if re-fetch fails", async () => {
        vi.mocked(discoveryResolver.resolve)
            .mockResolvedValueOnce({
                issuer: "https://upstream.example.org",
                authorization_endpoint: "https://upstream.example.org/auth",
                token_endpoint: "https://upstream.example.org/token",
                jwks_uri: "https://upstream.example.org/jwks",
            })
            .mockRejectedValueOnce(new Error("Network unreachable"));

        // First fetch -> populates cache
        await service.getUpstreamDiscovery(
            "tenant-1",
            "https://upstream.example.org",
        );

        // Expire the item
        const cached = (service as any).discoveryCache.get(
            "https://upstream.example.org",
        );
        cached.expiresAt = Date.now() - 1000;

        // Second fetch -> fresh fetch fails, return stale doc
        const staleDoc = await service.getUpstreamDiscovery(
            "tenant-1",
            "https://upstream.example.org",
        );

        expect(staleDoc.issuer).toBe("https://upstream.example.org");
        expect(discoveryResolver.resolve).toHaveBeenCalledTimes(2);
        expect((service as any).logger.warn).toHaveBeenCalledWith(
            expect.stringContaining("returning stale discovery document"),
        );
    });

    it("uses no document that names another issuer, nor the older one instead", async () => {
        const issuer = "https://upstream.example.org";
        const document = {
            issuer,
            authorization_endpoint: `${issuer}/auth`,
            token_endpoint: `${issuer}/token`,
            jwks_uri: `${issuer}/jwks`,
        };
        vi.mocked(discoveryResolver.resolve)
            .mockResolvedValueOnce(document)
            .mockResolvedValue({ ...document, issuer: "https://evil.example" });
        await service.getUpstreamDiscovery("tenant-1", issuer);
        (service as any).discoveryCache.get(issuer).expiresAt = 0;

        for (let attempt = 0; attempt < 2; attempt++)
            await expect(
                service.getUpstreamDiscovery("tenant-1", issuer),
            ).rejects.toThrow('names the issuer "https://evil.example"');
        // The refused document was not cached.
        expect(discoveryResolver.resolve).toHaveBeenCalledTimes(3);
    });
});

describe("ChainedAsService upstream identity lookup", () => {
    const withRepository = (sessionRepository: object): ChainedAsService =>
        Object.assign(Object.create(ChainedAsService.prototype), {
            sessionRepository,
        });

    const loggedIn = (sub: string, accessTokenJti: string) => ({
        accessTokenJti,
        upstreamIdTokenClaims: { iss: "https://idp", sub },
    });

    it("takes the login the token was issued for, within the issuance session's tenant", async () => {
        const findTokenIssued = vi
            .fn()
            .mockResolvedValue([
                loggedIn("alice", "token-a"),
                loggedIn("bob", "token-b"),
            ]);
        const service = withRepository({ findTokenIssued });

        const identity = await service.getUpstreamIdentity(
            "tenant-1",
            "issuer-state",
            { jti: "token-b" },
        );

        expect(findTokenIssued).toHaveBeenCalledWith(
            "tenant-1",
            "issuer-state",
        );
        expect(identity).toEqual({
            iss: "https://idp",
            sub: "bob",
            token_claims: { iss: "https://idp", sub: "bob" },
        });
    });

    it.each([
        ["no session", [], { jti: "token-a" }],
        [
            "only the login of another person",
            [loggedIn("bob", "token-b")],
            {
                jti: "token-a",
                upstream_iss: "https://idp",
                upstream_sub: "alice",
            },
        ],
        [
            "a session without token ID, for a token without one",
            [{ upstreamIdTokenClaims: { sub: "bob" } }],
            {},
        ],
        [
            "a login without ID token",
            [
                {
                    accessTokenJti: "token-a",
                    upstreamAccessTokenClaims: { iss: "https://idp", sub: "x" },
                },
            ],
            { jti: "token-a" },
        ],
    ])("returns undefined when it finds %s", async (_, sessions, token) => {
        const service = withRepository({
            findTokenIssued: vi.fn().mockResolvedValue(sessions),
        });

        await expect(
            service.getUpstreamIdentity("tenant-2", "issuer-state", token),
        ).resolves.toBeUndefined();
    });
});

describe("ChainedAsService metadata", () => {
    const withToken = (token?: Record<string, unknown>): ChainedAsService =>
        Object.assign(Object.create(ChainedAsService.prototype), {
            settings: { publicUrl: "https://issuer.example" },
            issuanceService: {
                getIssuanceConfiguration: vi.fn().mockResolvedValue({
                    authorizationServers: [
                        {
                            type: "chained",
                            id: "chained-auth",
                            upstream: {
                                issuer: "https://idp.example",
                                clientId: "eudiplo",
                            },
                            token,
                        },
                    ],
                }),
            },
        });

    it("advertises the refresh_token grant unless refresh tokens are disabled", async () => {
        await expect(
            withToken().getMetadata("tenant-1"),
        ).resolves.toMatchObject({
            grant_types_supported: ["authorization_code", "refresh_token"],
            jwks_uri: expect.stringMatching(
                /\/\.well-known\/jwks\.json\/issuers\/tenant-1\/chained-as$/,
            ),
        });
        await expect(
            withToken({ refreshTokenEnabled: false }).getMetadata("tenant-1"),
        ).resolves.toMatchObject({
            grant_types_supported: ["authorization_code"],
        });
    });
});

describe("ChainedAsService wallet attestation settings", () => {
    it("keeps the chained server's status check mode", async () => {
        const service = Object.assign(
            Object.create(ChainedAsService.prototype) as ChainedAsService,
            {
                issuanceService: {
                    getIssuanceConfiguration: vi.fn().mockResolvedValue({
                        walletAttestationStatusCheckMode: "best_effort",
                        authorizationServers: [
                            {
                                type: "chained",
                                id: "chained",
                                upstream: {
                                    issuer: "https://upstream.example.org",
                                },
                                walletAttestationStatusCheckMode: "strict",
                            },
                        ],
                    }),
                },
            },
        );

        const config = await service.getChainedAsConfig("tenant-1");

        expect(config.walletAttestationStatusCheckMode).toBe("strict");
    });
});

describe("ChainedAsService upstream client secret", () => {
    function exchange(
        clientSecret: string | { secretRef: string },
        references: SecretReferences,
        tokenEndpoint = "https://idp.example/token",
        secretStore = memorySecretStore(),
    ) {
        const secrets = new SecretFieldValues(secretStore.repo, references);
        const exchanger = {
            exchange: vi.fn().mockResolvedValue({ accessToken: "a.b.c" }),
        };
        const service = Object.assign(
            Object.create(ChainedAsService.prototype),
            { oidcTokenExchanger: exchanger, secrets },
        ) as unknown as {
            exchangeUpstreamCode(...args: unknown[]): Promise<void>;
        };
        const run = service.exchangeUpstreamCode(
            { tenantId: "tenant-1", upstreamCodeVerifier: "v" },
            "code",
            {
                upstream: {
                    issuer: "https://idp.example",
                    clientId: "client",
                    clientSecret,
                },
            },
            { token_endpoint: tokenEndpoint },
            "https://eudiplo.example/callback",
        );
        return { run, exchanger };
    }

    it("sends no reference of the tenant's own, which needs a secret of the tenant", async () => {
        const { secrets, vault } = stubSecretReferences();
        vault.values.set("kv/eudiplo/tenant-1/idp#secret", "from-vault");
        const { run, exchanger } = exchange(
            "${vault:kv/eudiplo/tenant-1/idp#secret}",
            secrets,
        );

        await expect(run).rejects.toThrow(
            /only through a secret of the tenant/,
        );
        expect(exchanger.exchange).not.toHaveBeenCalled();
        expect(vault.reads).toBe(0);
    });

    describe("a secret of the tenant", () => {
        const FIELD =
            "IssuanceConfig:authorizationServers.*.upstream.clientSecret" as const;
        const store = (destinations: string[]) => {
            const secretStore = memorySecretStore();
            secretStore.put(
                "tenant-1",
                "idp",
                { source: { type: "stored" }, uses: [FIELD], destinations },
                "stored-secret",
            );
            return secretStore;
        };

        it("is sent to the token endpoint when the secret lists its origin", async () => {
            const { run, exchanger } = exchange(
                { secretRef: "idp" },
                new SecretReferences(),
                "https://idp.example/token",
                store(["https://idp.example"]),
            );

            await run;

            expect(exchanger.exchange).toHaveBeenCalledWith(
                expect.objectContaining({ clientSecret: "stored-secret" }),
            );
        });

        it("is not sent to a token endpoint on an origin the secret does not list", async () => {
            const { run, exchanger } = exchange(
                { secretRef: "idp" },
                new SecretReferences(),
                "https://tokens.other.example/token",
                store(["https://idp.example"]),
            );

            await expect(run).rejects.toThrow(
                /it may be sent only to https:\/\/idp\.example/,
            );
            expect(exchanger.exchange).not.toHaveBeenCalled();
        });

        it("is not sent when the secret lists the token endpoint's origin but not the issuer's", async () => {
            // The secret was narrowed after the configuration was stored.
            const { run, exchanger } = exchange(
                { secretRef: "idp" },
                new SecretReferences(),
                "https://tokens.other.example/token",
                store(["https://tokens.other.example"]),
            );

            await expect(run).rejects.toThrow(
                /it may be sent only to https:\/\/tokens\.other\.example/,
            );
            expect(exchanger.exchange).not.toHaveBeenCalled();
        });

        it("is not sent for a secret the tenant does not have", async () => {
            const { run, exchanger } = exchange(
                { secretRef: "idp" },
                new SecretReferences(),
            );

            await expect(run).rejects.toThrow("the tenant has no secret 'idp'");
            expect(exchanger.exchange).not.toHaveBeenCalled();
        });
    });

    it("sends a bound secret only when the token endpoint's origin is granted too", async () => {
        const { secrets, vault } = stubSecretReferences({
            tenants: {
                "tenant-1": {
                    bound: [
                        {
                            ref: "${vault:kv/operator/idp#secret}",
                            fields: [
                                "IssuanceConfig:authorizationServers.*.upstream.clientSecret",
                            ],
                            destinations: ["https://idp.example"],
                        },
                    ],
                },
            },
        });
        vault.values.set("kv/operator/idp#secret", "operator");
        const bound = "${vault:kv/operator/idp#secret}";

        const same = exchange(bound, secrets);
        await same.run;
        expect(same.exchanger.exchange).toHaveBeenCalledWith(
            expect.objectContaining({ clientSecret: "operator" }),
        );

        const elsewhere = exchange(
            bound,
            secrets,
            "https://attacker.example/token",
        );
        await expect(elsewhere.run).rejects.toThrow(/refused/);
        expect(elsewhere.exchanger.exchange).not.toHaveBeenCalled();
    });

    it("sends a literal secret as it is, and no secret of another tenant", async () => {
        const literal = exchange("literal", new SecretReferences());
        await literal.run;
        expect(literal.exchanger.exchange).toHaveBeenCalledWith(
            expect.objectContaining({ clientSecret: "literal" }),
        );

        const { secrets, vault } = stubSecretReferences();
        vault.values.set("kv/eudiplo/other/idp#secret", "foreign");
        const foreign = exchange(
            "${vault:kv/eudiplo/other/idp#secret}",
            secrets,
        );
        await expect(foreign.run).rejects.toThrow(/no grant of tenant/);
        expect(foreign.exchanger.exchange).not.toHaveBeenCalled();
        expect(vault.reads).toBe(0);
    });
});

describe("ChainedAsService refresh token rotation", () => {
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
    async function refreshable(
        claimsRemoved = false,
        offered = ["pid"],
        stored: Partial<ChainedAsSessionEntity> = {},
    ) {
        const id = randomUUID();
        await db.getRepository(ChainedAsSessionEntity).save({
            ...stored,
            id,
            tenantId: "tenant-1",
            status: ChainedAsSessionStatus.TOKEN_ISSUED,
            issuerState: "issuer-state",
            clientId: "wallet",
            redirectUri: "https://wallet.example/cb",
            expiresAt: new Date(Date.now() + 600_000),
            refreshToken: hashRefreshToken("refresh"),
            refreshTokenExpiresAt: new Date(Date.now() + 60_000),
        });
        const sessionRepository = new TypeOrmChainedAsSessionRepository(
            db.getRepository(ChainedAsSessionEntity),
        );
        const offerClaimsRemoved = {
            execute: vi.fn().mockResolvedValue(claimsRemoved),
        };
        const signJWT = vi.fn().mockResolvedValue("access-token");
        const recordQuietly = vi.fn();
        const service = Object.assign(
            Object.create(ChainedAsService.prototype) as ChainedAsService,
            {
                settings: { publicUrl: "https://issuer.example" },
                getChainedAsConfig: vi.fn().mockResolvedValue({}),
                sessionStore: {
                    getForTenant: vi.fn().mockResolvedValue({
                        credentialConfigurationIds: offered,
                    }),
                },
                disabledConfigurations: { disabledAmong: async () => [] },
                issuanceService: {
                    getIssuanceConfiguration: vi.fn().mockResolvedValue({}),
                },
                walletAttestationService: {
                    verifyWalletAttestation: vi.fn(),
                },
                traceService: { getSpan: vi.fn() },
                sessionRepository,
                // Refresh tokens are not sealed.
                hostedSealedRefresh: {
                    openForRefresh: vi.fn().mockResolvedValue(undefined),
                    sealFor: vi.fn().mockReturnValue(undefined),
                },
                offerClaimsRemoved,
                cryptoService: { getCallbackContext: vi.fn() },
                dpopProofs: { register: vi.fn() },
                keyChainService: {
                    resolveAuthorizationServerKeyChain: vi
                        .fn()
                        .mockResolvedValue({ id: "authorization-server" }),
                    signJWT,
                },
                events: { recordQuietly },
            },
        );
        return {
            id,
            service,
            sessionRepository,
            offerClaimsRemoved,
            signJWT,
            recordQuietly,
        };
    }

    it("refuses the refresh and drops the token once retention removed the claims of the issuance session", async () => {
        const { id, service, offerClaimsRemoved, signJWT, recordQuietly } =
            await refreshable(true);

        await expect(
            service.handleToken("tenant-1", {
                grant_type: "refresh_token",
                refresh_token: "refresh",
            } as ChainedAsTokenRequestDto),
        ).rejects.toMatchObject({
            status: 400,
            response: { error: "invalid_grant" },
        });
        expect(recordQuietly).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                type: "issuance.rejected",
                outcome: "failure",
                details: {
                    endpoint: "token",
                    error: "invalid_grant",
                    authorizationServer: "chained",
                },
            }),
        );
        expect(offerClaimsRemoved.execute).toHaveBeenCalledWith(
            "tenant-1",
            "issuer-state",
        );
        expect(signJWT).not.toHaveBeenCalled();
        const stored = await db
            .getRepository(ChainedAsSessionEntity)
            .findOneByOrFail({ id });
        expect(stored.refreshToken).toBeNull();
    });

    it("limits a session without a stored grant to its issuance session", async () => {
        const refresh = {
            grant_type: "refresh_token",
            refresh_token: "refresh",
        } as ChainedAsTokenRequestDto;
        const { service, signJWT } = await refreshable();
        await service.handleToken("tenant-1", refresh);
        expect(JSON.stringify(signJWT.mock.calls)).toContain(
            JSON.stringify([
                {
                    type: "openid_credential",
                    credential_configuration_id: "pid",
                    credential_identifiers: ["pid"],
                },
            ]),
        );
    });

    it("names the entry of the login in the refreshed token, not the first entry now", async () => {
        const refresh = {
            grant_type: "refresh_token",
            refresh_token: "refresh",
        } as ChainedAsTokenRequestDto;
        // Also once the upstream claims of the person are gone.
        const { service, signJWT } = await refreshable(false, ["pid"], {
            authorizationServerId: "first-login",
            authorizationServerUpstream: "https://kc.example",
            authorizationServerUpstreamClient: "eudiplo",
            upstreamIdTokenClaims: null,
        });
        (
            service as unknown as {
                getChainedAsConfig: ReturnType<typeof vi.fn>;
            }
        ).getChainedAsConfig.mockResolvedValue({ id: "second-login" });

        await service.handleToken("tenant-1", refresh);

        expect(signJWT.mock.calls[0][0]).toMatchObject({
            authorization_server_id: "first-login",
            authorization_server_upstream: "https://kc.example",
            authorization_server_upstream_client: "eudiplo",
        });
    });

    it("names no entry for a session stored before entries were recorded", async () => {
        const { service, signJWT } = await refreshable();

        await service.handleToken("tenant-1", {
            grant_type: "refresh_token",
            refresh_token: "refresh",
        } as ChainedAsTokenRequestDto);

        expect(signJWT.mock.calls[0][0]).not.toHaveProperty(
            "authorization_server_id",
        );
    });

    it("refuses a session without a stored grant whose issuance names no configuration", async () => {
        const { service, signJWT } = await refreshable(false, []);
        await expect(
            service.handleToken("tenant-1", {
                grant_type: "refresh_token",
                refresh_token: "refresh",
            } as ChainedAsTokenRequestDto),
        ).rejects.toMatchObject({
            status: 400,
            response: { error: "invalid_grant" },
        });
        expect(signJWT).not.toHaveBeenCalled();
    });

    it("refuses the refresh when the token is revoked while it runs", async () => {
        const { id, service, sessionRepository, signJWT } = await refreshable();
        // Revocation after the lookup, before the rotation is stored.
        signJWT.mockImplementation(async () => {
            await sessionRepository.revokeRefreshToken("tenant-1", id);
            return "access-token";
        });

        await expect(
            service.handleToken("tenant-1", {
                grant_type: "refresh_token",
                refresh_token: "refresh",
            } as ChainedAsTokenRequestDto),
        ).rejects.toMatchObject({
            status: 400,
            response: { error: "invalid_grant" },
        });
        const stored = await db
            .getRepository(ChainedAsSessionEntity)
            .findOneByOrFail({ id });
        expect(stored.refreshToken).toBeNull();
    });

    it.each([
        [{ lifetimeSeconds: 120 }, 120],
        [undefined, 3600],
    ])(
        "renews a sealed grant with the access token lifetime (%o)",
        async (token, lifetime) => {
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
                refreshTokenExpiresAt: new Date(Date.now() + 60_000),
            });
            const grant = { gid: id, cfg: ["pid"] };
            const renew = vi.fn().mockRejectedValue(new Error("stop"));
            const service = Object.assign(
                Object.create(ChainedAsService.prototype) as ChainedAsService,
                {
                    settings: { publicUrl: "https://issuer.example" },
                    getChainedAsConfig: vi
                        .fn()
                        .mockResolvedValue(token ? { token } : {}),
                    sessionStore: {
                        getForTenant: vi.fn().mockResolvedValue({
                            credentialConfigurationIds: ["pid"],
                        }),
                    },
                    disabledConfigurations: { disabledAmong: async () => [] },
                    issuanceService: {
                        getIssuanceConfiguration: vi.fn().mockResolvedValue({}),
                    },
                    walletAttestationService: {
                        verifyWalletAttestation: vi.fn(),
                    },
                    traceService: { getSpan: vi.fn() },
                    sessionRepository: new TypeOrmChainedAsSessionRepository(
                        db.getRepository(ChainedAsSessionEntity),
                    ),
                    hostedSealedRefresh: {
                        openForRefresh: vi.fn().mockResolvedValue(grant),
                        renew,
                    },
                    cryptoService: { getCallbackContext: vi.fn() },
                    dpopProofs: { register: vi.fn() },
                    events: { recordQuietly: vi.fn() },
                },
            );

            await expect(
                service.handleToken("tenant-1", {
                    grant_type: "refresh_token",
                    refresh_token: "refresh",
                } as ChainedAsTokenRequestDto),
            ).rejects.toThrow("stop");
            expect(renew).toHaveBeenCalledWith(
                grant,
                expect.objectContaining({ id }),
                lifetime,
            );
        },
    );
});

describe("ChainedAsService upstream claims", () => {
    /** The identity and the session log after a sign-in with these tokens. */
    async function signIn(accessTokenClaims: JWTPayload) {
        const { privateKey, publicKey } = await generateKeyPair("ES256");
        const jwk = await exportJWK(publicKey);
        const sign = (claims: JWTPayload) =>
            new SignJWT({ iss: "https://idp", sub: "alice", ...claims })
                .setProtectedHeader({ alg: "ES256" })
                .setIssuedAt()
                .setExpirationTime("5m")
                .sign(privateKey);
        const session = {
            tenantId: "tenant-1",
            issuerState: "issuance-session",
            upstreamNonce: "nonce",
            accessTokenJti: "token",
        };
        const logNote = vi.fn();
        const service = Object.assign(
            Object.create(ChainedAsService.prototype),
            {
                logger: { warn: vi.fn() },
                sessionLog: { logNote },
                cryptoService: { allowedSkewInSeconds: 5 },
                oidcKeyResolver: {
                    keysAt: () => createLocalJWKSet({ keys: [jwk] }),
                },
                sessionRepository: {
                    findTokenIssued: vi.fn().mockResolvedValue([session]),
                },
            },
        ) as unknown as ChainedAsService & {
            keepUpstreamClaims(...args: unknown[]): Promise<void>;
        };
        await service.keepUpstreamClaims(
            session,
            {
                idToken: await sign({
                    aud: "client",
                    nonce: "nonce",
                    name: "Alice",
                }),
                accessToken: await sign(accessTokenClaims),
            },
            { issuer: "https://idp", clientId: "client" },
            { jwks_uri: "https://idp/jwks" },
        );
        const identity = await service.getUpstreamIdentity(
            "tenant-1",
            "issuance-session",
            { jti: "token" },
        );
        return { identity, logNote };
    }

    it("merges the ID token over the verified access token", async () => {
        const { identity, logNote } = await signIn({
            name: "From the access token",
            roles: ["member"],
        });

        expect(identity).toMatchObject({
            iss: "https://idp",
            sub: "alice",
            token_claims: { name: "Alice", roles: ["member"] },
        });
        expect(logNote).not.toHaveBeenCalled();
    });

    it("leaves out an access token that fails the checks, and notes why", async () => {
        const { identity, logNote } = await signIn({
            sub: "bob",
            roles: ["admin"],
        });

        expect(identity?.sub).toBe("alice");
        expect(identity?.token_claims).not.toHaveProperty("roles");
        expect(logNote).toHaveBeenCalledExactlyOnceWith(
            { sessionId: "issuance-session", tenantId: "tenant-1" },
            expect.stringContaining("names another user (sub)"),
        );
    });
});

describe("ChainedAsService failed upstream sign-in", () => {
    it("shows in the log of the issuance session, once", async () => {
        const session = {
            id: "chained-session",
            tenantId: "tenant-1",
            issuerState: "issuance-session",
            status: "pending_upstream_callback",
            redirectUri: "https://wallet.example/cb",
        };
        const logFailedAuthorization = vi.fn();
        const service = Object.assign(
            Object.create(ChainedAsService.prototype) as ChainedAsService,
            {
                logger: { warn: vi.fn() },
                sessionRepository: {
                    findByUpstreamState: vi.fn().mockResolvedValue(session),
                    // Ended by the first callback.
                    expireIfStatus: vi
                        .fn()
                        .mockResolvedValueOnce(true)
                        .mockResolvedValue(false),
                },
                sessionLog: { logFailedAuthorization },
            },
        );
        const callback = () =>
            service.handleUpstreamCallback(
                "tenant-1",
                "",
                "state",
                "access_denied",
                "User cancelled",
            );

        await callback();
        await callback();

        expect(logFailedAuthorization).toHaveBeenCalledExactlyOnceWith(
            { sessionId: "issuance-session", tenantId: "tenant-1" },
            "Sign-in at the upstream provider failed: access_denied: User cancelled",
        );
    });

    it("shows a failed code exchange with its reason", async () => {
        const logFailedAuthorization = vi.fn();
        const service = Object.assign(
            Object.create(ChainedAsService.prototype) as ChainedAsService,
            {
                logger: { warn: vi.fn(), error: vi.fn() },
                traceService: { getSpan: () => undefined },
                settings: { publicUrl: "https://issuer.example" },
                sessionRepository: {
                    findByUpstreamState: vi.fn().mockResolvedValue({
                        id: "chained-session",
                        tenantId: "tenant-1",
                        issuerState: "issuance-session",
                        status: "pending_upstream_callback",
                        redirectUri: "https://wallet.example/cb",
                        expiresAt: new Date(Date.now() + 60_000),
                    }),
                    expireIfStatus: vi.fn().mockResolvedValue(true),
                },
                sessionLog: { logFailedAuthorization },
                getChainedAsConfig: vi.fn().mockResolvedValue({
                    upstream: { issuer: "https://idp.example" },
                }),
                getUpstreamDiscovery: vi.fn().mockResolvedValue({}),
                exchangeUpstreamCode: vi
                    .fn()
                    .mockRejectedValue(new Error("HTTP 401")),
            },
        );

        const location = await service.handleUpstreamCallback(
            "tenant-1",
            "code",
            "state",
        );

        expect(new URL(location).searchParams.get("error")).toBe(
            "server_error",
        );
        expect(logFailedAuthorization).toHaveBeenCalledExactlyOnceWith(
            { sessionId: "issuance-session", tenantId: "tenant-1" },
            expect.stringContaining("HTTP 401"),
        );
    });
});
