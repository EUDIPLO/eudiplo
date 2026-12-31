import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
    BadRequestException,
    Inject,
    Injectable,
    Logger,
    NotFoundException,
    Optional,
} from "@nestjs/common";
import { MetricService, TraceService } from "nestjs-otel";
import { v4 } from "uuid";
import { CryptoService } from "../../../../../crypto/crypto.service.js";
import { KeyChainService } from "../../../../../crypto/key/key-chain.service.js";
import {
    EVENT_RECORDER,
    type EventRecorder,
    NO_EVENTS,
} from "../../../../../event-register/ports/event-recorder.js";
import {
    SECRET_FIELD_VALUES,
    type SecretFieldValues,
} from "../../../../../platform/secrets/tenant-secrets/application/secret-field-values.js";
import { CreateSession } from "../../../../../session/application/create-session.js";
import { OfferClaimsRemoved } from "../../../../../session/application/offer-claims-removed.js";
import { SessionStore } from "../../../../../session/application/session-store.js";
import type { SessionUpdate } from "../../../../../session/domain/session-data.js";
import { SessionLoggerService } from "../../../../../session/logging/session-logger.service.js";
import { FederationTrustService } from "../../../../../trust/federation-trust.service.js";
import { FederationTrustSource } from "../../../../../trust/types.js";
import { WalletAttestationService } from "../../../../../trust/wallet-attestation.service.js";
import type { TrustListRef } from "../../../../../verifier/presentations/entities/presentation-config.entity.js";
import { AuthorizationIdentity } from "../../../../configuration/credentials/domain/authorization-identity.js";
import { upstreamClientSecretUse } from "../../../../configuration/issuance/domain/upstream-client-secret.js";
import type { ChainedAsConfig } from "../../../../configuration/issuance/dto/chained-as-config.dto.js";
import { IssuanceService } from "../../../../configuration/issuance/issuance.service.js";
import { hostedJwksUri } from "../../domain/authorization-server-endpoint.js";
import {
    tokenErrorResponse,
    toOAuthHttpError,
} from "../../exceptions/token-error.exception.js";
import {
    OID4VCI_SETTINGS,
    type Oid4vciSettings,
} from "../../oid4vci-settings.js";
import {
    DISABLED_CREDENTIAL_CONFIGURATIONS,
    type DisabledCredentialConfigurations,
    NONE_DISABLED,
} from "../../ports/disabled-credential-configurations.js";
import {
    DPOP_PROOF_REPLAY_REGISTRY,
    type DpopProofReplayRegistry,
} from "../../ports/dpop-proof-replay-registry.js";
import {
    UNKNOWN_CREDENTIAL_CONFIGURATIONS,
    type UnknownCredentialConfigurations,
} from "../../ports/unknown-credential-configurations.js";
import { assertNoDisabledGrant } from "../application/assert-no-disabled-grant.js";
import { HostedSealedRefresh } from "../application/hosted-sealed-refresh.js";
import {
    offerOfPushedRequest,
    verifyRecordedClientAttestation,
} from "../application/record-client-attestation.js";
import {
    redeemableIssuance,
    updateRedeemableIssuance,
} from "../application/redeem-offer.js";
import {
    checkedPushedAuthorizationOffer,
    hostedAuthorizationDetails,
} from "../application/requested-credential-configurations.js";
import { InvalidIssuerState } from "../application/resolve-issuer-state.js";
import {
    assertWalletInitiatedAllowed,
    keepWalletInitiatedIssuanceForCode,
    startWalletInitiatedIssuance,
} from "../application/wallet-initiated-issuance.js";
import {
    type AccessTokenOrigin,
    AUTHORIZATION_SERVER_ID_CLAIM,
    AUTHORIZATION_SERVER_UPSTREAM_CLAIM,
    AUTHORIZATION_SERVER_UPSTREAM_CLIENT_CLAIM,
    heldByAuthorizationServer,
    sessionOfAccessToken,
} from "../domain/chained-as-session.js";
import { OAuthError } from "../domain/oauth-error.js";
import { CHAINED_SERVER, looksSealed } from "../domain/sealed-refresh-grant.js";
import {
    hashAuthorizationCode,
    hostedAccessTokenLifetimeSeconds,
    refreshTokenPolicy,
} from "../domain/token-grant-rules.js";
import {
    CHAINED_AS_SESSION_REPOSITORY,
    type ChainedAsSessionRepository,
} from "../ports/chained-as-session.repository.js";
import {
    assertPkceCodeChallenge,
    assertRefreshKeepsIssuanceClaims,
    assertTokenRequestSessionValid,
    buildAccessTokenPayload,
    buildAuthorizationCodeRedirect,
    buildAuthorizationErrorRedirect,
    buildAuthorizationServerMetadata,
    buildWalletAttestationMetadata,
    type ChainedAsDpopVerification,
    ChainedAsParRequestDto,
    ChainedAsParResponseDto,
    type ChainedAsSession,
    ChainedAsSessionStatus,
    ChainedAsTokenRequestDto,
    ChainedAsTokenResponseDto,
    DEFAULT_DPOP_SIGNING_ALG_VALUES_SUPPORTED,
    grantedTokenResponse,
    issueRefreshTokenIfEnabled,
    persistTokenRequestSession,
    recordingTokenRejection,
    resolveSessionForTokenRequest,
    resolveTokenBinding,
    resolveWalletAttestationPolicy,
    retainSessionForIssuedTokens,
    type TokenRequestSubject,
    verifyChainedAsDpopProof,
} from "../shared/index.js";
import {
    assertDiscoveryDocument,
    UpstreamSignInRefused,
    verifiedAccessTokenClaims,
    verifiedIdTokenClaims,
} from "./application/verify-upstream-tokens.js";
import {
    OIDC_DISCOVERY_RESOLVER,
    type OidcDiscoveryDocument,
    type OidcDiscoveryResolver,
} from "./ports/oidc-discovery-resolver.js";
import {
    OIDC_KEY_RESOLVER,
    type OidcKeyResolver,
} from "./ports/oidc-key-resolver.js";
import {
    OIDC_TOKEN_EXCHANGER,
    type OidcTokenExchangeResult,
    type OidcTokenExchanger,
} from "./ports/oidc-token-exchanger.js";

