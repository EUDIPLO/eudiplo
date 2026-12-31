import {
    type AuthorizationCodeGrantIdentifier,
    authorizationCodeGrantIdentifier,
    type Oauth2AuthorizationServer,
    PkceCodeChallengeMethod,
    type PreAuthorizedCodeGrantIdentifier,
    preAuthorizedCodeGrantIdentifier,
    type RefreshTokenGrantIdentifier,
    type RequestLike,
    refreshTokenGrantIdentifier,
    type VerifyAccessTokenRequestReturn,
} from "@openid4vc/oauth2";
import { v4 } from "uuid";
import { signingAlgForJwk } from "../../../../../crypto/key/domain/signing-algs.js";
import { rejectionReason } from "../../../../../event-register/domain/event-reasons.js";
import {
    type EventRecorder,
    NO_EVENTS,
} from "../../../../../event-register/ports/event-recorder.js";
import type { CreateSession } from "../../../../../session/application/create-session.js";
import type { SessionStore } from "../../../../../session/application/session-store.js";
import type {
    TxCodeAttempt,
    TxCodeAttempts,
} from "../../../../../session/application/tx-code-attempts.js";
import type {
    NewSession,
    SessionData,
} from "../../../../../session/domain/session-data.js";
import { SessionStatus } from "../../../../../session/domain/session-state.js";
import { unverifiedJwtIssuer } from "../../../../../shared/utils/jwt-issuer.util.js";
import { disabledGrantDescription } from "../../domain/disabled-configuration-grant.js";
import { offeredConfigurationIds } from "../../domain/offered-configuration-ids.js";
import type { Oid4vciSettings } from "../../oid4vci-settings.js";
import {
    type DisabledCredentialConfigurations,
    NONE_DISABLED,
} from "../../ports/disabled-credential-configurations.js";
import type { DpopProofReplayRegistry } from "../../ports/dpop-proof-replay-registry.js";
import type { UnknownCredentialConfigurations } from "../../ports/unknown-credential-configurations.js";
import {
    grantedAuthorizationDetails,
    namedConfigurationIds,
} from "../domain/authorization-details.js";
import {
    assertPopUnused,
    ClientAttestationPopReplayed,
    clientAttestationLogDetail,
} from "../domain/client-attestation.js";
import { OAuthError } from "../domain/oauth-error.js";
import { assertOfferRedeemable } from "../domain/offer-redemption.js";
import { checkS256Pkce } from "../domain/pkce.js";
import {
    BUILT_IN_SERVER,
    fitsTokenRequest,
    hashTokenId,
    looksSealed,
    newTokenId,
    type SealedRefreshGrant,
    sealedGrantExpired,
} from "../domain/sealed-refresh-grant.js";
import {
    describeLibraryError,
    describeMalformedTokenRequest,
    oauthErrorFromLibrary,
    toTokenErrorCode,
} from "../domain/token-errors.js";
import {
    assertBuiltInAuthorizationServerEnabled,
    assertCodeIssuedForGrant,
    assertIssuedToClient,
    authorizationDetailsForToken,
    authorizationDetailsForTokenResponse,
    builtInAccessTokenSettings,
    clientInstanceKeyThumbprint,
    DEFAULT_TX_CODE_MAX_ATTEMPTS,
    enforcedRefreshTokenExpiry,
    findBuiltInAuthorizationServer,
    hashAuthorizationCode,
    hashRefreshToken,
    preAuthorizedCodeExpiresAt,
    refreshTokenExpiresAt,
    resolveRefreshTokenPolicy,
    TX_CODE_LOCKED_DESCRIPTION,
} from "../domain/token-grant-rules.js";
import { resolveWalletAttestationPolicy } from "../domain/wallet-attestation-policy.js";
import type { AccessTokenSigningKeys } from "../ports/access-token-signing-keys.js";
import type { BuiltInAuthorizationServerConfiguration } from "../ports/built-in-authorization-server-configuration.js";
import type { ClientAttestationVerifier } from "../ports/client-attestation-verifier.js";
import type { OAuthAuthorizationServerFactory } from "../ports/oauth-authorization-server-factory.js";
import type { RefreshGrantRepository } from "../ports/refresh-grant.repository.js";
import type { RefreshGrantCredentialStatuses } from "../ports/refresh-grant-credential-status.js";
import type { RefreshTokenSealer } from "../ports/refresh-token-sealer.js";
import {
    NO_TX_CODE_LOCKOUT_REPORTER,
    type TxCodeLockoutReporter,
} from "../ports/tx-code-lockout-reporter.js";
import { dpopProofVerification } from "../shared/dpop.util.js";
import type { BuildBuiltInAuthorizationServerMetadata } from "./build-built-in-authorization-server-metadata.js";
import {
    approvalRequiredForRefresh,
    assertRefreshGrantNotStopped,
    assertSessionRefreshNotStopped,
    NO_REFRESH_GRANT_STATUSES,
} from "./check-refresh-grant-status.js";
import { refusedAttestation } from "./record-client-attestation.js";
import { grantRequestedConfigurations } from "./requested-credential-configurations.js";
import { claimsUnavailable } from "./sealed-claims-error.js";
import {
    inlineSealedClaims,
    type ResolveSealedClaims,
    renewalSession,
    type SealedClaims,
    sealedGrantContext,
    withoutWebhookEndpoint,
} from "./sealed-refresh-claims.js";

