import {
    DISPLAY_COLOR_PATTERN,
    DISPLAY_DESCRIPTION_DESCRIPTION,
    DISPLAY_LOCALE_DESCRIPTION,
    DISPLAY_NAME_DESCRIPTION,
    displayColorDescription,
} from "@eudiplo/config-format/display-entries.js";
import {
    ApiExtraModels,
    ApiHideProperty,
    ApiProperty,
    ApiPropertyOptional,
    getSchemaPath,
} from "@nestjs/swagger";
import { Column, Entity, JoinColumn, ManyToOne } from "typeorm";
import { TenantEntity } from "../../../../auth/tenant/entities/tenant.entity.js";
import { KeyChainEntity } from "../../../../crypto/key/entities/key-chain.entity.js";
import { AttributeProviderEntity } from "../../attribute-provider/entities/attribute-provider.entity.js";
import { KeyAttestationsRequired } from "../../issuance/dto/key-attestations-required.dto.js";
import { WebhookEndpointEntity } from "../../webhook-endpoint/entities/webhook-endpoint.entity.js";
import { MAX_CREDENTIAL_TIME_GRANULARITY_SECONDS } from "../domain/credential-lifetime.js";
import { ActiveCredentialPolicy } from "../dto/active-credential-policy.dto.js";
import { ClaimFieldDefinitionDto } from "../dto/claim-field-definition.dto.js";
import { ClaimSources } from "../dto/claim-sources.dto.js";
import { CredentialReusePolicy } from "../dto/credential-reuse-policy.dto.js";
import { DeferredApprovalRule } from "../dto/deferred-approval-rule.dto.js";
import { SchemaMetaConfig } from "../dto/schema-meta-config.dto.js";
import { SubjectBinding } from "../dto/subject-binding.dto.js";
import { VCT } from "../dto/vct.dto.js";
import {
    IaeAction,
    IaeActionAuthenticSourceAuthorization,
    IaeActionOpenid4vpPresentation,
    IaeActionRedirectToWeb,
} from "./iae-action.dto.js";
import {
    AllowListPolicy,
    AttestationBasedPolicy,
    EmbeddedDisclosurePolicy,
    NoneTrustPolicy,
    RootOfTrustPolicy,
} from "./policies.dto.js";

export class DisplayImage {
    @ApiProperty({ description: "Image URI." })
    uri!: string;
}

/**
 * How wallets show the credential in one language, published as
 * `credential_metadata.display` in the issuer metadata (OID4VCI 1.0 Section
 * 12.2.4).
 */
export class Display {
    @ApiProperty({ description: DISPLAY_NAME_DESCRIPTION })
    name!: string;

    @ApiPropertyOptional({ description: DISPLAY_DESCRIPTION_DESCRIPTION })
    description?: string;

    @ApiProperty({ description: DISPLAY_LOCALE_DESCRIPTION })
    locale!: string;

    @ApiPropertyOptional({
        description: displayColorDescription("background"),
        pattern: DISPLAY_COLOR_PATTERN,
    })
    background_color?: string;

    @ApiPropertyOptional({
        description: displayColorDescription("text"),
        pattern: DISPLAY_COLOR_PATTERN,
    })
    text_color?: string;

    @ApiPropertyOptional({
        type: () => DisplayImage,
        description: "Background image.",
    })
    background_image?: DisplayImage;

    @ApiPropertyOptional({ type: () => DisplayImage, description: "Logo." })
    logo?: DisplayImage;
}

export const CredentialFormat = {
    MSO_MDOC: "mso_mdoc",
    SD_JWT_VC: "dc+sd-jwt",
} as const;
export type CredentialFormat =
    (typeof CredentialFormat)[keyof typeof CredentialFormat];

/**
 * Determines how SD-JWT credentials are signed and trust is established.
 * - "x5c": Include certificate chain in JWT header (certificate-based trust)
 * - "federation": Include issuer entity ID in 'iss' claim (federation-based trust)
 */
export const SdJwtTrustFormat = {
    X5C: "x5c",
    FEDERATION: "federation",
} as const;
export type SdJwtTrustFormat =
    (typeof SdJwtTrustFormat)[keyof typeof SdJwtTrustFormat];