/** The chained server entry of the issuance configuration, as this service uses it. */
type HostedChainedAsConfig = ChainedAsConfig & {
    /** The configured entry that the chained server uses. */
    id: string;
    walletInitiatedRedirectUris?: string[];
};

/**
 * Service implementing Chained Authorization Server functionality.
 *
 * In Chained AS mode, EUDIPLO acts as an OAuth Authorization Server facade:
 * - Receives OAuth requests from wallets
 * - Delegates user authentication to an upstream OIDC provider
 * - Issues its own access tokens containing issuer_state
 *
 * This enables session correlation without requiring modifications to
 * the upstream OIDC provider (e.g., Keycloak).
 */
@Injectable()
export class ChainedAsService {
    private readonly logger = new Logger(ChainedAsService.name);

    /** Cache for upstream OIDC discovery documents */
    private readonly discoveryCache = new Map<
        string,
        { doc: OidcDiscoveryDocument; fetchedAt: number; expiresAt: number }
    >();
    private readonly inFlightDiscoveryRequests = new Map<
        string,
        Promise<OidcDiscoveryDocument>
    >();

    private readonly discoveryHitsCounter;
    private readonly discoveryMissesCounter;
    private readonly discoveryStaleCounter;
    private readonly discoveryFetchesCounter;

    clearDiscoveryCache(): void {
        this.discoveryCache.clear();
        this.inFlightDiscoveryRequests.clear();
    }

    /** Request URI prefix for PAR responses */
    private readonly REQUEST_URI_PREFIX = "urn:ietf:params:oauth:request_uri:";

    /** Default session lifetime in seconds */
    private readonly SESSION_LIFETIME_SECONDS = 600;

    /** Default authorization code lifetime in seconds */
    private readonly AUTH_CODE_LIFETIME_SECONDS = 300;

    constructor(
        @Inject(OID4VCI_SETTINGS) private readonly settings: Oid4vciSettings,
        @Inject(OIDC_DISCOVERY_RESOLVER)
        private readonly oidcDiscoveryResolver: OidcDiscoveryResolver,
        @Inject(OIDC_TOKEN_EXCHANGER)
        private readonly oidcTokenExchanger: OidcTokenExchanger,
        @Inject(OIDC_KEY_RESOLVER)
        private readonly oidcKeyResolver: OidcKeyResolver,
        private readonly keyChainService: KeyChainService,
        private readonly createSession: CreateSession,
        private readonly sessionStore: SessionStore,
        private readonly issuanceService: IssuanceService,
        private readonly federationTrustService: FederationTrustService,
        private readonly walletAttestationService: WalletAttestationService,
        private readonly traceService: TraceService,
        @Inject(CHAINED_AS_SESSION_REPOSITORY)
        private readonly sessionRepository: ChainedAsSessionRepository,
        private readonly cryptoService: CryptoService,
        @Inject(DPOP_PROOF_REPLAY_REGISTRY)
        private readonly dpopProofs: DpopProofReplayRegistry,
        @Inject(SECRET_FIELD_VALUES)
        private readonly secrets: SecretFieldValues,
        @Inject(UNKNOWN_CREDENTIAL_CONFIGURATIONS)
        private readonly unknownConfigurations: UnknownCredentialConfigurations,
        private readonly hostedSealedRefresh: HostedSealedRefresh,
        private readonly offerClaimsRemoved: OfferClaimsRemoved,
        private readonly sessionLog: SessionLoggerService,
        @Optional() private readonly metricService?: MetricService,
        @Inject(EVENT_RECORDER)
        private readonly events: EventRecorder = NO_EVENTS,
        @Inject(DISABLED_CREDENTIAL_CONFIGURATIONS)
        private readonly disabledConfigurations: DisabledCredentialConfigurations = NONE_DISABLED,
    ) {
        this.discoveryHitsCounter = this.metricService?.getCounter(
            "chained_as_discovery_cache_hits_total",
            {
                description:
                    "Total hits on Chained AS upstream discovery cache",
            },
        );
        this.discoveryMissesCounter = this.metricService?.getCounter(
            "chained_as_discovery_cache_misses_total",
            {
                description:
                    "Total misses on Chained AS upstream discovery cache",
            },
        );
        this.discoveryStaleCounter = this.metricService?.getCounter(
            "chained_as_discovery_cache_stale_total",
            {
                description:
                    "Total stale hits on Chained AS upstream discovery cache",
            },
        );
        this.discoveryFetchesCounter = this.metricService?.getCounter(
            "chained_as_discovery_fetches_total",
            {
                description:
                    "Total outbound Chained AS upstream discovery fetches",
            },
        );
    }

    /**
     * Get the base URL for this tenant's Chained AS.
     */
    private getChainedAsBaseUrl(tenantId: string): string {
        const publicUrl = this.settings.publicUrl;
        return `${publicUrl}/issuers/${tenantId}/chained-as`;
    }

    /** Verification of DPoP proofs sent to this tenant's Chained AS. */
    private dpopVerification(tenantId: string): ChainedAsDpopVerification {
        return {
            issuer: this.getChainedAsBaseUrl(tenantId),
            callbacks: this.cryptoService.getCallbackContext(tenantId),
            replayRegistry: this.dpopProofs,
        };
    }

