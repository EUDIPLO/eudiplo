import type {
    CredentialOfferObject,
    NotificationEvent,
} from "@openid4vc/openid4vci";
import type { VerificationResult } from "@sd-jwt/sd-jwt-vc";
import type { JWK } from "jose";
import type { WalletUnitReference } from "../../issuer/status-list/domain/wallet-unit-reference.js";
import type { WebhookConfiguration } from "../../webhook/domain/webhook-configuration.js";
import type { IssuanceError } from "./issuance-error.js";
import type { SessionOutcome } from "./session-outcome.js";
import type { SessionCleanupMode } from "./session-retention.js";
import type { SessionStatus } from "./session-state.js";
import type { SubjectBindingRecord } from "./subject-binding-record.js";

export interface SessionAuthorization {
    issuer_state?: string;
    response_type?: string;
    client_id?: string;
    redirect_uri?: string;
    resource?: string;
    scope?: string;
    code_challenge?: string;
    code_challenge_method?: string;
    dpop_jkt?: string;
    /** OIDC nonce passed through the authorization request (PAR or query). */
    nonce?: string;
    /** Request object; PAR refuses it, so it is never stored. */
    request?: string;
    request_uri?: string;
    auth_session?: string;
    state?: string;
    display?: string;
    prompt?: string;
    max_age?: number;
    ui_locales?: string;
    claims_locales?: string;
    id_token_hint?: string;
    login_hint?: string;
    acr_values?: string;
    response_mode?: string;
    authorization_details?: string | any[];
}
export interface SessionOfferRequest {
    response_type: "uri" | "dc-api" | "iso-18013-7";
    flow: "authorization_code" | "pre_authorized_code";
    tx_code?: string;
    tx_code_description?: string;
    credentialConfigurationIds: string[];
    authorization_server?: string;
    credentialClaims?: Record<
        string,
        | {
              type: "inline";
              claims: Record<string, any>;
              /**
               * Sealed claims of a refresh (`refreshTokenClaims: "token"`):
               * resolved and checked at the first token request. Never set
               * from an offer request.
               */
              sealed?: true;
              /**
               * `valid_until` (ISO 8601) of the claim source that answered at
               * the first token request. Never set from an offer request.
               */
              validUntil?: string;
          }
        | { type: "attributeProvider"; attributeProviderId: string }
        | { type: "webhook"; webhook: WebhookConfiguration }
    >;
    webhookEndpointId?: string;
    /** Overrides the issuance configuration's offer lifetime. */
    offerLifetimeSeconds?: number;
    /** Credential lifetime in seconds per credential configuration ID; only shortens `lifeTime`. */
    credentialLifetimeSeconds?: Record<string, number>;
    /** Caller reference stored with the session; plaintext, never personal data. */
    reference?: string;
}
interface SessionTransactionData {
    type: string;
    credential_ids: string[];
    [key: string]: any;
}
/**
 * The issuance policy a credential configuration of the session was issued
 * under: its ID, the version that applied and the OID the credential carries.
 */
export interface SessionIssuancePolicy {
    credentialConfigurationId: string;
    policyId: string;
    version: number;
    oid: string;
}
/** The version of a credential configuration a session issued under. */
export interface SessionCredentialConfigVersion {
    credentialConfigurationId: string;
    version: number;
}
export interface Notification {
    id: string;
    event?: NotificationEvent;
    /** OID4VCI `event_description` the wallet sent with the latest event. */
    eventDescription?: string;
    credentialConfigurationId: string;
}
/** Read-only tenant projection retained for the existing session detail response. */
interface SessionTenant {
    id: string;
    name: string;
    description?: string | null;
    status: "active" | null;
    sessionConfig?: {
        ttlSeconds?: number;
        cleanupMode?: SessionCleanupMode;
    } | null;
    statusListConfig?: {
        capacity?: number;
        bits?: 1 | 2 | 4 | 8;
        ttl?: number;
        immediateUpdate?: boolean;
        enableAggregation?: boolean;
    } | null;
    defaultKeyChains?: { access?: string } | null;
}

/**
 * The status entries of the wallet attestation (WIA) a token endpoint
 * accepted for the session: of `client_status.status` in TS3 1.5, else of
 * the top-level `status`, a status list entry, an identifier list entry or
 * both, with its `x5c` and `client_status.exp`. Issued credentials are
 * recorded with it, so that they are revoked with the wallet instance (TS3
 * 1.5 section 2.4.3). The same shape as the key attestation a credential
 * follows.
 */