export const CredentialProofType = {
    JWT: "jwt",
    ATTESTATION: "attestation",
} as const;
export type CredentialProofType =
    (typeof CredentialProofType)[keyof typeof CredentialProofType];

export class IssuerMetadataCredentialConfig {
    format!: CredentialFormat;

    @ApiProperty({
        type: () => [Display],
        description: "Display metadata shown by wallets, one entry per locale.",
    })
    display!: Display[];
    scope?: string;

    /**
     * Document type for mDOC credentials (e.g., "org.iso.18013.5.1.mDL").
     * Only applicable when format is "mso_mdoc".
     */
    docType?: string;

    /**
     * Key attestation requirements for JWT proofs for this credential.
     * When set, this is published in proof_types_supported.jwt.key_attestations_required
     * for this specific credential configuration.
     *
     * @see https://openid.net/specs/openid-4-verifiable-credential-issuance-1_0.html#appendix-F
     */
    @ApiPropertyOptional({ type: () => KeyAttestationsRequired })
    keyAttestationsRequired?: KeyAttestationsRequired;

    /**
     * Per-credential proof type policy.
     * If omitted, both proof types are supported with attestation as default preference.
     */
    @ApiPropertyOptional({
        type: [String],
        enum: CredentialProofType,
        description:
            "Supported proof types for this credential configuration. Defaults to ['attestation', 'jwt'].",
        example: [CredentialProofType.ATTESTATION, CredentialProofType.JWT],
    })
    proofTypesSupported?: CredentialProofType[];

    @ApiPropertyOptional({ type: () => CredentialReusePolicy })
    credentialReusePolicy?: CredentialReusePolicy;
}

@ApiExtraModels(
    AttestationBasedPolicy,
    NoneTrustPolicy,
    AllowListPolicy,
    RootOfTrustPolicy,
    VCT,
    IaeActionOpenid4vpPresentation,
    IaeActionRedirectToWeb,
    IaeActionAuthenticSourceAuthorization,
    WebhookEndpointEntity,
)
@Entity()
export class CredentialConfig {
    @Column("varchar", { primary: true })
    id!: string;

    @Column("varchar", { nullable: true })
    description?: string | null;

    @ApiHideProperty()
    @Column("varchar", { primary: true })
    tenantId!: string;

    /**
     * The tenant that owns this object.
     */
    @ManyToOne(() => TenantEntity, { cascade: true, onDelete: "CASCADE" })
    tenant!: TenantEntity;

    /**
     * Version of the configuration: 1 when created, increased by every
     * change of a field that affects issued credentials. Instance state, not
     * part of the configuration document; read-only in the API.
     */
    @ApiProperty({
        description:
            "Version of the configuration: 1 when created, increased by every change of a field that affects issued credentials (all fields except description, disabled, schemaMeta and webhookEndpointId). Read-only; each version is kept under /issuer/credentials/{id}/versions.",
        example: 1,
    })
    @Column("int", { default: 1 })
    version!: number;

    /**
     * A disabled configuration is left out of the issuer metadata and refuses
     * new offers, the redemption of open offers and refresh tokens of
     * sessions that include it. Wallets that already hold an access token,
     * deferred transactions, notifications and status changes of issued
     * credentials keep working.
     */
    @ApiPropertyOptional({
        description:
            "A disabled configuration is left out of the issuer metadata and refuses new offers, the redemption of open offers and refresh tokens of sessions that include it. Wallets that already hold an access token, deferred transactions, notifications and status changes of issued credentials keep working.",
        default: false,
    })
    @Column("boolean", { default: false })
    disabled?: boolean;

    @ApiProperty({ type: () => IssuerMetadataCredentialConfig })
    @Column("json")
    config!: IssuerMetadataCredentialConfig;

    @Column("json")
    fields!: ClaimFieldDefinitionDto[];

    /**
     * Reference to the attribute provider used for fetching claims.
     * Optional: if set, claims will be fetched from this provider during issuance.
     */
    @Column("varchar", { nullable: true })
    attributeProviderId?: string | null;

    /**
     * Issuance policy (ID) whose rules the configuration must meet. Every
     * credential issued under it carries the policy OID
     * (`credential_policy_oid`).
     */
    @Column("varchar", { nullable: true })
    policyId?: string | null;