    /**
     * Get the Chained AS configuration for a tenant.
     * @throws NotFoundException if chained AS is not configured or not enabled
     */
    async getChainedAsConfig(tenantId: string): Promise<HostedChainedAsConfig> {
        const issuanceConfig =
            await this.issuanceService.getIssuanceConfiguration(tenantId);

        type ChainedServerConfig = {
            id: string;
            enabled?: boolean;
            type: "chained";
            upstream: ChainedAsConfig["upstream"];
            token?: NonNullable<ChainedAsConfig["token"]>;
            requireDPoP?: NonNullable<ChainedAsConfig["requireDPoP"]>;
            walletInitiatedRedirectUris?: string[];
            walletAttestationRequired?: NonNullable<
                ChainedAsConfig["walletAttestationRequired"]
            >;
            walletProviderTrustLists?: TrustListRef[];
            walletAttestationStatusCheckMode?: NonNullable<
                ChainedAsConfig["walletAttestationStatusCheckMode"]
            >;
        };

        const chainedServer = (issuanceConfig.authorizationServers ?? []).find(
            (server): server is ChainedServerConfig => {
                const candidate = server as Partial<ChainedServerConfig>;
                return (
                    server.enabled !== false &&
                    server.type === "chained" &&
                    typeof candidate.id === "string" &&
                    candidate.id.length > 0 &&
                    !!candidate.upstream
                );
            },
        );

        if (chainedServer) {
            return {
                id: chainedServer.id,
                enabled: true,
                upstream: chainedServer.upstream,
                token: chainedServer.token,
                requireDPoP: chainedServer.requireDPoP,
                walletInitiatedRedirectUris:
                    chainedServer.walletInitiatedRedirectUris,
                walletAttestationRequired:
                    chainedServer.walletAttestationRequired,
                walletProviderTrustLists:
                    chainedServer.walletProviderTrustLists,
                walletAttestationStatusCheckMode:
                    chainedServer.walletAttestationStatusCheckMode,
            } as HostedChainedAsConfig;
        }

        throw new NotFoundException(
            "Chained Authorization Server is not enabled for this tenant",
        );
    }

    /**
     * Fetch the OIDC discovery document from an upstream provider.
     * Results are cached for 5 minutes.
     * @throws UpstreamSignInRefused if the document is not the issuer's
     */
    async getUpstreamDiscovery(
        tenantId: string,
        issuer: string,
    ): Promise<OidcDiscoveryDocument> {
        const issuanceConfig =
            await this.issuanceService.getIssuanceConfiguration(tenantId);
        const federationTrustSource =
            issuanceConfig.federation &&
            issuanceConfig.federation.trustAnchors?.length
                ? ({
                      tenantId,
                      mode: issuanceConfig.federation.mode,
                      entityId: issuanceConfig.federation.entityId,
                      trustAnchors: issuanceConfig.federation.trustAnchors,
                      cacheTtlSeconds:
                          issuanceConfig.federation.cacheTtlSeconds,
                      enforceSigningPolicy:
                          issuanceConfig.federation.enforceSigningPolicy,
                  } as FederationTrustSource)
                : undefined;

        await this.assertFederationTrustForUpstreamIssuer(
            issuer,
            federationTrustSource,
        );

        const now = Date.now();
        const cached = this.discoveryCache.get(issuer);
        if (cached && cached.expiresAt > now) {
            this.discoveryHitsCounter?.add(1, { issuer });
            this.logger.debug(`OIDC discovery cache hit for ${issuer}`);
            return cached.doc;
        }

        const inFlight = this.inFlightDiscoveryRequests.get(issuer);
        if (inFlight) {
            this.logger.debug(
                `Deduplicating in-flight OIDC discovery fetch for ${issuer}`,
            );
            return inFlight;
        }

        this.discoveryMissesCounter?.add(1, { issuer });

        const fetchPromise = (async (): Promise<OidcDiscoveryDocument> => {
            this.discoveryFetchesCounter?.add(1, { issuer });

            try {
                const doc = await this.oidcDiscoveryResolver.resolve(issuer);
                assertDiscoveryDocument(doc, issuer);
                // Cache for 5 minutes
                this.discoveryCache.set(issuer, {
                    doc,
                    fetchedAt: Date.now(),
                    expiresAt: Date.now() + 5 * 60 * 1000,
                });

                return doc;
            } catch (error) {
                // The provider answered: an older document does not replace it.
                if (error instanceof UpstreamSignInRefused) throw error;
                if (cached && now - cached.fetchedAt <= 60 * 60 * 1000) {
                    this.discoveryStaleCounter?.add(1, { issuer });
                    this.logger.warn(
                        `Failed to fetch OIDC discovery from ${issuer}, returning stale discovery document: ${String(error)}`,
                    );
                    return cached.doc;
                }
                this.logger.error(
                    `Failed to fetch OIDC discovery from ${issuer}`,
                    error,
                );
                throw new BadRequestException(
                    "Failed to fetch upstream OIDC configuration",
                );
            }
        })();

        this.inFlightDiscoveryRequests.set(issuer, fetchPromise);

        try {
            return await fetchPromise;
        } finally {
            this.inFlightDiscoveryRequests.delete(issuer);
        }
    }

    private async assertFederationTrustForUpstreamIssuer(
        upstreamIssuer: string,
        federationTrustSource?: FederationTrustSource,
    ): Promise<void> {
        if (!federationTrustSource) {
            return;
        }

        const mode = this.federationTrustService.getMode(federationTrustSource);
        if (mode === "lote-only") {
            return;
        }

        const trustEvaluation =
            await this.federationTrustService.evaluateAuthorizationServerTrust(
                upstreamIssuer,
                federationTrustSource,
            );

        if (!trustEvaluation.trusted) {
            throw new BadRequestException(
                `Upstream issuer is not trusted by OpenID Federation policy: ${trustEvaluation.reason}`,
            );
        }
    }