/** The grants the built-in token endpoint serves. */
const SUPPORTED_GRANT_TYPES: ReadonlySet<string> = new Set([
    authorizationCodeGrantIdentifier,
    preAuthorizedCodeGrantIdentifier,
    refreshTokenGrantIdentifier,
]);

interface AuthorizationCodeGrant {
    grantType: AuthorizationCodeGrantIdentifier;
    code: string;
}

interface PreAuthorizedCodeGrant {
    grantType: PreAuthorizedCodeGrantIdentifier;
    preAuthorizedCode: string;
    txCode?: string;
}

interface RefreshTokenGrant {
    grantType: RefreshTokenGrantIdentifier;
    refreshToken: string;
}

type ParsedAccessTokenRequest = ReturnType<
    Oauth2AuthorizationServer["parseAccessTokenRequest"]
>;

/**
 * What the built-in token endpoint needs for refresh tokens that carry the
 * claims (`refreshTokenClaims: "token"`).
 */
export interface SealedRefreshTokens {
    sealer: RefreshTokenSealer;
    grants: Pick<RefreshGrantRepository, "create" | "findActive">;
    claims: Pick<
        ResolveSealedClaims,
        "execute" | "markedEndpoint" | "requiresApproval"
    >;
    sessions: Pick<CreateSession, "execute">;
    /**
     * Status of the credentials a refresh would renew, checked before it:
     * also for refresh tokens that are not sealed.
     */
    statuses: RefreshGrantCredentialStatuses;
}

/** No sealed refresh tokens: `refreshTokenClaims: "token"` fails with an error. */
const NO_SEALED_REFRESH_TOKENS: SealedRefreshTokens = {
    sealer: {
        seal: () =>
            Promise.reject(
                new Error("Sealed refresh tokens are not available"),
            ),
        open: () => Promise.resolve(undefined),
    },
    grants: {
        create: () =>
            Promise.reject(
                new Error("Sealed refresh tokens are not available"),
            ),
        findActive: () => Promise.resolve(null),
    },
    claims: {
        execute: () =>
            Promise.reject(
                new Error("Sealed refresh tokens are not available"),
            ),
        markedEndpoint: () => Promise.resolve(undefined),
        requiresApproval: () => Promise.resolve(false),
    },
    sessions: {
        execute: () =>
            Promise.reject(
                new Error("Sealed refresh tokens are not available"),
            ),
    },
    // Nothing is checked: only for tests that build the use case without
    // status lists. The module always passes the real ones, which a
    // refresh token without claims needs as well.
    statuses: NO_REFRESH_GRANT_STATUSES,
};

export interface AccessTokenRequest {
    tenantId: string;
    /** Form body of the token request. */
    body: any;
    /** Request as seen by the client: absolute URL and normalized headers. */
    request: RequestLike;
}

/**
 * Token endpoint of the built-in authorization server (RFC 6749 Section 3.2,
 * OID4VCI Section 6): authorization_code with PKCE, pre-authorized_code with
 * `tx_code` lockout, and refresh_token. Every rejection is an
 * {@link OAuthError}.
 */
/**
 * The code the grant must carry: only the hash of a code is stored, so the
 * presented code is expected when its hash is the stored one.
 */
function storedCode(presented: string, storedHash: string | undefined): string {
    if (!storedHash || hashAuthorizationCode(presented) !== storedHash) {
        throw new OAuthError(
            "invalid_grant",
            "The provided authorization code is invalid or expired",
        );
    }
    return presented;
}

export class ExchangeAccessToken {
    constructor(
        private readonly servers: OAuthAuthorizationServerFactory,
        private readonly sessions: Pick<
            SessionStore,
            | "getByAuthorizationCode"
            | "getByRefreshToken"
            | "updateForTenant"
            | "updateIfUnconsumed"
        >,
        private readonly txCodeAttempts: Pick<
            TxCodeAttempts,
            "reserve" | "release"
        >,
        private readonly configuration: BuiltInAuthorizationServerConfiguration,
        private readonly metadata: Pick<
            BuildBuiltInAuthorizationServerMetadata,
            "execute"
        >,
        private readonly clientAttestation: ClientAttestationVerifier,
        private readonly signingKeys: AccessTokenSigningKeys,
        private readonly requestableConfigurations: UnknownCredentialConfigurations,
        private readonly settings: Oid4vciSettings,
        private readonly dpopProofs: DpopProofReplayRegistry,
        private readonly events: EventRecorder = NO_EVENTS,
        private readonly disabledConfigurations: DisabledCredentialConfigurations = NONE_DISABLED,
        private readonly sealed: SealedRefreshTokens = NO_SEALED_REFRESH_TOKENS,
        private readonly txCodeLockouts: TxCodeLockoutReporter = NO_TX_CODE_LOCKOUT_REPORTER,
    ) {}

    /**
     * Sessions of sealed refreshes that are not created yet: they are
     * created only once every check of the request passed, so a refused
     * refresh leaves nothing behind.
     */
    private readonly pendingRenewals = new WeakMap<SessionData, NewSession>();

