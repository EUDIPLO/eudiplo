import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
    BadRequestException,
    Inject,
    Injectable,
    Logger,
    NotFoundException,
} from "@nestjs/common";
import { TraceService } from "nestjs-otel";
import { v4 } from "uuid";
import { CryptoService } from "../../../../../crypto/crypto.service.js";
import { KeyChainService } from "../../../../../crypto/key/key-chain.service.js";
import {
    EVENT_REASONS,
    type EventReason,
} from "../../../../../event-register/domain/event-reasons.js";
import { ALL_PRESENTATION_CHECKS_PASSED } from "../../../../../event-register/domain/event-types.js";
import {
    EVENT_RECORDER,
    type EventRecorder,
    NO_EVENTS,
} from "../../../../../event-register/ports/event-recorder.js";
import { CreateSession } from "../../../../../session/application/create-session.js";
import { OfferClaimsRemoved } from "../../../../../session/application/offer-claims-removed.js";
import { SessionStore } from "../../../../../session/application/session-store.js";
import type { SessionUpdate } from "../../../../../session/domain/session-data.js";
import {
    isTerminalStatus,
    SessionStatus,
} from "../../../../../session/domain/session-state.js";
import { WalletAttestationService } from "../../../../../trust/wallet-attestation.service.js";
import { Oid4vpService } from "../../../../../verifier/oid4vp/oid4vp.service.js";
import type { TrustListRef } from "../../../../../verifier/presentations/entities/presentation-config.entity.js";
import { ManagedAuthorizationServerConfig } from "../../../../configuration/issuance/dto/authorization-server-config.dto.js";
import { ChainedAsTokenConfig } from "../../../../configuration/issuance/dto/chained-as-config.dto.js";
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
    presentedCredentials,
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
import { heldByAuthorizationServer } from "../domain/chained-as-session.js";
import { OAuthError } from "../domain/oauth-error.js";
import { oid4vpServer } from "../domain/sealed-refresh-grant.js";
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

/** Why a presentation that ended without a result does not count. */
const ENDED_PRESENTATION_REASONS: Partial<Record<SessionStatus, EventReason>> =
    {
        [SessionStatus.Expired]: EVENT_REASONS.presentationExpired,
        [SessionStatus.Cancelled]: EVENT_REASONS.presentationCancelled,
    };

type Oid4VpManagedAuthorizationServerConfig =
    ManagedAuthorizationServerConfig & {
        type: "oid4vp";
        id: string;
        presentationConfigId: string;
        token?: ChainedAsTokenConfig;
        requireDPoP?: boolean;
        walletInitiatedRedirectUris?: string[];
        walletAttestationRequired?: boolean;
        walletProviderTrustLists?: TrustListRef[];
    };

type ExternalManagedAuthorizationServerConfig =
    ManagedAuthorizationServerConfig & {
        type: "external";
        issuer: string;
    };

type ChainedManagedAuthorizationServerConfig =
    ManagedAuthorizationServerConfig & {
        type: "chained";
        upstream: unknown;
    };

/** Constant-time comparison of a stored secret with a presented one. */
function sameSecret(
    stored: string | null | undefined,
    presented: string | undefined,
): boolean {
    if (!stored || !presented) return false;
    const digest = (value: string) =>
        createHash("sha256").update(value).digest();
    return timingSafeEqual(digest(stored), digest(presented));
}

@Injectable()
export class AuthorizationServersService {
    private readonly logger = new Logger(AuthorizationServersService.name);
    private readonly requestUriPrefix = "urn:ietf:params:oauth:request_uri:";
    private readonly sessionLifetimeSeconds = 600;
    private readonly authCodeLifetimeSeconds = 300;