    /**
     * Handle a Pushed Authorization Request (PAR).
     * Creates a session and returns a request_uri for the authorize endpoint.
     */
    async handlePar(
        tenantId: string,
        request: ChainedAsParRequestDto,
        dpopJwt?: string,
        clientAttestation?: {
            clientAttestationJwt: string;
            clientAttestationPopJwt: string;
        },
    ): Promise<ChainedAsParResponseDto> {
        // Validate configuration
        const config = await this.getChainedAsConfig(tenantId);
        const issuanceConfig =
            await this.issuanceService.getIssuanceConfiguration(tenantId);

        // Validate response_type
        if (request.response_type !== "code") {
            throw tokenErrorResponse(
                new OAuthError(
                    "unsupported_response_type",
                    'Invalid response_type, must be "code"',
                ),
            );
        }

        // PKCE with S256 is mandatory (HAIP 1.0 Section 4)
        assertPkceCodeChallenge(
            request.code_challenge,
            request.code_challenge_method,
        );

        // Verify wallet attestation if provided or required
        const chainedAsUrl = this.getChainedAsBaseUrl(tenantId);
        const walletAttestationPolicy = resolveWalletAttestationPolicy(
            issuanceConfig,
            config,
        );

        // An accepted attestation is recorded at the token endpoint only:
        // a wallet can push requests for an offer without limit.
        await verifyRecordedClientAttestation({
            events: this.events,
            tenantId,
            endpoint: "par",
            authorizationServer: "chained",
            attestationJwt: clientAttestation?.clientAttestationJwt,
            verify: () =>
                this.walletAttestationService.verifyWalletAttestation(
                    tenantId,
                    clientAttestation,
                    chainedAsUrl,
                    walletAttestationPolicy.walletAttestationRequired,
                    walletAttestationPolicy.walletProviderTrustLists,
                    walletAttestationPolicy.walletAttestationStatusCheckMode,
                ),
            findSubject: () =>
                offerOfPushedRequest(
                    this.sessionStore,
                    tenantId,
                    request.issuer_state,
                ),
            context: `chained AS PAR of tenant ${tenantId}`,
            replay: {
                registry: this.dpopProofs,
                attestation: clientAttestation,
            },
        }).catch((error) => {
            throw toOAuthHttpError(error, this.logger);
        });

        // The offer's session ID correlates the authorization with the offer.
        // The token covers the configurations named here, so one the wallet
        // may not get is refused now. Checked before the DPoP proof, whose
        // verification records its jti: a refused request leaves it unused.
        let checked: Awaited<
            ReturnType<typeof checkedPushedAuthorizationOffer>
        >;
        try {
            assertWalletInitiatedAllowed(config, request);
            checked = await checkedPushedAuthorizationOffer(
                this.sessionStore,
                this.unknownConfigurations,
                tenantId,
                config.id,
                request,
            );
        } catch (error) {
            if (error instanceof InvalidIssuerState)
                throw tokenErrorResponse(
                    new OAuthError("invalid_request", error.message),
                );
            throw toOAuthHttpError(error, this.logger);
        }
        // RFC 9449 Section 10: a valid DPoP proof binds the code to its key.
        const dpopJkt = await verifyChainedAsDpopProof(
            this.dpopVerification(tenantId),
            "par",
            dpopJwt,
            { required: !!config.requireDPoP },
        );

        // A wallet-initiated request gets an issuance session of its own.
        const issuerState =
            checked.offerId ??
            (await startWalletInitiatedIssuance(
                this.createSession,
                tenantId,
                checked.authorizationDetails,
                this.SESSION_LIFETIME_SECONDS + this.AUTH_CODE_LIFETIME_SECONDS,
            ));

        // Create the session
        const sessionId = v4();
        const expiresAt = new Date(
            Date.now() + this.SESSION_LIFETIME_SECONDS * 1000,
        );

        const session = this.sessionRepository.create({
            id: sessionId,
            tenantId,
            status: ChainedAsSessionStatus.PENDING_AUTHORIZE,
            issuerState,
            authorizationServer: CHAINED_SERVER,
            clientId: request.client_id,
            redirectUri: request.redirect_uri,
            codeChallenge: request.code_challenge,
            codeChallengeMethod: request.code_challenge_method,
            walletState: request.state,
            scope: checked.scope,
            authorizationDetails: checked.authorizationDetails,
            dpopJkt,
            expiresAt,
        });

        await this.sessionRepository.save(session);

        // Add session context to span for trace correlation
        this.traceService.getSpan()?.setAttributes({
            "session.id": issuerState,
            "chained_as.session.id": sessionId,
            "session.tenantId": tenantId,
            "chained_as.endpoint": "par",
        });

        this.logger.debug(
            `Created Chained AS PAR session ${sessionId} for tenant ${tenantId}`,
        );

        return {
            request_uri: `${this.REQUEST_URI_PREFIX}${sessionId}`,
            expires_in: this.SESSION_LIFETIME_SECONDS,
        };
    }

