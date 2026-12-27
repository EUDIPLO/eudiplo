import {
    ApiExtraModels,
    ApiHideProperty,
    ApiProperty,
    ApiPropertyOptional,
    getSchemaPath,
} from "@nestjs/swagger";
import { CredentialOfferObject } from "@openid4vc/openid4vci";
import { VerificationResult } from "@sd-jwt/sd-jwt-vc";
import { JWK } from "jose";
import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    ManyToOne,
    PrimaryColumn,
    UpdateDateColumn,
} from "typeorm";
import { TenantEntity } from "../../auth/tenant/entities/tenant.entity.js";
import { AuthorizeQueries } from "../../issuer/issuance/oid4vci/authorization/authorize/dto/authorize-request.dto.js";
import { OfferRequestDto } from "../../issuer/issuance/oid4vci/dto/offer-request.dto.js";
import {
    EncryptedJsonTransformer,
    encryptedJsonPaths,
} from "../../platform/data-encryption/index.js";
import { TransactionData } from "../../verifier/presentations/entities/presentation-config.entity.js";
import { WebhookConfig } from "../../webhook/webhook.dto.js";
import type { IssuanceError } from "../domain/issuance-error.js";
import type {
    Notification,
    SessionCredentialConfigVersion,
    SessionIssuancePolicy,
    WalletInstanceStatus,
} from "../domain/session-data.js";
import { SessionOutcome } from "../domain/session-outcome.js";
import { SessionDeletionProtection } from "../domain/session-retention.js";
import { SessionStatus } from "../domain/session-state.js";
import type { SubjectBindingRecord } from "../domain/subject-binding-record.js";
import { IssuanceErrorDto } from "../dto/issuance-error.dto.js";
import { SessionCredentialConfigVersionDto } from "../dto/session-credential-config-version.dto.js";
import { SessionIssuancePolicyDto } from "../dto/session-issuance-policy.dto.js";
import { SessionOutcomeDto } from "../dto/session-outcome.dto.js";
import { SubjectBindingRecordDto } from "../dto/subject-binding-record.dto.js";

/**
 * Entity representing a user session in the application.
 * It includes various properties such as credentials, authorization code,
 * request URI, authorization queries, and more.
 */
@ApiExtraModels(SubjectBindingRecordDto)
@Entity()
@Index("IDX_session_tenant_created_at", ["tenantId", "createdAt"])
@Index("IDX_session_tenant_updated_at", ["tenantId", "updatedAt"])
@Index("IDX_session_tenant_status", ["tenantId", "status"])
@Index("IDX_session_tenant_request_id", ["tenantId", "requestId"])
@Index("IDX_session_tenant_reference", ["tenantId", "reference"])
@Index("IDX_session_wallet_nonce", ["walletNonce"])
// The token endpoint and PAR find a session by these values on every request.
@Index("IDX_session_tenant_authorization_code", [
    "tenantId",
    "authorization_code",
])
@Index("IDX_session_tenant_refresh_token", ["tenantId", "refresh_token"])
@Index("IDX_session_tenant_request_uri", ["tenantId", "request_uri"])
@Index("IDX_session_claims_expire_at", ["claimsExpireAt"])
export class Session {
    /**
     * Unique identifier for the session.
     */
    @PrimaryColumn("uuid")
    id!: string;

    /**
     * The timestamp when the request was created.
     */
    @CreateDateColumn()
    createdAt!: Date;

    /**
     * The timestamp when the request was last updated.
     */
    @UpdateDateColumn()
    updatedAt!: Date;

    /**
     * The timestamp after which a wallet can no longer redeem the offer or
     * presentation request. Not set for offers without a lifetime.
     */
    @Column({ nullable: true })
    expiresAt?: Date;

    /**
     * Flag indicating whether to use the DC API for the presentation request.
     */
    @Column("boolean", { nullable: true })
    useDcApi!: boolean;