    constructor(
        @Inject(OID4VCI_SETTINGS) private readonly settings: Oid4vciSettings,
        private readonly keyChainService: KeyChainService,
        private readonly createSession: CreateSession,
        private readonly sessionStore: SessionStore,
        private readonly issuanceService: IssuanceService,
        private readonly walletAttestationService: WalletAttestationService,
        private readonly traceService: TraceService,
        private readonly oid4vpService: Oid4vpService,
        @Inject(CHAINED_AS_SESSION_REPOSITORY)
        private readonly sessionRepository: ChainedAsSessionRepository,
        private readonly cryptoService: CryptoService,
        @Inject(DPOP_PROOF_REPLAY_REGISTRY)
        private readonly dpopProofs: DpopProofReplayRegistry,
        @Inject(UNKNOWN_CREDENTIAL_CONFIGURATIONS)
        private readonly unknownConfigurations: UnknownCredentialConfigurations,
        @Inject(EVENT_RECORDER)
        private readonly events: EventRecorder = NO_EVENTS,
        private readonly hostedSealedRefresh: HostedSealedRefresh,
        private readonly offerClaimsRemoved: OfferClaimsRemoved,
        @Inject(DISABLED_CREDENTIAL_CONFIGURATIONS)
        private readonly disabledConfigurations: DisabledCredentialConfigurations = NONE_DISABLED,
    ) {}

    getAuthorizationServerBaseUrl(
        tenantId: string,
        authorizationServerId: string,
    ): string {
        const publicUrl = this.settings.publicUrl;
        return `${publicUrl}/issuers/${tenantId}/authorization-servers/${authorizationServerId}`;
    }

    /** Verification of DPoP proofs sent to an authorization server of the tenant. */
    private dpopVerification(
        tenantId: string,
        authorizationServerId: string,
    ): ChainedAsDpopVerification {
        return {
            issuer: this.getAuthorizationServerBaseUrl(
                tenantId,
                authorizationServerId,
            ),
            callbacks: this.cryptoService.getCallbackContext(tenantId),
            replayRegistry: this.dpopProofs,
        };
    }

    async getEnabledAuthorizationServers(
        tenantId: string,
    ): Promise<Oid4VpManagedAuthorizationServerConfig[]> {
        const issuanceConfig =
            await this.issuanceService.getIssuanceConfiguration(tenantId);

        return (issuanceConfig.authorizationServers ?? []).filter(
            (config): config is Oid4VpManagedAuthorizationServerConfig => {
                const candidate =
                    config as Partial<Oid4VpManagedAuthorizationServerConfig>;
                return (
                    config.enabled !== false &&
                    config.type === "oid4vp" &&
                    typeof candidate.id === "string" &&
                    candidate.id.length > 0 &&
                    typeof candidate.presentationConfigId === "string" &&
                    candidate.presentationConfigId.length > 0
                );
            },
        );
    }

    async getExternalAuthorizationServerUrls(
        tenantId: string,
    ): Promise<string[]> {
        const issuanceConfig =
            await this.issuanceService.getIssuanceConfiguration(tenantId);

        return (issuanceConfig.authorizationServers ?? [])
            .filter(
                (
                    config,
                ): config is ExternalManagedAuthorizationServerConfig => {
                    const candidate =
                        config as Partial<ExternalManagedAuthorizationServerConfig>;
                    return (
                        config.enabled !== false &&
                        config.type === "external" &&
                        typeof candidate.issuer === "string" &&
                        candidate.issuer.length > 0
                    );
                },
            )
            .map((config) => config.issuer)
            .filter((url, index, arr) => arr.indexOf(url) === index);
    }

    async hasEnabledChainedAuthorizationServer(
        tenantId: string,
    ): Promise<boolean> {
        const issuanceConfig =
            await this.issuanceService.getIssuanceConfiguration(tenantId);

        return (issuanceConfig.authorizationServers ?? []).some(
            (config): config is ChainedManagedAuthorizationServerConfig => {
                const candidate =
                    config as Partial<ChainedManagedAuthorizationServerConfig>;
                return (
                    config.enabled !== false &&
                    config.type === "chained" &&
                    !!candidate.upstream
                );
            },
        );
    }