    /**
     * Handle the authorize endpoint.
     * Validates the request_uri and redirects to the upstream OIDC provider.
     */
    async handleAuthorize(
        tenantId: string,
        clientId: string,
        requestUri: string,
    ): Promise<string> {
        // Validate configuration
        const config = await this.getChainedAsConfig(tenantId);

        if (!config.upstream) {
            throw new BadRequestException(
                "Upstream OIDC provider not configured",
            );
        }

        // Extract session ID from request_uri
        if (!requestUri.startsWith(this.REQUEST_URI_PREFIX)) {
            throw new BadRequestException("Invalid request_uri format");
        }
        const sessionId = requestUri.slice(this.REQUEST_URI_PREFIX.length);

        // Find the session
        const session = await this.sessionRepository.findForTenant(
            tenantId,
            sessionId,
            ChainedAsSessionStatus.PENDING_AUTHORIZE,
        );

        if (!session || !heldByAuthorizationServer(session, CHAINED_SERVER)) {
            throw new BadRequestException("Invalid or expired request_uri");
        }

        // Add session context to span for trace correlation
        this.traceService.getSpan()?.setAttributes({
            "session.id": session.issuerState,
            "chained_as.session.id": sessionId,
            "session.tenantId": tenantId,
            "chained_as.endpoint": "authorize",
        });

        // Verify client_id matches
        if (session.clientId !== clientId) {
            throw new BadRequestException("Client ID mismatch");
        }

        // Check expiration
        if (session.expiresAt < new Date()) {
            await this.sessionRepository.expireIfStatus(
                session.tenantId,
                session.id,
                session.status,
            );
            throw new BadRequestException("Session expired");
        }

        // Fetch upstream discovery
        let discovery: OidcDiscoveryDocument;
        try {
            discovery = await this.getUpstreamDiscovery(
                tenantId,
                config.upstream.issuer,
            );
        } catch (error) {
            if (!(error instanceof UpstreamSignInRefused)) throw error;
            return this.endFailedSignIn(session, error);
        }

        // Generate state, nonce, and PKCE for upstream request
        const upstreamState = randomUUID();
        const upstreamNonce = randomUUID();
        const upstreamCodeVerifier = randomBytes(32).toString("base64url");
        const upstreamCodeChallenge = createHash("sha256")
            .update(upstreamCodeVerifier)
            .digest("base64url");

        // Update session with upstream parameters
        session.status = ChainedAsSessionStatus.PENDING_UPSTREAM_CALLBACK;
        session.upstreamState = upstreamState;
        session.upstreamNonce = upstreamNonce;
        session.upstreamCodeVerifier = upstreamCodeVerifier;
        await this.sessionRepository.save(session);

        // Build upstream authorization URL
        const callbackUrl = `${this.getChainedAsBaseUrl(tenantId)}/callback`;
        const upstreamScopes = config.upstream.scopes || ["openid"];

        const authUrl = new URL(discovery.authorization_endpoint);
        authUrl.searchParams.set("response_type", "code");
        authUrl.searchParams.set("client_id", config.upstream.clientId);
        authUrl.searchParams.set("redirect_uri", callbackUrl);
        authUrl.searchParams.set("scope", upstreamScopes.join(" "));
        authUrl.searchParams.set("state", upstreamState);
        authUrl.searchParams.set("nonce", upstreamNonce);
        authUrl.searchParams.set("code_challenge", upstreamCodeChallenge);
        authUrl.searchParams.set("code_challenge_method", "S256");

        this.logger.debug(
            `Redirecting to upstream OIDC: ${authUrl.origin}${authUrl.pathname}`,
        );

        return authUrl.toString();
    }

    /**
     * Build error redirect URL for wallet.
     */
    /**
     * Handle upstream OIDC error in callback.
     */
    private async handleUpstreamError(
        tenantId: string,
        state: string,
        error: string,
        errorDescription?: string,
    ): Promise<string> {
        this.logger.warn(`Upstream OIDC error: ${error} - ${errorDescription}`);
        // Only a login under way: an error replayed for a session that
        // already has its code or token must not end it.
        const session = await this.sessionRepository.findByUpstreamState(
            tenantId,
            state,
            ChainedAsSessionStatus.PENDING_UPSTREAM_CALLBACK,
        );
        if (session) {
            const ended = await this.sessionRepository.expireIfStatus(
                session.tenantId,
                session.id,
                session.status,
            );
            // The browser can repeat the callback; it is logged once.
            if (ended)
                this.logUpstreamFailure(
                    session,
                    errorDescription ? `${error}: ${errorDescription}` : error,
                );
            return buildAuthorizationErrorRedirect(
                session.redirectUri,
                error,
                errorDescription,
                session.walletState,
            );
        }
        throw new BadRequestException("Invalid callback state");
    }

    /** Shows a failed upstream sign-in in the log of the issuance session. */
    private logUpstreamFailure(session: ChainedAsSession, reason: string) {
        this.sessionLog.logFailedAuthorization(
            { sessionId: session.issuerState, tenantId: session.tenantId },
            `Sign-in at the upstream provider failed: ${reason}`,
        );
    }

    /** Ends the authorization; the wallet does not learn the reason. */
    private async endFailedSignIn(
        session: ChainedAsSession,
        error: unknown,
    ): Promise<string> {
        const refused = error instanceof UpstreamSignInRefused;
        const reason = error instanceof Error ? error.message : String(error);
        if (refused)
            this.logger.warn(
                `Refused the upstream sign-in of tenant ${session.tenantId}: ${reason}`,
            );
        else this.logger.error("Failed to exchange code at upstream", error);
        const ended = await this.sessionRepository.expireIfStatus(
            session.tenantId,
            session.id,
            session.status,
        );
        if (ended) this.logUpstreamFailure(session, reason);
        return buildAuthorizationErrorRedirect(
            session.redirectUri,
            "server_error",
            refused
                ? "The sign-in at the upstream provider could not be verified"
                : "Failed to exchange code with upstream provider",
            session.walletState,
        );
    }

    /**
     * Exchange authorization code with upstream OIDC provider.
     */
    private async exchangeUpstreamCode(
        session: ChainedAsSession,
        code: string,
        config: ChainedAsConfig,
        discovery: OidcDiscoveryDocument,
        callbackUrl: string,
    ): Promise<OidcTokenExchangeResult> {
        const upstream = config.upstream!;
        const use = (destination: string) =>
            upstreamClientSecretUse(session.tenantId, destination);
        let clientSecret: string | undefined;
        if (upstream.clientSecret) {
            // The client secret may name a secret of the tenant or be a
            // secret reference. It goes to the token endpoint the discovery
            // document names, which may lie on another origin than the
            // issuer: a secret limited to origins must allow both.
            await this.secrets.assertAllowed(
                upstream.clientSecret,
                use(discovery.token_endpoint),
            );
            clientSecret = (
                await this.secrets.valueOf(
                    upstream.clientSecret,
                    use(upstream.issuer),
                )
            ).reveal();
        }
        return this.oidcTokenExchanger.exchange({
            tokenEndpoint: discovery.token_endpoint,
            code,
            redirectUri: callbackUrl,
            clientId: upstream.clientId,
            clientSecret,
            codeVerifier: session.upstreamCodeVerifier,
        });
    }