    @ManyToOne(() => AttributeProviderEntity, {
        createForeignKeyConstraints: false,
    })
    @JoinColumn([
        { name: "attributeProviderId", referencedColumnName: "id" },
        { name: "tenantId", referencedColumnName: "tenantId" },
    ])
    attributeProvider?: AttributeProviderEntity;

    /**
     * Webhook endpoint for the events of credentials of this configuration:
     * wallet unit revocation (`revokeWithWalletUnit`), credential status and
     * deferred transactions. Without it, they go to the webhook endpoint of
     * the offer, as notifications always do.
     */
    @Column("varchar", { nullable: true })
    webhookEndpointId?: string | null;

    @ManyToOne(() => WebhookEndpointEntity, {
        createForeignKeyConstraints: false,
    })
    @JoinColumn([
        { name: "webhookEndpointId", referencedColumnName: "id" },
        { name: "tenantId", referencedColumnName: "tenantId" },
    ])
    webhookEndpoint?: WebhookEndpointEntity;

    @ApiPropertyOptional({
        description:
            "VCT as a URI string (e.g., urn:eudi:pid:de:1) or as an object for EUDIPLO-hosted VCT",
        anyOf: [
            { type: "string", description: "VCT URI string" },
            { $ref: getSchemaPath(VCT) },
            { type: "null" },
        ],
    })
    @Column("json", { nullable: true })
    vct?: string | VCT | null;

    @Column("boolean", { default: false })
    keyBinding?: boolean;

    /**
     * Reference to the key chain used for signing.
     * Optional: if not specified, the default attestation key chain will be used.
     */
    @Column("varchar", { nullable: true })
    keyChainId?: string;

    @ManyToOne(() => KeyChainEntity, { createForeignKeyConstraints: false })
    @JoinColumn([
        { name: "keyChainId", referencedColumnName: "id" },
        { name: "tenantId", referencedColumnName: "tenantId" },
    ])
    keyChain?: KeyChainEntity;

    @Column("boolean", { default: false })
    statusManagement?: boolean;

    /**
     * Optional issuer-side policy limiting how many credentials of this
     * configuration a subject may hold active at once. When enabled, issuing a
     * new credential to a subject revokes that subject's previously issued
     * credentials for this configuration.
     *
     * Requires `statusManagement`, since revocation relies on status entries.
     *
     * Distinct from `credentialReusePolicy` (issuer metadata published to
     * wallets); this one is enforced by the issuer at issuance time.
     */
    @Column("json", { nullable: true })
    activeCredentials?: ActiveCredentialPolicy | null;

    /**
     * Revoke issued credentials when a wallet unit attestation they were
     * bound to is revoked: the key attestation of the proof (OpenID4VCI 1.0,
     * Appendix D.1) or the wallet attestation the built-in authorization
     * server accepted (Appendix E), whose status list entries are recorded
     * with each credential and checked every `WALLET_UNIT_STATUS_CHECK_INTERVAL`
     * seconds until the credential is revoked or expires.
     *
     * Requires `statusManagement`, and `config.keyAttestationsRequired` or a
     * wallet attestation required by the built-in authorization server.
     * Applies to credentials issued while it is enabled.
     */
    @Column("boolean", { default: false })
    revokeWithWalletUnit?: boolean;

    /**
     * List of Interactive Authorization Endpoint (IAE) actions to execute
     * before credential issuance. Actions are executed in order.
     *
     * Each action can be:
     * - `openid4vp_presentation`: Request a verifiable presentation from the wallet
     * - `redirect_to_web`: Redirect user to a web page for additional interaction
     * - `authentic_source_authorization`: The person signs in at an authentic
     *   source (ETSI TS 119 478) and authorizes EUDIPLO there
     *
     * If empty or not set, no interactive authorization is required.
     *
     * @example
     * [
     *   { "type": "openid4vp_presentation", "presentationConfigId": "pid-config" },
     *   { "type": "redirect_to_web", "url": "https://example.com/verify", "label": "Additional Verification" }
     * ]
     */
    @ApiProperty({
        description:
            "List of IAE actions to execute before credential issuance",
        type: "array",
        items: {
            oneOf: [
                { $ref: getSchemaPath(IaeActionOpenid4vpPresentation) },
                { $ref: getSchemaPath(IaeActionRedirectToWeb) },
                { $ref: getSchemaPath(IaeActionAuthenticSourceAuthorization) },
            ],
        },
        nullable: true,
        required: false,
    })
    @Column("json", { nullable: true })
    iaeActions?: IaeAction[] | null;