    /**
     * Exchange a grant for an access token. Once the session is known, the
     * outcome is recorded in the event register: `token.issued`, or
     * `issuance.rejected` with the OAuth error.
     */
    async execute(input: AccessTokenRequest) {
        const found: { session?: SessionData } = {};
        try {
            return await this.exchange(input, found);
        } catch (error) {
            if (found.session && error instanceof OAuthError) {
                await this.events.recordQuietly({
                    tenantId: input.tenantId,
                    sessionId: found.session.id,
                    reference: found.session.reference ?? null,
                    type: "issuance.rejected",
                    outcome: "failure",
                    reason: rejectionReason(error.code),
                    diagnosis: error.description ?? error.code,
                    details: { endpoint: "token", error: error.code },
                });
            }
            throw error;
        }
    }

    private async exchange(
        { tenantId, body, request }: AccessTokenRequest,
        found: { session?: SessionData },
    ) {
        let parsed: ParsedAccessTokenRequest;
        try {
            parsed = this.servers.forTenant(tenantId).parseAccessTokenRequest({
                accessTokenRequest: body,
                request,
            });
        } catch (err) {
            const error = oauthErrorFromLibrary(err);
            const description =
                error.description ?? describeMalformedTokenRequest(body);
            // Malformed client attestation headers are answered and logged
            // like a rejected attestation below.
            throw new OAuthError(
                error.code,
                description,
                error.code === "invalid_client"
                    ? {
                          clientAuthenticationFailed: true,
                          logDetail: clientAttestationLogDetail(
                              `the token endpoint of tenant ${tenantId}`,
                              new Error(description),
                          ),
                      }
                    : {},
            );
        }
        const grantType = parsed.grant.grantType;
        // The library parses more grants than this endpoint serves, such as
        // client_credentials. Only these three run their grant checks below
        // (PKCE, client binding, tx_code, DPoP), so any other is refused.
        if (!SUPPORTED_GRANT_TYPES.has(grantType)) {
            throw new OAuthError(
                "unsupported_grant_type",
                `The grant_type '${grantType}' is not supported`,
            );
        }
        const isRefreshGrant = grantType === refreshTokenGrantIdentifier;

        const session = await this.findSession(tenantId, parsed);
        const eventSubject = {
            tenantId,
            sessionId: session.id,
            reference: session.reference ?? null,
        };

        // Single use, within the offer lifetime. Both limit redeeming the code
        // only; refresh tokens stay usable and keep their own lifetime after
        // the session is fetched or completed.
        if (!isRefreshGrant) {
            assertOfferRedeemable(session, new Date(), "invalid_grant");
            assertCodeIssuedForGrant(
                grantType,
                session.credentialPayload?.flow,
            );
        }
        // Rejections are recorded only from here: a spent or expired offer
        // can be replayed without limit and has nothing left to record. A
        // sealed refresh has no session yet; it is created once the checks
        // pass.
        const pendingRenewal = this.pendingRenewals.get(session);
        if (!pendingRenewal) found.session = session;

        const issuanceConfig =
            await this.configuration.issuanceConfiguration(tenantId);
        assertBuiltInAuthorizationServerEnabled(
            issuanceConfig,
            "unsupported_grant_type",
        );
        const refreshTokenPolicy = resolveRefreshTokenPolicy(issuanceConfig);
        if (isRefreshGrant && !refreshTokenPolicy.enabled) {
            throw new OAuthError(
                "unsupported_grant_type",
                "Refresh tokens are disabled for this authorization server",
            );
        }
        const accessTokenSettings = builtInAccessTokenSettings(issuanceConfig);
        const authorizationServerMetadata =
            await this.metadata.execute(tenantId);
        const walletAttestationPolicy = resolveWalletAttestationPolicy(
            issuanceConfig,
            findBuiltInAuthorizationServer(issuanceConfig),
        );

        // Not verifyRecordedClientAttestation: the session is known here, so the
        // accepted attestation must be recorded before the grant is redeemed
        // (`record`), and the wallet gets the reason of a refusal.
        const walletInstanceStatus = await this.clientAttestation
            .verify(
                tenantId,
                parsed.clientAttestation,
                authorizationServerMetadata.issuer,
                walletAttestationPolicy.walletAttestationRequired,
                walletAttestationPolicy.walletProviderTrustLists,
                walletAttestationPolicy.walletAttestationStatusCheckMode,
            )
            // A verified proof of possession is accepted once: a registry
            // that fails is a server error and passes the handler below.
            .then(async (status) => {
                await assertPopUnused(
                    this.dpopProofs,
                    parsed.clientAttestation,
                ).catch((error: unknown) => {
                    if (error instanceof ClientAttestationPopReplayed)
                        throw error;
                    throw new ClientAttestationRegistryFailure(error);
                });
                return status;
            })
            .catch(async (err) => {
                if (err instanceof ClientAttestationRegistryFailure)
                    throw err.cause;
                const refusal = refusedAttestation(
                    err,
                    parsed.clientAttestation?.clientAttestationJwt,
                );
                await this.events.recordQuietly({
                    ...eventSubject,
                    ...refusal,
                    details: { endpoint: "token", ...refusal.details },
                });
                // The message may reach the wallet, see the port.
                throw new OAuthError(
                    "invalid_client",
                    err instanceof Error
                        ? err.message
                        : "Client attestation validation failed",
                    {
                        clientAuthenticationFailed: true,
                        logDetail: clientAttestationLogDetail(
                            `the token endpoint of tenant ${tenantId}`,
                            err,
                            parsed.clientAttestation?.clientAttestationJwt,
                        ),
                    },
                );
            });

        const clientAttestationJwt =
            parsed.clientAttestation?.clientAttestationJwt;
        if (clientAttestationJwt) {
            await this.events.record({
                ...eventSubject,
                type: "wallet_attestation.checked",
                details: {
                    endpoint: "token",
                    walletProvider: unverifiedJwtIssuer(clientAttestationJwt),
                    walletInstanceStatus: Boolean(walletInstanceStatus),
                },
            });
        }
        const clientKeyJkt =
            await clientInstanceKeyThumbprint(clientAttestationJwt);
        if (
            isRefreshGrant &&
            session.client_key_jkt &&
            session.client_key_jkt !== clientKeyJkt
        ) {
            // OAuth2-ATCA 10.3: refresh tokens are bound to the client instance key.
            throw new OAuthError(
                "invalid_grant",
                "The refresh_token is bound to a different client instance",
            );
        }

        if (grantType === authorizationCodeGrantIdentifier || isRefreshGrant) {
            assertIssuedToClient(
                session.auth_queries?.client_id,
                body?.client_id,
                clientAttestationJwt,
            );
        }

        // RFC 6749 Section 4.1.3: a redirect_uri sent with the token request
        // must equal the one bound by the pushed authorization request. It
        // stays optional: OAuth 2.1 and FAPI 2.0 drop the requirement because
        // PKCE, which PAR enforces here, already binds the code to the client
        // that started the flow. Codes without a bound redirect_uri (e.g.
        // interactive authorization) have nothing to compare against.
        const boundRedirectUri = session.auth_queries?.redirect_uri;
        if (
            grantType === authorizationCodeGrantIdentifier &&
            body?.redirect_uri !== undefined &&
            boundRedirectUri !== undefined &&
            body.redirect_uri !== boundRedirectUri
        ) {
            throw new OAuthError(
                "invalid_grant",
                "redirect_uri does not match the authorization request",
            );
        }

        // PAR and the interactive authorization endpoint bind every
        // authorization code to an S256 code_challenge.
        if (
            grantType === authorizationCodeGrantIdentifier &&
            checkS256Pkce(
                session.auth_queries?.code_challenge,
                session.auth_queries?.code_challenge_method,
                body?.code_verifier,
            ) !== "valid"
        ) {
            throw new OAuthError("invalid_grant", "PKCE verification failed");
        }

        const server = this.servers.forTenant(tenantId, session.id);
        const allowedSigningAlgs =
            authorizationServerMetadata.dpop_signing_alg_values_supported;
        const dpopProofChecks = dpopProofVerification(this.dpopProofs);
        let dpop: VerifyAccessTokenRequestReturn["dpop"];

        if (grantType === preAuthorizedCodeGrantIdentifier) {
            const maxAttempts =
                issuanceConfig.txCodeMaxAttempts ??
                DEFAULT_TX_CODE_MAX_ATTEMPTS;
            const expectedPreAuthorizedCode = storedCode(
                (parsed.grant as PreAuthorizedCodeGrant).preAuthorizedCode,
                session.authorization_code,
            );
            const codeExpiresAt = preAuthorizedCodeExpiresAt(
                session.createdAt,
                await this.configuration.sessionTtlSeconds(tenantId),
            );
            // Brute-force protection: the request takes one of the offer's
            // attempts before its code is compared, in one conditional
            // update. A count read with the session would let every request
            // sent in parallel test a code. Nothing but the comparison
            // comes between taking the attempt and giving it back.
            let attempt: TxCodeAttempt | undefined;
            if (session.credentialPayload?.tx_code) {
                attempt = await this.txCodeAttempts.reserve(
                    tenantId,
                    session.id,
                    maxAttempts,
                );
                if (!attempt) {
                    throw new OAuthError(
                        "invalid_grant",
                        TX_CODE_LOCKED_DESCRIPTION,
                        {
                            // Locked, all attempts held by requests under
                            // way, or the session deleted meanwhile.
                            logDetail: `Session ${session.id} has no tx_code attempt left (limit ${maxAttempts})`,
                        },
                    );
                }
            }
            // Only a wrong code keeps its attempt.
            let wrongTxCode = false;
            try {
                ({ dpop } =
                    await server.verifyPreAuthorizedCodeAccessTokenRequest({
                        grant: parsed.grant as PreAuthorizedCodeGrant,
                        accessTokenRequest: parsed.accessTokenRequest,
                        request,
                        dpop: {
                            required: accessTokenSettings.dpopRequired,
                            allowedSigningAlgs,
                            jwt: parsed.dpop?.jwt,
                            ...dpopProofChecks,
                        },
                        authorizationServerMetadata,
                        expectedPreAuthorizedCode,
                        expectedTxCode: session.credentialPayload?.tx_code,
                        preAuthorizedCodeExpiresAt: codeExpiresAt,
                    }));
            } catch (err) {
                const failure = preAuthorizedCodeError(
                    err,
                    session,
                    maxAttempts,
                    (parsed.grant as PreAuthorizedCodeGrant).txCode,
                    attempt,
                );
                wrongTxCode = failure.wrongTxCode;
                if (wrongTxCode && attempt?.last)
                    this.txCodeLockouts.locked(tenantId);
                throw failure.error;
            } finally {
                // An attempt that cannot be given back stays counted. That
                // must not replace the answer: the limit fails closed.
                if (attempt && !wrongTxCode)
                    await this.txCodeAttempts
                        .release(tenantId, session.id)
                        .catch(() => undefined);
            }
        }

        if (grantType === authorizationCodeGrantIdentifier) {
            ({ dpop } = await server
                .verifyAuthorizationCodeAccessTokenRequest({
                    grant: parsed.grant as AuthorizationCodeGrant,
                    accessTokenRequest: parsed.accessTokenRequest,
                    expectedCode: storedCode(
                        (parsed.grant as AuthorizationCodeGrant).code,
                        session.authorization_code,
                    ),
                    codeExpiresAt: session.authorization_code_expires_at,
                    request,
                    dpop: {
                        required: accessTokenSettings.dpopRequired,
                        allowedSigningAlgs,
                        jwt: parsed.dpop?.jwt,
                        expectedJwkThumbprint: session.dpop_jkt,
                        ...dpopProofChecks,
                    },
                    // Checked above already; without it the library rejects
                    // every code_verifier as a PKCE downgrade (RFC 9700 4.8.2).
                    pkce: {
                        codeChallenge: session.auth_queries!.code_challenge!,
                        codeChallengeMethod: PkceCodeChallengeMethod.S256,
                        codeVerifier: parsed.pkceCodeVerifier,
                    },
                    authorizationServerMetadata,
                })
                .catch((err) => {
                    throw oauthErrorFromLibrary(err);
                }));
        }

        if (isRefreshGrant) {
            ({ dpop } = await server
                .verifyRefreshTokenAccessTokenRequest({
                    grant: parsed.grant as RefreshTokenGrant,
                    accessTokenRequest: parsed.accessTokenRequest,
                    // The session was found by the hash of this token, and
                    // only the hash is stored.
                    expectedRefreshToken: (parsed.grant as RefreshTokenGrant)
                        .refreshToken,
                    request,
                    // RFC 9449 Section 5: refresh tokens of public clients stay bound to the DPoP key;
                    // attested clients are bound via client authentication and may use a new key.
                    dpop: {
                        required:
                            accessTokenSettings.dpopRequired ||
                            !!session.dpop_jkt,
                        allowedSigningAlgs,
                        jwt: parsed.dpop?.jwt,
                        // Only a session bound to a client instance key
                        // (checked above) may change its DPoP key: any other
                        // refresh token stays bound to the DPoP key, also
                        // when the request carries an attestation.
                        expectedJwkThumbprint:
                            clientAttestationJwt && session.client_key_jkt
                                ? undefined
                                : session.dpop_jkt,
                        ...dpopProofChecks,
                    },
                    authorizationServerMetadata,
                    // Refresh tokens stored without an expiry still expire.
                    refreshTokenExpiresAt: enforcedRefreshTokenExpiry(
                        session.refresh_token_expires_at,
                        session.createdAt,
                        refreshTokenPolicy,
                    ),
                })
                .catch((err) => {
                    throw oauthErrorFromLibrary(err);
                }));
        }

        // A refresh token without claims renews the credentials of its
        // session: not once one of them is revoked, nor while one is
        // suspended. A sealed grant was checked when it was opened.
        if (isRefreshGrant && !session.refreshGrantId)
            await assertSessionRefreshNotStopped(
                this.sealed.statuses,
                tenantId,
                session.id,
            );

        // Checked once the grant is verified, so that a code or refresh token
        // alone does not tell which configurations are disabled. A disabled
        // configuration is no longer in the published metadata,
        // which an offer must match (OID4VCI 1.0 Section 4.1.1), and a refresh
        // would issue new credentials of it: no grant of such a session gets
        // a token. Access tokens issued before stay valid.
        // The offer's configurations and those of the wallet's own
        // authorization_details, which the token would carry.
        // The JWT bounds what the credential endpoint issues. Derived once,
        // here, as it also refuses a request naming none of the offer's.
        const authorizationDetails =
            authorizationDetailsForToken(session) ??
            (await this.legacyScopeGrant(tenantId, session));
        const disabled = await this.disabledConfigurations.disabledAmong(
            tenantId,
            [
                ...new Set([
                    ...offeredConfigurationIds(session),
                    ...(authorizationDetails ?? []).flatMap((detail) =>
                        typeof detail.credential_configuration_id === "string"
                            ? [detail.credential_configuration_id]
                            : [],
                    ),
                ]),
            ],
        );
        if (disabled.length > 0) {
            throw new OAuthError(
                "invalid_grant",
                disabledGrantDescription(
                    isRefreshGrant ? "refresh_token" : "code",
                    disabled,
                ),
            );
        }

        // Key of the built-in entry, else the tenant's authorization server key chain.
        const { keyId: signingKeyId, publicJwk } =
            await this.signingKeys.resolve(
                tenantId,
                accessTokenSettings.signingKeyId,
            );

        // The token response repeats the JWT's authorization_details only
        // where the wallet should request by credential_identifier (OID4VCI
        // Sections 6.2 and 8.2).
        const responseAuthorizationDetails =
            authorizationDetailsForTokenResponse(session, authorizationDetails);
        // RFC 6749 Section 5.1. Resolved grants are stored as an array. A
        // session without one predates the scope resolution (details as the
        // wallet sent them, a JSON string, or none) and holds the requested
        // scope, not the granted one.
        const grantedScope = Array.isArray(
            session.auth_queries?.authorization_details,
        )
            ? session.auth_queries.scope
            : undefined;

        // `refreshTokenClaims: "token"`: the refresh token carries the claims,
        // resolved now; without them (a source deferred) there is none.
        const sealedRefresh =
            !isRefreshGrant && refreshTokenPolicy.sealedClaims
                ? await this.sealRefreshToken({
                      session,
                      authorizationDetails,
                      issuer: authorizationServerMetadata.issuer,
                      // The client the authorization request bound, else
                      // the one of this request.
                      clientId:
                          session.auth_queries?.client_id ?? body?.client_id,
                      dpopJkt: dpop?.jwkThumbprint ?? session.dpop_jkt,
                      clientKeyJkt,
                      walletInstanceStatus,
                      expiresAt: refreshTokenExpiresAt(
                          refreshTokenPolicy,
                          new Date(),
                      ),
                  })
                : undefined;

        if (pendingRenewal) {
            // Every check passed: the new batch gets its issuance session,
            // following the wallet attestation presented now or the sealed one.
            // Its webhook endpoint is asked for only now: asking keeps the
            // endpoint for issuance, which a refused refresh must not.
            const endpointId = await this.sealed.claims.markedEndpoint(
                tenantId,
                pendingRenewal.webhookEndpointId,
            );
            const renewal = endpointId
                ? pendingRenewal
                : withoutWebhookEndpoint(pendingRenewal);
            session.webhookEndpointId = renewal.webhookEndpointId;
            session.credentialPayload = renewal.credentialPayload;
            await this.sealed.sessions.execute({
                ...renewal,
                ...(walletInstanceStatus ? { walletInstanceStatus } : {}),
            });
            found.session = session;
        }

        // The header names the key as the JWKS publishes it, which is the
        // key chain ID only for a key without its own kid.
        const kid = publicJwk.kid ?? signingKeyId;
        const tokenResponse = await this.servers
            .forTenant(tenantId, session.id, { [kid]: signingKeyId })
            .createAccessTokenResponse({
                audience: `${this.settings.publicUrl}/issuers/${tenantId}`,
                signer: {
                    method: "custom",
                    alg: signingAlgForJwk(publicJwk),
                    kid,
                },
                subject: session.id,
                expiresInSeconds: accessTokenSettings.lifetimeSeconds,
                authorizationServer: authorizationServerMetadata.issuer,
                clientId: body?.client_id,
                dpop,
                // FAPI 2.0 SP 5.3.2.1: no refresh token rotation.
                refreshToken: refreshTokenPolicy.sealedClaims
                    ? (sealedRefresh?.token ?? false)
                    : refreshTokenPolicy.enabled && !isRefreshGrant,
                additionalAccessTokenPayload: {
                    authorization_details: authorizationDetails,
                },
                additionalAccessTokenResponsePayload: {
                    ...(responseAuthorizationDetails
                        ? {
                              authorization_details:
                                  responseAuthorizationDetails,
                          }
                        : {}),
                    ...(grantedScope ? { scope: grantedScope } : {}),
                },
            })
            .catch((err) => {
                throw new OAuthError(
                    "invalid_request",
                    "Failed to create access token response",
                    {
                        logDetail: "Error creating access token response:",
                        cause: err,
                    },
                );
            });

        if (!isRefreshGrant) {
            // A sealed refresh token is found by opening it, not by its hash.
            const refreshTokenExpiry =
                tokenResponse.refresh_token && !sealedRefresh
                    ? refreshTokenExpiresAt(refreshTokenPolicy, new Date())
                    : undefined;

            // Atomic single use: of concurrent requests for the same code,
            // only the first may mark the session consumed and receive a token.
            const redeemed = await this.sessions.updateIfUnconsumed(
                session.tenantId,
                session.id,
                {
                    consumed: true,
                    // As presented for this code: another authorization of
                    // the offer may have replaced them since it was read.
                    credentials: session.credentials,
                    completedPresentationConfigIds:
                        session.completedPresentationConfigIds,
                    // Of the claims resolved for a sealed refresh token.
                    ...(session.subjectBindings
                        ? { subjectBindings: session.subjectBindings }
                        : {}),
                    dpop_jkt: dpop?.jwkThumbprint ?? session.dpop_jkt,
                    client_key_jkt: clientKeyJkt,
                    // Credentials of the session follow this wallet instance.
                    walletInstanceStatus: walletInstanceStatus ?? null,
                    ...(refreshTokenExpiry && tokenResponse.refresh_token
                        ? {
                              refresh_token: hashRefreshToken(
                                  tokenResponse.refresh_token,
                              ),
                              refresh_token_expires_at: refreshTokenExpiry,
                          }
                        : {}),
                    // The first batch is issued from the sealed claims too,
                    // and its credentials are checked before a refresh.
                    ...(sealedRefresh
                        ? {
                              credentialPayload: inlineSealedClaims(
                                  session,
                                  sealedRefresh.claims,
                              ),
                              refreshGrantId: sealedRefresh.grantId,
                          }
                        : {}),
                },
            );
            if (!redeemed) {
                throw new OAuthError(
                    "invalid_grant",
                    "The credential offer has already been used",
                );
            }
        } else if (walletInstanceStatus && !pendingRenewal) {
            // A refresh presents the client's current wallet attestation:
            // credentials issued from now on follow its entry.
            await this.sessions.updateForTenant(session.tenantId, session.id, {
                walletInstanceStatus,
            });
        }

        await this.events.recordQuietly({
            ...eventSubject,
            type: "token.issued",
            details: {
                grantType,
                dpopBound: Boolean(dpop?.jwkThumbprint ?? session.dpop_jkt),
                refreshToken: Boolean(tokenResponse.refresh_token),
            },
        });
        return tokenResponse;
    }