    /**
     * "iso-18013-7" for ISO 18013-7 Annex C (org.iso.mdoc via DC API); unset
     * for OID4VP sessions, with or without DC API. Only unset sessions are
     * answered at the OID4VP endpoints.
     */
    @Column("varchar", { nullable: true })
    dcApiProtocol?: string;

    /**
     * Browser page origin recorded at offer time for BrowserHandover session transcript.
     * Used exclusively by the ISO 18013-7 Annex C flow.
     */
    @Column("varchar", { nullable: true })
    browserOrigin?: string;

    /**
     * Tenant ID for multi-tenancy support.
     */
    @Column("varchar")
    tenantId!: string;

    /**
     * The tenant that owns this object.
     */
    @ManyToOne(() => TenantEntity, {
        cascade: true,
        onDelete: "CASCADE",
        eager: true,
    })
    tenant!: TenantEntity;

    /**
     * Caller-provided reference of the offer, e.g. an order or case id of the
     * integrating system. Stored in plaintext and kept when the session is
     * anonymized, so it must not contain personal data.
     */
    @Column("varchar", { nullable: true })
    reference?: string | null;

    /**
     * The sealed refresh grant (`refreshTokenClaims: "token"`) this issuance
     * session belongs to: the session of the first batch and every session a
     * refresh created. A `refresh_grant` ID for the built-in authorization
     * server, the authorization session ID for the chained and OID4VP ones.
     * Holds no personal data.
     */
    @Column("varchar", { nullable: true })
    refreshGrantId?: string | null;

    /**
     * When the session's claims are removed, before its retention period
     * ends: set on the session a sealed refresh creates, to a minute after
     * the expiry of its access token, so the claims the refresh token carried are kept
     * only while the wallet can use them. Null for every other session.
     * Internal: not part of the API schema.
     */
    @ApiHideProperty()
    @Column({ nullable: true })
    claimsExpireAt?: Date;

    /**
     * Status of the session.
     */
    @ApiProperty({ enum: SessionStatus })
    @Column("varchar", { nullable: true, default: "active" })
    status!: SessionStatus;

    // issuance specific fields
    /**
     * SHA-256 hash of the authorization or pre-authorized code of the
     * session, see `hashAuthorizationCode`. The code itself is not stored.
     */
    @Column("varchar", { nullable: true })
    authorization_code?: string;
    /**
     * Expiration timestamp of the authorization code issued by the authorization endpoint.
     * Not set for pre-authorized codes.
     */
    @Column({ nullable: true })
    authorization_code_expires_at?: Date;
    /**
     * JWK thumbprint of the DPoP key the session's tokens are bound to.
     * Set from the PAR request (DPoP header or `dpop_jkt`) or at token issuance.
     */
    @Column("varchar", { nullable: true })
    dpop_jkt?: string;
    /**
     * JWK thumbprint of the client instance key (client attestation `cnf`)
     * the refresh token is bound to.
     */
    @Column("varchar", { nullable: true })
    client_key_jkt?: string;
    /**
     * Status list or identifier list entry and `x5c` of the latest wallet
     * attestation a token endpoint accepted for the session. Credentials
     * issued with `revokeWithWalletUnit` are recorded with it, so that they
     * are revoked with the wallet instance. Internal: not part of the API
     * schema.
     */
    @ApiHideProperty()
    @Column("json", { nullable: true })
    walletInstanceStatus?: WalletInstanceStatus | null;
    /**
     * SHA-256 hash of the refresh token for the session, which is used to
     * obtain a new access token. The token itself is not stored.
     */
    @Column("varchar", { nullable: true })
    refresh_token?: string;
    /**
     * Expiration timestamp for the refresh token.
     * Used to validate refresh_token grant requests.
     */
    @Column({ nullable: true })
    refresh_token_expires_at?: Date;
    /**
     * Request URI from the authorization request.
     */
    @Column("varchar", { nullable: true })
    request_uri?: string;
    /**
     * Expiration timestamp of the PAR request_uri. Set to the time of use once
     * the request_uri was redeemed, making it single-use.
     */
    @Column({ nullable: true })
    request_uri_expires_at?: Date;
    /**
     * Authorization queries associated with the session.
     * Encrypted at rest.
     */
    @Column("text", { nullable: true, transformer: EncryptedJsonTransformer })
    auth_queries?: AuthorizeQueries;