    /**
     * Keeps the claims of the upstream tokens that pass the checks.
     * @throws UpstreamSignInRefused if the ID token does not
     */
    private async keepUpstreamClaims(
        session: ChainedAsSession,
        tokens: OidcTokenExchangeResult,
        upstream: NonNullable<ChainedAsConfig["upstream"]>,
        discovery: OidcDiscoveryDocument,
    ): Promise<void> {
        const checks = {
            issuer: upstream.issuer,
            clientId: upstream.clientId,
            keys: this.oidcKeyResolver.keysAt(discovery.jwks_uri),
            clockToleranceSeconds: this.cryptoService.allowedSkewInSeconds,
        };
        const idTokenClaims = await verifiedIdTokenClaims(
            tokens.idToken,
            session.upstreamNonce,
            checks,
        );
        const accessToken = await verifiedAccessTokenClaims(
            tokens.accessToken,
            idTokenClaims.sub,
            checks,
        );
        if (accessToken.ignored) {
            const note = `Claims of the upstream access token are not used: ${accessToken.ignored}`;
            this.logger.warn(`${note} (tenant ${session.tenantId})`);
            this.sessionLog.logNote(
                { sessionId: session.issuerState, tenantId: session.tenantId },
                note,
            );
        }
        session.upstreamIdTokenClaims = idTokenClaims;
        session.upstreamAccessTokenClaims = accessToken.claims ?? {};
    }

    /**
     * Handle the callback from the upstream OIDC provider.
     * Exchanges the code for tokens and redirects back to the wallet.
     */
    async handleUpstreamCallback(
        tenantId: string,
        code: string,
        state: string,
        error?: string,
        errorDescription?: string,
    ): Promise<string> {
        if (error) {
            return this.handleUpstreamError(
                tenantId,
                state,
                error,
                errorDescription,
            );
        }

        const session = await this.sessionRepository.findByUpstreamState(
            tenantId,
            state,
            ChainedAsSessionStatus.PENDING_UPSTREAM_CALLBACK,
        );

        if (!session) {
            throw new BadRequestException("Invalid or expired callback state");
        }

        // Add session context to span for trace correlation
        this.traceService.getSpan()?.setAttributes({
            "session.id": session.issuerState,
            "chained_as.session.id": session.id,
            "session.tenantId": tenantId,
            "chained_as.endpoint": "callback",
        });

        const config = await this.getChainedAsConfig(tenantId);
        if (!config.upstream) {
            throw new BadRequestException(
                "Upstream OIDC provider not configured",
            );
        }
        const callbackUrl = `${this.getChainedAsBaseUrl(tenantId)}/callback`;

        let discovery: OidcDiscoveryDocument;
        try {
            discovery = await this.getUpstreamDiscovery(
                tenantId,
                config.upstream.issuer,
            );
        } catch (error) {
            if (!(error instanceof UpstreamSignInRefused)) throw error;
            return this.endFailedSignIn(session, error);
        }

        try {
            const tokens = await this.exchangeUpstreamCode(
                session,
                code,
                config,
                discovery,
                callbackUrl,
            );
            await this.keepUpstreamClaims(
                session,
                tokens,
                config.upstream,
                discovery,
            );
        } catch (err) {
            return this.endFailedSignIn(session, err);
        }
        // The entry whose upstream verified this login, which the access
        // token names: the entries may have changed since the pushed request.
        session.authorizationServerId = config.id;
        session.authorizationServerUpstream = config.upstream.issuer;
        session.authorizationServerUpstreamClient = config.upstream.clientId;

        // Generate our authorization code for the wallet
        const authorizationCode = randomBytes(32).toString("base64url");
        session.status = ChainedAsSessionStatus.AUTHORIZED;
        session.authorizationCode = hashAuthorizationCode(authorizationCode);
        session.authorizationCodeExpiresAt = new Date(
            Date.now() + this.AUTH_CODE_LIFETIME_SECONDS * 1000,
        );
        await this.sessionRepository.save(session);
        await keepWalletInitiatedIssuanceForCode(
            this.sessionStore,
            tenantId,
            session.issuerState,
            session.authorizationCodeExpiresAt,
        );

        this.logger.debug(
            `Upstream auth completed for session ${session.id}, redirecting to wallet`,
        );
        await this.events.recordQuietly({
            tenantId,
            sessionId: session.issuerState ?? null,
            type: "authorization.completed",
            details: { method: "chained" },
        });

        return buildAuthorizationCodeRedirect(
            session.redirectUri,
            authorizationCode,
            session.walletState,
        );
    }

    /**
     * Build access token payload.
     */
    private buildTokenPayload(
        tenantId: string,
        session: ChainedAsSession,
        tokenLifetime: number,
        jti: string,
        dpopJkt?: string,
    ): Record<string, unknown> {
        const payload = buildAccessTokenPayload({
            issuer: this.getChainedAsBaseUrl(tenantId),
            audience: `${this.settings.publicUrl}/issuers/${tenantId}`,
            session,
            tokenLifetime,
            jti,
            dpopJkt,
        });
        if (session.upstreamIdTokenClaims) {
            payload.upstream_sub = session.upstreamIdTokenClaims.sub;
            payload.upstream_iss = session.upstreamIdTokenClaims.iss;
        }
        // The entry of the login, also after a refresh under another entry:
        // a credential configuration may allow only some of them.
        if (
            session.authorizationServerId &&
            session.authorizationServerUpstream &&
            session.authorizationServerUpstreamClient
        ) {
            payload[AUTHORIZATION_SERVER_ID_CLAIM] =
                session.authorizationServerId;
            payload[AUTHORIZATION_SERVER_UPSTREAM_CLAIM] =
                session.authorizationServerUpstream;
            payload[AUTHORIZATION_SERVER_UPSTREAM_CLIENT_CLAIM] =
                session.authorizationServerUpstreamClient;
        }
        return payload;
    }