    /**
     * For SD-JWT credentials: determines whether to include certificate chain (x5c)
     * or use federation-based trust (iss claim).
     * Default: "x5c" (federation must be explicitly selected)
     */
    @Column("varchar", { nullable: true, default: "x5c" })
    sdJwtTrustFormat?: SdJwtTrustFormat | null;

    @Column("int", { nullable: true })
    lifeTime?: number;

    /**
     * Granularity in seconds of the credential's time claims, 1 to 3600: the
     * issuance time is rounded down to a multiple of it and the expiry
     * (`lifeTime`) up. Null: 3600, the full hour. With a smaller value,
     * credentials of one batch, and of requests close together, can be linked
     * by their times.
     */
    @ApiPropertyOptional({
        type: "integer",
        nullable: true,
        minimum: 1,
        maximum: MAX_CREDENTIAL_TIME_GRANULARITY_SECONDS,
    })
    @Column("int", { nullable: true })
    timeGranularity?: number | null;

    /**
     * TS11 schema metadata configuration for EUDI Catalogue of Attestations.
     *
     * When present, EUDIPLO can generate a SchemaMeta object per the TS11 spec
     * using the GET /issuer/credentials/:id/schema-metadata endpoint.
     *
     * @experimental The underlying TS11 specification is not yet finalized.
     */
    @ApiPropertyOptional({ type: () => SchemaMetaConfig })
    @Column("json", { nullable: true })
    schemaMeta?: SchemaMetaConfig | null;

    /**
     * Embedded disclosure policy (discriminated union by `policy`).
     * The discriminator metadata is retained for OpenAPI schema generation.
     */
    @ApiProperty({
        oneOf: [
            { $ref: getSchemaPath(AttestationBasedPolicy) },
            { $ref: getSchemaPath(NoneTrustPolicy) },
            { $ref: getSchemaPath(AllowListPolicy) },
            { $ref: getSchemaPath(RootOfTrustPolicy) },
        ],
    })
    @Column("json", { nullable: true })
    embeddedDisclosurePolicy?: EmbeddedDisclosurePolicy | null;

    /**
     * Per-claim source rules: permitted sources in order, maximum age, what
     * happens when no source answers, and verification at an authentic
     * source. Null when claims come from `attributeProviderId` or the offer.
     */
    @ApiPropertyOptional({ type: () => ClaimSources, nullable: true })
    @Column("json", { nullable: true })
    claimSources?: ClaimSources | null;

    /**
     * Checks that the claims from the attribute provider or a deferred
     * completion belong to the person whose credential (usually the PID) was
     * presented before issuance: claim pairs to compare, normalisations, and
     * the action per outcome (`match`, `mismatch`, `incomplete`). With a rule,
     * the attribute provider response has to carry the session ID.
     */
    @ApiPropertyOptional({ type: () => SubjectBinding, nullable: true })
    @Column("json", { nullable: true })
    subjectBinding?: SubjectBinding | null;

    /**
     * Approval of every credential before it is issued: issuance is deferred
     * (OID4VCI 1.0 Section 9) and the dataset waits until a person with
     * `issuance:approve` approves it, or two different people with
     * `fourEyes`. Null when credentials are issued without approval.
     */
    @ApiPropertyOptional({ type: () => DeferredApprovalRule, nullable: true })
    @Column("json", { nullable: true })
    approval?: DeferredApprovalRule | null;

    /**
     * IDs of the authorization server entries of the issuance configuration
     * that may authorize this credential. Null when every authorization
     * server of the tenant may.
     */
    @ApiPropertyOptional({
        description:
            "IDs of the authorization servers of the issuance configuration (authorizationServers[].id) that may authorize this credential. When set, the credential is issued only for an access token of one of them: offers use one of them, authorization requests for the configuration are refused at every other server, and so is the credential request. An ID that names no enabled server allows none. Unset: every authorization server of the tenant.",
        type: [String],
        nullable: true,
    })
    @Column("json", { nullable: true })
    authorizationServers?: string[] | null;
}