    private findSession(
        tenantId: string,
        parsed: ParsedAccessTokenRequest,
    ): Promise<SessionData> {
        if (
            parsed.grant.grantType === refreshTokenGrantIdentifier &&
            looksSealed(parsed.grant.refreshToken)
        ) {
            return this.renewSealedGrant(tenantId, parsed.grant.refreshToken);
        }
        if (parsed.grant.grantType === refreshTokenGrantIdentifier) {
            return this.sessions
                .getByRefreshToken(
                    tenantId,
                    hashRefreshToken(parsed.grant.refreshToken),
                )
                .catch(() => {
                    throw new OAuthError(
                        "invalid_grant",
                        "The provided refresh_token is invalid or expired",
                    );
                });
        }
        // authorization_code and pre-authorized_code share the code column.
        const code = (parsed.accessTokenRequest["pre-authorized_code"] ??
            parsed.accessTokenRequest.code) as string | undefined;
        return this.sessions
            .getByAuthorizationCode(
                tenantId,
                code && hashAuthorizationCode(code),
            )
            .catch(() => {
                throw new OAuthError(
                    "invalid_grant",
                    "The provided authorization code is invalid or expired",
                );
            });
    }

    /**
     * The grant of a wallet-initiated `scope` request that was authorized
     * before its scope was resolved there: its refresh tokens live on and
     * would otherwise get tokens for every configuration.
     *
     * @throws OAuthError `invalid_grant` when its scope matches nothing
     */
    private async legacyScopeGrant(
        tenantId: string,
        session: SessionData,
    ): Promise<Record<string, unknown>[]> {
        const { ids } = await grantRequestedConfigurations(
            this.requestableConfigurations,
            tenantId,
            { scope: session.auth_queries?.scope },
            undefined,
            findBuiltInAuthorizationServer(
                await this.configuration.issuanceConfiguration(tenantId),
            )?.id,
        );
        if (ids.length === 0)
            throw new OAuthError(
                "invalid_grant",
                "The authorization names no credential configuration",
            );
        return grantedAuthorizationDetails(ids);
    }