    /**
     * Handle the token endpoint.
     * Exchanges the authorization code for an access token.
     */
    async handleToken(
        tenantId: string,
        request: ChainedAsTokenRequestDto,
        dpopJwt?: string,
        clientAttestation?: {
            clientAttestationJwt: string;
            clientAttestationPopJwt: string;
        },
    ): Promise<ChainedAsTokenResponseDto> {
        return recordingTokenRejection(
            this.events,
            tenantId,
            "chained",
            (found) =>
                this.exchangeToken(
                    found,
                    tenantId,
                    request,
                    dpopJwt,
                    clientAttestation,
                ),
        );
    }

    /** @param found Gets the issuance session once the grant names it */
    private async exchangeToken(
        found: TokenRequestSubject,
        tenantId: string,
        request: ChainedAsTokenRequestDto,
        dpopJwt: string | undefined,
        clientAttestation:
            | {
                  clientAttestationJwt: string;
                  clientAttestationPopJwt: string;
              }
            | undefined,
    ): Promise<ChainedAsTokenResponseDto> {
        const config = await this.getChainedAsConfig(tenantId);

        if (
            request.grant_type !== "authorization_code" &&
            request.grant_type !== "refresh_token"
        ) {
            throw tokenErrorResponse(
                new OAuthError(
                    "unsupported_grant_type",
                    'Invalid grant_type, must be "authorization_code" or "refresh_token"',
                ),
            );
        }

        const issuanceConfig =
            await this.issuanceService.getIssuanceConfiguration(tenantId);
        const chainedAsUrl = this.getChainedAsBaseUrl(tenantId);
        const walletAttestationPolicy = resolveWalletAttestationPolicy(
            issuanceConfig,
            config,
        );
        const recordAttestation = await verifyRecordedClientAttestation({
            events: this.events,
            tenantId,
            endpoint: "token",
            authorizationServer: "chained",
            attestationJwt: clientAttestation?.clientAttestationJwt,
            verify: () =>
                this.walletAttestationService.verifyWalletAttestation(
                    tenantId,
                    clientAttestation,
                    chainedAsUrl,
                    walletAttestationPolicy.walletAttestationRequired,
                    walletAttestationPolicy.walletProviderTrustLists,
                    walletAttestationPolicy.walletAttestationStatusCheckMode,
                ),
            findSubject: () =>
                resolveSessionForTokenRequest(
                    this.sessionRepository,
                    tenantId,
                    CHAINED_SERVER,
                    request,
                    refreshTokenPolicy(config.token),
                ).then(({ issuerState }) => ({ id: issuerState })),
            context: `chained AS token request of tenant ${tenantId}`,
            replay: {
                registry: this.dpopProofs,
                attestation: clientAttestation,
            },
        }).catch((error) => {
            throw toOAuthHttpError(error, this.logger);
        });

        const session = await resolveSessionForTokenRequest(
            this.sessionRepository,
            tenantId,
            CHAINED_SERVER,
            request,
            refreshTokenPolicy(config.token),
        );
        found.issuanceSessionId = session.issuerState;

        // Add session context to span for trace correlation
        this.traceService.getSpan()?.setAttributes({
            "session.id": session.issuerState,
            "chained_as.session.id": session.id,
            "session.tenantId": tenantId,
            "chained_as.endpoint": "token",
        });

        await assertTokenRequestSessionValid(
            this.sessionRepository,
            session,
            request,
        );

        // Written to the issuance session when the code is redeemed.
        const redemption: SessionUpdate = {
            consumed: true,
            consumedAt: new Date(),
        };
        if (request.grant_type === "authorization_code") {
            try {
                await redeemableIssuance(
                    this.sessionStore,
                    tenantId,
                    session.issuerState,
                    "invalid_grant",
                ).catch((error) => {
                    // A redeemed or expired offer can be requested without
                    // limit and has nothing left to record.
                    found.issuanceSessionId = undefined;
                    throw error;
                });
            } catch (error) {
                throw toOAuthHttpError(error, this.logger);
            }
        }

        const refreshTokens = refreshTokenPolicy(config.token);
        // A sealed refresh token carries its grant (`refreshTokenClaims: "token"`).
        const sealedGrant =
            request.grant_type === "refresh_token" && request.refresh_token
                ? await this.hostedSealedRefresh
                      .openForRefresh({
                          tenantId,
                          server: CHAINED_SERVER,
                          session,
                          refreshToken: request.refresh_token,
                          sealedClaims: refreshTokens.sealedClaims,
                      })
                      .catch((error) => {
                          throw toOAuthHttpError(error, this.logger);
                      })
                : undefined;
        await assertRefreshKeepsIssuanceClaims(
            this.offerClaimsRemoved,
            this.sessionRepository,
            session,
            request,
            Boolean(sealedGrant),
        );

        // After the grant is checked, so that a code alone does not tell
        // which configurations are disabled.
        await assertNoDisabledGrant(
            {
                sessions: this.sessionStore,
                disabledConfigurations: this.disabledConfigurations,
            },
            tenantId,
            session,
            request.grant_type === "refresh_token" ? "refresh_token" : "code",
            sealedGrant?.cfg,
        ).catch((error) => {
            throw toOAuthHttpError(error, this.logger);
        });

        const { tokenType, dpopJkt } = await resolveTokenBinding(
            this.dpopVerification(tenantId),
            config.requireDPoP,
            session,
            dpopJwt,
        );

        // The new batch is issued through a new issuance session, which the
        // access token names as `issuer_state`.
        const tokenLifetime = hostedAccessTokenLifetimeSeconds(config.token);
        if (sealedGrant)
            await this.hostedSealedRefresh.renew(
                sealedGrant,
                session,
                tokenLifetime,
            );
        session.authorizationDetails = await hostedAuthorizationDetails(
            this.sessionStore,
            tenantId,
            session,
        ).catch((error) => {
            throw toOAuthHttpError(error, this.logger);
        });

        const jti = v4();
        const tokenPayload = this.buildTokenPayload(
            tenantId,
            session,
            tokenLifetime,
            jti,
            dpopJkt,
        );

        // The named key chain, else the tenant's authorization server key chain.
        const keyChain =
            await this.keyChainService.resolveAuthorizationServerKeyChain(
                tenantId,
                config.token?.signingKeyId,
            );

        // signJWT sets the kid of the key chain's active key.
        const accessToken = await this.keyChainService.signJWT(
            tokenPayload as any,
            { typ: "at+jwt" },
            tenantId,
            keyChain.id,
        );

        session.status = ChainedAsSessionStatus.TOKEN_ISSUED;
        session.accessTokenJti = jti;
        const refreshToken = await issueRefreshTokenIfEnabled(
            session,
            config.token,
            request.grant_type,
            refreshTokens.sealedClaims || sealedGrant
                ? this.hostedSealedRefresh.sealFor({
                      tenantId,
                      server: CHAINED_SERVER,
                      session,
                      grantType: request.grant_type,
                      sealedClaims: refreshTokens.sealedClaims,
                      grant: sealedGrant,
                      redemption,
                      identity: () =>
                          upstreamIdentity(session) ?? {
                              iss: chainedAsUrl,
                              sub: session.clientId,
                              token_claims: tokenPayload,
                          },
                  })
                : undefined,
        ).catch((error) => {
            throw toOAuthHttpError(error, this.logger);
        });
        if (refreshToken && looksSealed(refreshToken)) {
            // The refresh token carries the claims; the upstream identity
            // they came from is no longer needed.
            session.upstreamIdTokenClaims = null;
            session.upstreamAccessTokenClaims = null;
        }
        retainSessionForIssuedTokens(
            session,
            new Date(Date.now() + tokenLifetime * 1000),
        );

        if (request.grant_type === "authorization_code")
            // Of all requests for codes of this offer, one gets a token.
            await updateRedeemableIssuance(
                this.sessionStore,
                tenantId,
                session.issuerState,
                redemption,
                "invalid_grant",
            ).catch((error) => {
                throw toOAuthHttpError(error, this.logger);
            });
        await persistTokenRequestSession(
            this.sessionRepository,
            session,
            request,
        );
        await recordAttestation({ id: session.issuerState });
        await this.events.recordQuietly({
            tenantId,
            sessionId: session.issuerState ?? null,
            type: "token.issued",
            details: {
                grantType: request.grant_type,
                dpopBound: Boolean(dpopJkt),
                refreshToken: Boolean(refreshToken),
                authorizationServer: "chained",
            },
        });

        return {
            access_token: accessToken,
            token_type: tokenType,
            expires_in: tokenLifetime,
            ...grantedTokenResponse(session),
            ...(refreshToken && { refresh_token: refreshToken }),
        };
    }