    /**
     * Credential offer object containing details about the credential offer or presentation request.
     * Encrypted at rest.
     */
    @Column("text", { nullable: true, transformer: EncryptedJsonTransformer })
    offer?: CredentialOfferObject | null;

    /**
     * Offer URL for the credential offer.
     */
    @Column("varchar", { nullable: true })
    offerUrl?: string;

    /**
     * Credential payload containing the offer request details.
     * Encrypted at rest - may contain sensitive claim data.
     */
    @Column("text", { nullable: true, transformer: EncryptedJsonTransformer })
    credentialPayload?: OfferRequestDto;
    /**
     * Credential configuration ids of the issuance offer. Stored in plaintext
     * (unlike {@link credentialPayload}) so the session list can filter by them.
     */
    @Column("json", { nullable: true })
    credentialConfigurationIds?: string[] | null;
    /**
     * Credential configuration ids a wallet requested without an offer.
     * Plaintext like {@link credentialConfigurationIds}, for the same filter,
     * but nobody offered them. Unset for the session of an offer.
     */
    @ApiPropertyOptional({
        type: [String],
        nullable: true,
        description:
            "Credential configuration ids a wallet requested without an offer; unset for the session of an offer.",
    })
    @Column("json", { nullable: true })
    requestedConfigurationIds?: string[] | null;
    /**
     * Issuance policy (ID, version and OID) of each credential configuration
     * of the session that references one. Recorded when the offer is created
     * and updated with the version that applied when a credential is issued.
     */
    @ApiProperty({
        type: [SessionIssuancePolicyDto],
        nullable: true,
        required: false,
    })
    @Column("json", { nullable: true })
    issuancePolicies?: SessionIssuancePolicy[] | null;
    /**
     * Version of each credential configuration of the session. Recorded when
     * the offer is created and updated with the version a credential was
     * issued under, also when it is issued later (deferred).
     */
    @ApiProperty({
        type: [SessionCredentialConfigVersionDto],
        nullable: true,
        required: false,
    })
    @Column("json", { nullable: true })
    credentialConfigVersions?: SessionCredentialConfigVersion[] | null;
    /**
     * Credential lifetime in seconds per credential configuration ID, as the
     * offer set it (`credentialLifetimeSeconds`). Credentials of the
     * configuration are issued with it, unless its `lifeTime` is shorter
     * when they are signed.
     */
    @ApiPropertyOptional({
        type: "object",
        additionalProperties: { type: "integer" },
        nullable: true,
        description:
            "Credential lifetime in seconds per credential configuration ID, as the offer set it. Credentials of the configuration are issued with it, unless its lifeTime is shorter when they are signed.",
    })
    @Column("json", { nullable: true })
    credentialLifetimes?: Record<string, number> | null;
    /**
     * Presentation configurations whose interactive authorization step the
     * wallet completed with a verified presentation in this session; an
     * issuance policy's `requiredPresentationConfigId` is checked against
     * them. Internal: not part of the API schema.
     */
    @ApiHideProperty()
    @Column("json", { nullable: true })
    completedPresentationConfigIds?: string[] | null;
    /**
     * ID of the webhook endpoint to notify about issuance status.
     */
    @Column("varchar", { nullable: true })
    webhookEndpointId?: string;
    /**
     * Notifications associated with the session.
     */
    @Column("json", { default: JSON.stringify([]) })
    notifications!: Notification[];

    // presentation specific fields

    /**
     * The ID of the presentation configuration associated with the session.
     */
    @Column("varchar", { nullable: true })
    requestId?: string;

    /**
     * The URL of the presentation auth request.
     */
    @Column("varchar", { nullable: true })
    requestUrl?: string;