    async getAuthorizationServerConfig(
        tenantId: string,
        authorizationServerId: string,
    ): Promise<Oid4VpManagedAuthorizationServerConfig> {
        const config = (
            await this.getEnabledAuthorizationServers(tenantId)
        ).find((entry) => entry.id === authorizationServerId);

        if (!config) {
            throw new NotFoundException(
                `Authorization server '${authorizationServerId}' is not configured for this tenant`,
            );
        }

        return config;
    }

    async getAuthorizationServerIssuerUrls(
        tenantId: string,
    ): Promise<string[]> {
        const configs = await this.getEnabledAuthorizationServers(tenantId);
        return configs.map((config) =>
            this.getAuthorizationServerBaseUrl(tenantId, config.id),
        );
    }

    async getDefaultAuthorizationServerUrl(
        tenantId: string,
        preferredAuthorizationServerId?: string,
    ): Promise<string | undefined> {
        if (preferredAuthorizationServerId) {
            await this.getAuthorizationServerConfig(
                tenantId,
                preferredAuthorizationServerId,
            );
            return this.getAuthorizationServerBaseUrl(
                tenantId,
                preferredAuthorizationServerId,
            );
        }

        const configs = await this.getEnabledAuthorizationServers(tenantId);
        const first = configs[0];
        if (!first) {
            return undefined;
        }

        return this.getAuthorizationServerBaseUrl(tenantId, first.id);
    }

    async handlePar(
        tenantId: string,
        authorizationServerId: string,
        request: ChainedAsParRequestDto,
        dpopJwt?: string,
        clientAttestation?: {
            clientAttestationJwt: string;
            clientAttestationPopJwt: string;
        },
    ): Promise<ChainedAsParResponseDto> {
        const config = await this.getAuthorizationServerConfig(
            tenantId,
            authorizationServerId,
        );
        const issuanceConfig =
            await this.issuanceService.getIssuanceConfiguration(tenantId);

        if (request.response_type !== "code") {
            throw tokenErrorResponse(
                new OAuthError(
                    "unsupported_response_type",
                    'Invalid response_type, must be "code"',
                ),
            );
        }

        assertPkceCodeChallenge(
            request.code_challenge,
            request.code_challenge_method,
        );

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
            authorizationServer: "presentation",
            attestationJwt: clientAttestation?.clientAttestationJwt,
            verify: () =>
                this.walletAttestationService.verifyWalletAttestation(
                    tenantId,
                    clientAttestation,
                    this.getAuthorizationServerBaseUrl(
                        tenantId,
                        authorizationServerId,
                    ),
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
            context: `PAR at authorization server ${authorizationServerId} of tenant ${tenantId}`,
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
            this.dpopVerification(tenantId, authorizationServerId),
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
                this.sessionLifetimeSeconds + this.authCodeLifetimeSeconds,
            ));

        const sessionId = v4();
        const expiresAt = new Date(
            Date.now() + this.sessionLifetimeSeconds * 1000,
        );

        const session = this.sessionRepository.create({
            id: sessionId,
            tenantId,
            status: ChainedAsSessionStatus.PENDING_AUTHORIZE,
            issuerState,
            authorizationServer: oid4vpServer(authorizationServerId),
            clientId: request.client_id,
            redirectUri: request.redirect_uri,
            codeChallenge: request.code_challenge,
            codeChallengeMethod: request.code_challenge_method,
            walletState: request.state,
            scope: checked.scope,
            authorizationDetails: checked.authorizationDetails,
            dpopJkt,
            expiresAt,
            vpPresentationConfigId: config.presentationConfigId,
        });

        await this.sessionRepository.save(session);

        this.traceService.getSpan()?.setAttributes({
            "session.id": issuerState,
            "authorization_server.session.id": sessionId,
            "session.tenantId": tenantId,
            "authorization_server.id": authorizationServerId,
            "authorization_server.endpoint": "par",
        });