    /**
     * Get the JWKS for token verification.
     */
    async getJwks(
        tenantId: string,
    ): Promise<{ keys: Record<string, unknown>[] }> {
        const config = await this.getChainedAsConfig(tenantId);

        const keys = await this.keyChainService.getAccessTokenVerificationKeys(
            tenantId,
            config.token?.signingKeyId,
            hostedAccessTokenLifetimeSeconds(config.token),
        );

        return { keys: keys as Record<string, unknown>[] };
    }

    /**
     * Get authorization server metadata for the Chained AS.
     */
    async getMetadata(tenantId: string): Promise<Record<string, unknown>> {
        const config = await this.getChainedAsConfig(tenantId);
        const baseUrl = this.getChainedAsBaseUrl(tenantId);
        const publicUrl = this.settings.publicUrl;
        const issuanceConfig =
            await this.issuanceService.getIssuanceConfiguration(tenantId);
        const walletAttestationPolicy = resolveWalletAttestationPolicy(
            issuanceConfig,
            config,
        );
        const refreshTokensEnabled = refreshTokenPolicy(config.token).enabled;

        return buildAuthorizationServerMetadata({
            issuer: baseUrl,
            authorizationEndpoint: `${baseUrl}/authorize`,
            tokenEndpoint: `${baseUrl}/token`,
            pushedAuthorizationRequestEndpoint: `${baseUrl}/par`,
            jwksUri: hostedJwksUri({ kind: "chained-as" }, publicUrl, tenantId),
            grantTypesSupported: refreshTokensEnabled
                ? ["authorization_code", "refresh_token"]
                : ["authorization_code"],
            dpopSigningAlgValuesSupported:
                DEFAULT_DPOP_SIGNING_ALG_VALUES_SUPPORTED,
            ...buildWalletAttestationMetadata(
                walletAttestationPolicy.walletAttestationRequired,
            ),
        });
    }

    /**
     * Upstream identity of the person whose login an access token comes from.
     * Used to retrieve the upstream OIDC provider's claims for webhook calls.
     *
     * @param tenantId Tenant of the issuance session
     * @param issuerState ID of the issuance session (the chained token's `issuer_state` claim)
     * @param token Claims of the verified access token
     * @returns Upstream identity with issuer, subject, and all token claims, or undefined if not found
     */
    async getUpstreamIdentity(
        tenantId: string,
        issuerState: string,
        token: AccessTokenOrigin,
    ): Promise<AuthorizationIdentity | undefined> {
        const chainedSession = sessionOfAccessToken(
            await this.sessionRepository.findTokenIssued(tenantId, issuerState),
            token,
        );

        return chainedSession ? upstreamIdentity(chainedSession) : undefined;
    }
}

/**
 * The upstream identity of a chained session: the user of its ID token, with
 * the claims of the access token added. `undefined` without an ID token.
 */
function upstreamIdentity({
    upstreamIdTokenClaims: idClaims,
    upstreamAccessTokenClaims: accessClaims,
}: ChainedAsSession): AuthorizationIdentity | undefined {
    if (!idClaims) return undefined;
    return {
        iss: (idClaims.iss as string) ?? "",
        sub: (idClaims.sub as string) ?? "",
        token_claims: {
            ...accessClaims,
            ...idClaims, // ID token claims take precedence
        },
    };
}