export type WalletInstanceStatus = WalletUnitReference;

/** Session data shared by issuance and verification, independent of persistence/DTOs. */
export interface SessionData {
    id: string;
    createdAt: Date;
    updatedAt: Date;
    expiresAt?: Date;
    useDcApi: boolean;
    dcApiProtocol?: string;
    browserOrigin?: string;
    tenantId: string;
    tenant?: SessionTenant;
    /** Caller reference of the offer; plaintext, never personal data. */
    reference?: string | null;
    /**
     * Who created the offer: `user:<subject>` or `client:<client ID>`; for a
     * presentation see `requesterKey` in `presentation-evidence.ts`.
     */
    createdBy?: string | null;
    status: SessionStatus;
    /** SHA-256 hash of the authorization or pre-authorized code. */
    authorization_code?: string;
    authorization_code_expires_at?: Date;
    dpop_jkt?: string;
    client_key_jkt?: string;
    /** Status entries of the latest accepted wallet attestation. */
    walletInstanceStatus?: WalletInstanceStatus | null;
    /** SHA-256 hash of the refresh token; the token itself is not stored. */
    refresh_token?: string;
    /** Sealed refresh grant the session belongs to, see the session entity. */
    refreshGrantId?: string | null;
    /** When the claims are removed before the retention period ends, see the session entity. */
    claimsExpireAt?: Date;
    refresh_token_expires_at?: Date;
    request_uri?: string;
    request_uri_expires_at?: Date;
    auth_queries?: SessionAuthorization;
    offer?: CredentialOfferObject | null;
    offerUrl?: string;
    credentialPayload?: SessionOfferRequest;
    /** Plaintext copy of the offered credential configuration ids. */
    credentialConfigurationIds?: string[] | null;
    /** Configurations a wallet requested without an offer; unset for an offer. */
    requestedConfigurationIds?: string[] | null;
    /** Issuance policies of the session's credential configurations. */
    issuancePolicies?: SessionIssuancePolicy[] | null;
    /** Versions of the session's credential configurations. */
    credentialConfigVersions?: SessionCredentialConfigVersion[] | null;
    /**
     * Credential lifetime in seconds per credential configuration ID, as the
     * offer set it (`credentialLifetimeSeconds`). Every credential of the
     * configuration is issued with it, unless its `lifeTime` is shorter by
     * then.
     */
    credentialLifetimes?: Record<string, number> | null;
    /**
     * Presentation configurations whose interactive authorization step the
     * wallet completed with a verified presentation in this session.
     */
    completedPresentationConfigIds?: string[] | null;
    webhookEndpointId?: string;
    notifications: Notification[];
    requestId?: string;
    requestUrl?: string;
    requestObject?: string;
    responseEncryptionPrivateJwk?: JWK | null;
    credentials?: VerificationResult[];
    vp_nonce?: string;
    clientId?: string;
    accessKeyChainId?: string;
    walletNonce?: string;
    responseCode?: string;
    responseUri?: string;
    redirectUri?: string | null;
    parsedWebhook?: WebhookConfiguration;
    transaction_data?: SessionTransactionData[];
    skewSeconds?: number;
    externalIssuer?: string;
    authorizationServerId?: string;
    externalSubject?: string;
    errorReason?: string | null;
    failureCode?: string | null;
    outcome?: SessionOutcome | null;
    /** Latest refused credential request; null once its credential is issued. */
    lastIssuanceError?: IssuanceError | null;
    /** Latest subject-binding check per credential configuration ID. */
    subjectBindings?: Record<string, SubjectBindingRecord> | null;
    cancelReason?: string | null;
    txCodeFailedAttempts: number;
    consumed: boolean;
    consumedAt?: Date;
}

export type NewSession = Pick<SessionData, "id" | "tenantId"> &
    Partial<Omit<SessionData, "id" | "tenantId" | "tenant">>;
export type SessionUpdate = Partial<
    Omit<SessionData, "id" | "tenantId" | "tenant" | "createdAt" | "updatedAt">
>;

/** The session's result, written together with the status that decided it. */
export type SessionResultUpdate = Pick<
    SessionUpdate,
    "outcome" | "failureCode" | "errorReason"
>;

/** Who an external authorization server issued the access token to. */
export interface ExternalAuthorization {
    authorizationServerId: string;
    externalIssuer: string;
    externalSubject: string;
}