    /**
     * Signed presentation auth request.
     */
    @Column("varchar", { nullable: true })
    requestObject?: string;

    /**
     * Per-authorization-request private encryption key used to decrypt
     * wallet responses. Encrypted at rest. Not part of any API response.
     */
    @ApiHideProperty()
    @Column("text", { nullable: true, transformer: EncryptedJsonTransformer })
    responseEncryptionPrivateJwk?: JWK | null;

    /**
     * Verified credentials from the presentation process.
     * Encrypted at rest - contains personal information.
     */
    @Column("text", { nullable: true, transformer: EncryptedJsonTransformer })
    credentials?: VerificationResult[];

    /**
     * Nonce from the Verifiable Presentation request.
     */
    @Column("varchar", { nullable: true })
    vp_nonce?: string;

    /**
     * Who created the credential offer: `user:<subject>` or
     * `client:<client ID>`. The four-eyes rule of deferred issuance with
     * approval keeps this person from giving the second approval. On a
     * presentation session, who requested the presentation:
     * `client:<client ID>`, `oidc_client:<client ID>` for an OpenID Connect
     * sign-in, `user_via:<client ID>` for a user (named in the audit log
     * only), or `user` or `system` when no client is known.
     */
    @Column("varchar", { nullable: true })
    createdBy?: string | null;

    /**
     * Client ID used in the OID4VP authorization request.
     */
    @Column("varchar", { nullable: true })
    clientId?: string;

    /**
     * Access key chain chosen when the OID4VP request was created. The
     * request object is signed with this key chain, so it stays the one
     * `clientId` was derived from when the tenant's default access key chain
     * changes in between.
     */
    @Column("varchar", { nullable: true })
    accessKeyChainId?: string;

    /**
     * Cryptographic random nonce with which the wallet names the session instead of its ID.
     * Presentations use it in request_uri, response_uri and state (OID4VP Section 13.3:
     * request-id separate from the transaction-id); issuance offers in the credential_offer_uri
     * and as issuer_state. Issuance sessions created before 10.0 have their ID as walletNonce.
     */
    @Column("varchar", { nullable: true })
    walletNonce?: string;

    /**
     * Cryptographic random code generated after successful VP Token processing.
     * Per OID4VP spec Section 13.3, included in redirect_uri so only the legitimate
     * frontend (which receives the redirect) can confirm the session completed.
     */
    @Column("varchar", { nullable: true })
    responseCode?: string;

    /**
     * Response URI used in the OID4VP authorization request.
     */
    @Column("varchar", { nullable: true })
    responseUri?: string;

    /**
     * Redirect URI to which the user-agent should be redirected after the presentation is completed.
     */
    @Column("varchar", { nullable: true })
    redirectUri?: string | null;

    /**
     * Where to send the claims webhook response.
     * The webhook API key is encrypted at rest.
     */
    @Column("json", {
        nullable: true,
        transformer: encryptedJsonPaths("auth.config.value"),
    })
    parsedWebhook?: WebhookConfig;

    /**
     * Transaction data to include in the OID4VP authorization request.
     * Can be overridden per-request from the presentation configuration.
     */
    @Column("json", { nullable: true })
    transaction_data?: TransactionData[];

    /**
     * Per-session clock skew tolerance for presentation credential JWT time validation.
     */
    @Column("int", { nullable: true })
    skewSeconds?: number;

    // External authorization server fields (for wallet-initiated flows with external AS like Keycloak)

    /**
     * The issuer (iss) of the external authorization server token.
     * Set when a wallet presents a token from an external AS.
     */
    @Column("varchar", { nullable: true })
    externalIssuer?: string;

    /**
     * Identifier of the authorization server selected when this issuance session
     * was created. Required for deterministic mapping of external AS access
     * tokens back to the correct issuance session.
     */
    @Column("varchar", { nullable: true })
    authorizationServerId?: string;