    /**
     * Resolves the claims of the granted configurations, records the grant
     * and seals both into a refresh token. `undefined` when a source defers:
     * deferred claims are not known yet, so the token gets no refresh token.
     */
    private async sealRefreshToken(input: {
        session: SessionData;
        authorizationDetails: Record<string, unknown>[] | undefined;
        issuer: string;
        clientId: string | undefined;
        dpopJkt: string | undefined;
        clientKeyJkt: string | undefined;
        walletInstanceStatus: SessionData["walletInstanceStatus"];
        expiresAt: Date;
    }): Promise<
        { token: string; claims: SealedClaims; grantId: string } | undefined
    > {
        const { session } = input;
        const credentialConfigurationIds = input.authorizationDetails
            ? input.authorizationDetails.flatMap((detail) =>
                  typeof detail.credential_configuration_id === "string"
                      ? [detail.credential_configuration_id]
                      : [],
              )
            : offeredConfigurationIds(session);
        const sealed = await this.sealed.claims
            .execute({
                session,
                credentialConfigurationIds,
                // As the credential endpoint sees the built-in access token.
                identity: {
                    iss: input.issuer,
                    sub: session.id,
                    token_claims: {
                        iss: input.issuer,
                        sub: session.id,
                        ...(input.clientId
                            ? { client_id: input.clientId }
                            : {}),
                        ...(input.authorizationDetails
                            ? {
                                  authorization_details:
                                      input.authorizationDetails,
                              }
                            : {}),
                    },
                },
            })
            // The credential endpoint resolves them again and reports why.
            .catch((error: unknown) => {
                if (claimsUnavailable(error)) return undefined;
                throw error;
            });
        if (!sealed) return undefined;

        const requested = namedConfigurationIds(
            session.auth_queries?.authorization_details,
        );
        const grant: SealedRefreshGrant = {
            v: 1,
            gid: v4(),
            jti: newTokenId(),
            tid: session.tenantId,
            srv: BUILT_IN_SERVER,
            exp: Math.floor(input.expiresAt.getTime() / 1000),
            ...sealedGrantContext(session, sealed),
            ...(input.clientId ? { cid: input.clientId } : {}),
            ...(input.dpopJkt ? { dpop_jkt: input.dpopJkt } : {}),
            ...(input.clientKeyJkt
                ? { client_key_jkt: input.clientKeyJkt }
                : {}),
            ...(input.walletInstanceStatus
                ? { wis: input.walletInstanceStatus }
                : {}),
            cfg: credentialConfigurationIds,
            ...(requested.length > 0 ? { req: requested } : {}),
            claims: sealed.claims,
            ...(sealed.validUntil ? { vu: sealed.validUntil } : {}),
        };
        const token = await this.sealed.sealer.seal(grant);
        if (!fitsTokenRequest(token)) return undefined;
        await this.sealed.grants.create({
            id: grant.gid,
            tenantId: grant.tid,
            tokenIdHash: hashTokenId(grant.jti),
            expiresAt: input.expiresAt,
        });
        return { token, claims: sealed, grantId: grant.gid };
    }