        return {
            request_uri: `${this.requestUriPrefix}${sessionId}`,
            expires_in: this.sessionLifetimeSeconds,
        };
    }

    async handleAuthorize(
        tenantId: string,
        authorizationServerId: string,
        clientId: string,
        requestUri: string,
        origin?: string,
    ): Promise<string> {
        const config = await this.getAuthorizationServerConfig(
            tenantId,
            authorizationServerId,
        );

        if (!requestUri.startsWith(this.requestUriPrefix)) {
            throw new BadRequestException("Invalid request_uri format");
        }

        const sessionId = requestUri.slice(this.requestUriPrefix.length);
        const session = await this.sessionRepository.findForTenant(
            tenantId,
            sessionId,
            ChainedAsSessionStatus.PENDING_AUTHORIZE,
        );

        if (
            !session ||
            !heldByAuthorizationServer(
                session,
                oid4vpServer(authorizationServerId),
            )
        ) {
            throw new BadRequestException("Invalid or expired request_uri");
        }

        if (session.clientId !== clientId) {
            throw new BadRequestException("Client ID mismatch");
        }

        if (session.expiresAt < new Date()) {
            await this.sessionRepository.expireIfStatus(
                session.tenantId,
                session.id,
                session.status,
            );
            throw new BadRequestException("Session expired");
        }

        session.status = ChainedAsSessionStatus.PENDING_VP_CALLBACK;
        await this.sessionRepository.save(session);

        this.traceService.getSpan()?.setAttributes({
            "session.id": session.issuerState,
            "authorization_server.session.id": session.id,
            "session.tenantId": tenantId,
            "authorization_server.id": authorizationServerId,
            "authorization_server.endpoint": "authorize",
        });

        const callbackUrl = `${this.getAuthorizationServerBaseUrl(tenantId, authorizationServerId)}/vp-callback?cas=${encodeURIComponent(session.id)}`;

        await this.createSession.execute({
            id: session.id,
            tenantId,
            requestId: config.presentationConfigId,
            redirectUri: callbackUrl,
        });

        const publicUrl = this.settings.publicUrl;
        const offer = await this.oid4vpService.createRequest(
            config.presentationConfigId,
            {
                session: session.id,
                redirectUri: callbackUrl,
            },
            tenantId,
            false,
            origin || publicUrl,
        );

        this.logger.debug(
            `Redirecting session ${session.id} to OID4VP wallet invocation for ${authorizationServerId}`,
        );

        return `openid4vp://?${offer.uri}`;
    }

    async handleVerifierCallback(
        tenantId: string,
        authorizationServerId: string,
        chainedAsSessionId: string,
        responseCode?: string,
        error?: string,
        errorDescription?: string,
    ): Promise<string> {
        await this.getAuthorizationServerConfig(
            tenantId,
            authorizationServerId,
        );

        const session = await this.sessionRepository.findForTenant(
            tenantId,
            chainedAsSessionId,
            ChainedAsSessionStatus.PENDING_VP_CALLBACK,
        );

        if (
            !session ||
            !heldByAuthorizationServer(
                session,
                oid4vpServer(authorizationServerId),
            )
        ) {
            throw new BadRequestException(
                "Invalid or expired callback session",
            );
        }

        // `cas` is no secret: it is the verifier session's ID, which the
        // management API lists. Only the verifier session's own state decides
        // the outcome, so a caller without the response_code cannot end the
        // authorization.
        const verifierSession = await this.sessionStore.getForTenant(
            session.tenantId,
            session.id,
        );
        const verified =
            verifierSession.status === SessionStatus.Completed &&
            sameSecret(verifierSession.responseCode, responseCode);
        const endedWithoutSuccess =
            verifierSession.status !== SessionStatus.Completed &&
            isTerminalStatus(verifierSession.status);
        if (endedWithoutSuccess) {
            const ended = await this.sessionRepository.expireIfStatus(
                session.tenantId,
                session.id,
                session.status,
            );
            // The register keeps no text the wallet chose, and the error of the
            // query is ignored altogether: anyone can call this URL.
            if (ended)
                await this.events.recordQuietly({
                    tenantId,
                    sessionId: session.issuerState ?? null,
                    type: "presentation.verified",
                    outcome: "failure",
                    reason:
                        ENDED_PRESENTATION_REASONS[verifierSession.status] ??
                        EVENT_REASONS.presentationNotVerified,
                    diagnosis: verifierSession.errorReason ?? undefined,
                    details: {
                        step: "openid4vp_authorization_server",
                        presentationSessionId: verifierSession.id,
                    },
                });
            return buildAuthorizationErrorRedirect(
                session.redirectUri,
                error ?? "invalid_request",
                error
                    ? errorDescription
                    : "OID4VP verification did not complete successfully",
                session.walletState,
            );
        }
        if (!verified) {
            // Still open, or completed but called without its response_code.
            throw new BadRequestException(
                "OID4VP verification did not complete successfully",
            );
        }

        // The credentials stay with the verifier session until the code is
        // redeemed: someone else may present for the same offer meanwhile.
        const authorizationCode = randomBytes(32).toString("base64url");
        session.status = ChainedAsSessionStatus.AUTHORIZED;
        session.authorizationCode = hashAuthorizationCode(authorizationCode);
        session.authorizationCodeExpiresAt = new Date(
            Date.now() + this.authCodeLifetimeSeconds * 1000,
        );
        session.vpResponseCode = responseCode;
        await this.sessionRepository.save(session);
        await keepWalletInitiatedIssuanceForCode(
            this.sessionStore,
            tenantId,
            session.issuerState,
            session.authorizationCodeExpiresAt,
        );
        await this.events.recordQuietly({
            tenantId,
            sessionId: session.issuerState ?? null,
            type: "presentation.verified",
            details: {
                step: "openid4vp_authorization_server",
                presentationSessionId: verifierSession.id,
                // The verifier completes a session only when every check passed.
                checks: ALL_PRESENTATION_CHECKS_PASSED,
            },
        });
        await this.events.recordQuietly({
            tenantId,
            sessionId: session.issuerState ?? null,
            type: "authorization.completed",
            details: { method: "presentation", authorizationServerId },
        });

        return buildAuthorizationCodeRedirect(
            session.redirectUri,
            authorizationCode,
            session.walletState,
            this.getAuthorizationServerBaseUrl(tenantId, authorizationServerId),
        );
    }

    async handleToken(
        tenantId: string,
        authorizationServerId: string,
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
            "presentation",
            (found) =>
                this.exchangeToken(
                    found,
                    tenantId,
                    authorizationServerId,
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
        authorizationServerId: string,
        request: ChainedAsTokenRequestDto,
        dpopJwt: string | undefined,
        clientAttestation:
            | {
                  clientAttestationJwt: string;
                  clientAttestationPopJwt: string;
              }
            | undefined,
    ): Promise<ChainedAsTokenResponseDto> {
        const config = await this.getAuthorizationServerConfig(
            tenantId,
            authorizationServerId,
        );
        const issuanceConfig =
            await this.issuanceService.getIssuanceConfiguration(tenantId);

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

        const walletAttestationPolicy = resolveWalletAttestationPolicy(
            issuanceConfig,
            config,
        );
        const recordAttestation = await verifyRecordedClientAttestation({
            events: this.events,
            tenantId,
            endpoint: "token",
            authorizationServer: "presentation",
            attestationJwt: clientAttestation?.clientAttestationJwt,
            verify: () =>
                this.walletAttestationService.verifyWalletAttestation(
                    tenantId,
                    clientAttestation,
                    this.getAuthorizationServerBaseUrl(
                        tenantId,
                        authorizationServerId,
                    ),
                    walletAttestationPolicy.walletAttestationRequired,
                    walletAttestationPolicy.walletProviderTrustLists,
                    walletAttestationPolicy.walletAttestationStatusCheckMode,
                ),
            findSubject: () =>
                resolveSessionForTokenRequest(
                    this.sessionRepository,
                    tenantId,
                    oid4vpServer(authorizationServerId),
                    request,
                    refreshTokenPolicy(config.token),
                ).then(({ issuerState }) => ({ id: issuerState })),
            context: `token request at authorization server ${authorizationServerId} of tenant ${tenantId}`,
            replay: {
                registry: this.dpopProofs,
                attestation: clientAttestation,
            },
        }).catch((error) => {
            throw toOAuthHttpError(error, this.logger);
        });

        const server = oid4vpServer(authorizationServerId);
        const session = await resolveSessionForTokenRequest(
            this.sessionRepository,
            tenantId,
            server,
            request,
            refreshTokenPolicy(config.token),
        );
        found.issuanceSessionId = session.issuerState;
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
                redemption.credentials = await presentedCredentials(
                    this.sessionStore,
                    tenantId,
                    // The verifier session has the ID of this session.
                    session.id,
                    "invalid_grant",
                );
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
                          server,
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
        // A refresh would issue new credentials of a disabled configuration.
        // A code is not refused here: the credential endpoint refuses its
        // disabled configurations.
        if (request.grant_type === "refresh_token")
            await assertNoDisabledGrant(
                {
                    sessions: this.sessionStore,
                    disabledConfigurations: this.disabledConfigurations,
                },
                tenantId,
                session,
                "refresh_token",
                sealedGrant?.cfg,
            ).catch((error) => {
                throw toOAuthHttpError(error, this.logger);
            });

        const { tokenType, dpopJkt } = await resolveTokenBinding(
            this.dpopVerification(tenantId, authorizationServerId),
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
        const tokenPayload = buildAccessTokenPayload({
            issuer: this.getAuthorizationServerBaseUrl(
                tenantId,
                authorizationServerId,
            ),
            audience: `${this.settings.publicUrl}/issuers/${tenantId}`,
            session,
            tokenLifetime,
            jti,
            dpopJkt,
        });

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
                      server,
                      session,
                      grantType: request.grant_type,
                      sealedClaims: refreshTokens.sealedClaims,
                      grant: sealedGrant,
                      redemption,
                      // As the credential endpoint sees this access token.
                      identity: () => ({
                          iss: tokenPayload.iss as string,
                          sub: session.clientId,
                          token_claims: tokenPayload,
                      }),
                  })
                : undefined,
        ).catch((error) => {
            throw toOAuthHttpError(error, this.logger);
        });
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
                authorizationServer: "presentation",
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

    async getMetadata(
        tenantId: string,
        authorizationServerId: string,
    ): Promise<Record<string, unknown>> {
        const config = await this.getAuthorizationServerConfig(
            tenantId,
            authorizationServerId,
        );
        const baseUrl = this.getAuthorizationServerBaseUrl(
            tenantId,
            authorizationServerId,
        );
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
            jwksUri: hostedJwksUri(
                { kind: "oid4vp", id: authorizationServerId },
                publicUrl,
                tenantId,
            ),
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

    async getJwks(
        tenantId: string,
        authorizationServerId: string,
    ): Promise<{ keys: Record<string, unknown>[] }> {
        const config = await this.getAuthorizationServerConfig(
            tenantId,
            authorizationServerId,
        );
        const keys = await this.keyChainService.getAccessTokenVerificationKeys(
            tenantId,
            config.token?.signingKeyId,
            hostedAccessTokenLifetimeSeconds(config.token),
        );

        return { keys: keys as Record<string, unknown>[] };
    }
}