    /**
     * The subject (sub) from the external authorization server token.
     * Used to identify the user at the external AS.
     */
    @Column("varchar", { nullable: true })
    externalSubject?: string;

    /**
     * Error reason if the session failed.
     * Stores the error message when status is 'failed'.
     */
    @Column("text", { nullable: true })
    errorReason?: string | null;

    /**
     * Machine-readable failure code when status is 'failed' (e.g.
     * `trust_chain_not_trusted`). Stable across credential and trust-list
     * formats; consumers branch on this rather than parsing {@link errorReason}.
     */
    @Column("varchar", { nullable: true })
    failureCode?: string | null;

    /**
     * Structured outcome (success or failure, who decided it, provenance and
     * diagnostics, per credential). Set when a presentation is answered or a
     * wallet sends its first OID4VCI notification; verbose detail stays in
     * the session log only.
     */
    @ApiProperty({ type: SessionOutcomeDto, nullable: true, required: false })
    @Column("json", { nullable: true })
    outcome?: SessionOutcome | null;

    /**
     * Latest refused credential request of an issuance session. The status
     * does not change, so the wallet can send the request again; cleared once
     * a credential of the same configuration is issued or deferred.
     */
    @ApiPropertyOptional({
        type: IssuanceErrorDto,
        nullable: true,
        description:
            "Latest refused credential request of an issuance session. The session stays open for another attempt; null once the credential is issued or deferred.",
    })
    @Column("json", { nullable: true })
    lastIssuanceError?: IssuanceError | null;

    /**
     * Latest subject-binding check per credential configuration: whether the
     * claims from the attribute provider or a deferred completion belong to
     * the person whose credential was presented. Holds digests of the
     * compared values, never the values.
     */
    @ApiPropertyOptional({
        type: "object",
        additionalProperties: { $ref: getSchemaPath(SubjectBindingRecordDto) },
        nullable: true,
        description:
            "Latest subject-binding check per credential configuration ID, without claim values.",
    })
    @Column("json", { nullable: true })
    subjectBindings?: Record<string, SubjectBindingRecord> | null;

    /**
     * Reason the operator gave when cancelling the session (status
     * `cancelled`). Null when none was given or for sessions cancelled before
     * the reason was stored; the session log keeps it as well.
     */
    @Column("text", { nullable: true })
    cancelReason?: string | null;

    /**
     * Number of wrong tx_code (transaction code) values sent for the offer,
     * plus the token requests whose code is being compared right now.
     * Enforces the brute-force protection of the pre-authorized code flow.
     * Kept when the offer is redeemed.
     */
    @Column("int", { default: 0 })
    txCodeFailedAttempts!: number;

    /**
     * Flag indicating whether the session offer has been consumed.
     * Prevents replay attacks by ensuring each offer can only be used once.
     * For OID4VCI: set after successful token exchange, or when the first
     * credential request with a token of an external authorization server is
     * accepted.
     * For OID4VP: set after successful response validation.
     */
    @Column("boolean", { default: false })
    consumed!: boolean;

    /**
     * Timestamp of the first consumption event for the session offer.
     * For OID4VCI this can be URI resolution or later flow completion.
     * Null if no consumption event has happened yet.
     */
    @Column({ nullable: true })
    consumedAt?: Date;

    /**
     * Why the session cannot be deleted: `legal_hold` while a legal hold
     * names it or its reference, `issuance_record` for an issuance session
     * whose credentials carry a status while the tenant keeps issuance
     * records. Empty when it can be deleted. Computed for the API, not
     * stored.
     */
    @ApiProperty({
        enum: SessionDeletionProtection,
        enumName: "SessionDeletionProtection",
        isArray: true,
        required: false,
        description:
            "Why the session cannot be deleted: `legal_hold` while a legal hold names the session or its reference, `issuance_record` for an issuance session whose credentials carry a status while the tenant keeps issuance records. Empty when it can be deleted.",
    })
    deletionProtection?: SessionDeletionProtection[];
}