    /**
     * The session a sealed refresh token issues through: a new issuance
     * session with the sealed claims, so that the refresh works after the
     * first session is gone. Only built here; it is created once the checks
     * of the request pass.
     */
    private async renewSealedGrant(
        tenantId: string,
        refreshToken: string,
    ): Promise<SessionData> {
        const invalid = () =>
            new OAuthError(
                "invalid_grant",
                "The provided refresh_token is invalid or expired",
            );
        const grant = await this.sealed.sealer.open(tenantId, refreshToken);
        const now = new Date();
        if (grant?.srv !== BUILT_IN_SERVER || sealedGrantExpired(grant, now))
            throw invalid();
        const record = await this.sealed.grants.findActive(
            tenantId,
            grant.gid,
            hashTokenId(grant.jti),
            now,
        );
        if (!record) throw invalid();
        // Turning the setting off stops the grants already handed out.
        const issuanceConfig =
            await this.configuration.issuanceConfiguration(tenantId);
        assertBuiltInAuthorizationServerEnabled(
            issuanceConfig,
            "unsupported_grant_type",
        );
        const policy = resolveRefreshTokenPolicy(issuanceConfig);
        if (!policy.enabled) {
            throw new OAuthError(
                "unsupported_grant_type",
                "Refresh tokens are disabled for this authorization server",
            );
        }
        if (!policy.sealedClaims) throw invalid();
        await assertRefreshGrantNotStopped(
            this.sealed.statuses,
            tenantId,
            grant.gid,
        );
        if (await this.sealed.claims.requiresApproval(tenantId, grant.cfg))
            throw approvalRequiredForRefresh();
        // The claims are kept while the access token of this refresh lives.
        const { lifetimeSeconds } = builtInAccessTokenSettings(issuanceConfig);
        const renewal = renewalSession(
            grant,
            {
                dpopJkt: grant.dpop_jkt,
                clientKeyJkt: grant.client_key_jkt,
                walletInstanceStatus: grant.wis,
                // Checked once the request passed its checks.
                webhookEndpointId: grant.wh,
            },
            new Date(now.getTime() + lifetimeSeconds * 1000),
        );
        const session: SessionData = {
            createdAt: now,
            updatedAt: now,
            status: SessionStatus.Active,
            useDcApi: false,
            notifications: [],
            txCodeFailedAttempts: 0,
            consumed: true,
            ...renewal,
            // The grant's expiry, checked again with the DPoP proof.
            refresh_token_expires_at: record.expiresAt,
        };
        this.pendingRenewals.set(session, renewal);
        return session;
    }
}

/**
 * Map a failed pre-authorized code verification, and tell whether the
 * `tx_code` was wrong: such a request keeps the attempt it took, and its
 * answer says so when that was the last one.
 *
 * The OAuth library reports its error code in `errorResponse.error` and
 * signals a wrong transaction code as `invalid_grant` (OID4VCI 1.0,
 * Section 6.3), so a wrong `tx_code` is recognized by comparing it with the
 * expected value. DPoP and client attestation are checked by the library
 * before the codes and report different error codes, so they are not
 * counted.
 */
function preAuthorizedCodeError(
    err: any,
    session: SessionData,
    maxAttempts: number,
    providedTxCode: string | undefined,
    attempt: TxCodeAttempt | undefined,
): { error: OAuthError; wrongTxCode: boolean } {
    const errorCode = toTokenErrorCode(err?.errorResponse?.error ?? err?.error);
    const expectedTxCode = session.credentialPayload?.tx_code;
    const wrongTxCode =
        !!attempt &&
        (errorCode === "invalid_tx_code" ||
            (errorCode === "invalid_grant" &&
                !!expectedTxCode &&
                !!providedTxCode &&
                providedTxCode !== expectedTxCode));
    if (attempt && wrongTxCode && attempt.last) {
        return {
            wrongTxCode,
            error: new OAuthError("invalid_grant", TX_CODE_LOCKED_DESCRIPTION, {
                logDetail: `Session ${session.id} locked after ${attempt.attempts} failed tx_code attempts`,
            }),
        };
    }
    return {
        wrongTxCode,
        error: new OAuthError(errorCode, describeLibraryError(err), {
            logDetail:
                attempt && wrongTxCode
                    ? `Failed tx_code attempt ${attempt.attempts}/${maxAttempts} for session ${session.id}`
                    : undefined,
        }),
    };
}

/** Carries a failure of the replay registry past the attestation handler. */
class ClientAttestationRegistryFailure extends Error {
    constructor(readonly cause: unknown) {
        super("The client attestation replay registry failed");
    }
}
