import {
    ApiExtraModels,
    ApiHideProperty,
    ApiProperty,
    ApiPropertyOptional,
    getSchemaPath,
} from "@nestjs/swagger";
import {
    Column,
    CreateDateColumn,
    Entity,
    ManyToOne,
    PrimaryColumn,
    UpdateDateColumn,
} from "typeorm";
import { TenantEntity } from "../../../../auth/tenant/entities/tenant.entity.js";
import { encryptedJsonPaths } from "../../../../platform/data-encryption/encrypted-column.transformer.js";
import { RevocationCheckMode } from "../../../../trust/types.js";
import { AuthenticSourceDto } from "../dto/authentic-source.dto.js";
import {
    AuthenticationMethodAuth,
    AuthenticationMethodNone,
    AuthenticationMethodPresentation,
} from "../dto/authentication-config.dto.js";
import {
    BuiltInAuthorizationServerConfig,
    ChainedAuthorizationServerConfig,
    ExternalAuthorizationServerConfig,
    ManagedAuthorizationServerConfig,
    Oid4VpAuthorizationServerConfig,
} from "../dto/authorization-server-config.dto.js";
import { DisplayInfo } from "../dto/display.dto.js";
import { FederationConfig } from "../dto/federation-config.dto.js";
import { IssuerRegistrationCertificateConfig } from "../dto/issuer-registration-certificate.dto.js";
import { SignedMetadataConfig } from "../dto/signed-metadata-config.dto.js";

class WalletProviderTrustListRefDto {
    @ApiPropertyOptional({
        description:
            "Managed trust-list ID in this tenant; resolves URL and verifier automatically.",
    })
    trustListId?: string;

    @ApiProperty({ format: "uri" })
    url!: string;

    @ApiPropertyOptional({
        type: "object",
        additionalProperties: true,
        description: "JWK used to verify the trust-list JWT signature.",
    })
    verifierKey?: Record<string, unknown>;

    @ApiPropertyOptional({
        type: "string",
        description:
            "PEM-encoded public key (SPKI, -----BEGIN PUBLIC KEY-----) used to verify the trust-list JWT signature.",
    })
    verifierKeyPem?: string;

    @ApiPropertyOptional({
        type: "string",
        description:
            "Base64 DER-encoded X.509 certificate used to verify the trust-list JWT signature.",
    })
    verifierX509Der?: string;
}

/**
 * Entity to manage issuance configs
 */
@ApiExtraModels(
    AuthenticationMethodNone,
    AuthenticationMethodAuth,
    AuthenticationMethodPresentation,
    ManagedAuthorizationServerConfig,
    ExternalAuthorizationServerConfig,
    Oid4VpAuthorizationServerConfig,
    ChainedAuthorizationServerConfig,
    BuiltInAuthorizationServerConfig,
)
@Entity()
export class IssuanceConfig {
    /**
     * Tenant ID for the issuance configuration.
     */
    @ApiHideProperty()
    @PrimaryColumn()
    tenantId!: string;

    /**
     * The tenant that owns this object.
     */
    @ManyToOne(() => TenantEntity, { cascade: true, onDelete: "CASCADE" })
    tenant!: TenantEntity;

    /**
     * Value to determine the amount of credentials that are issued in a batch.
     * Default is 1.
     */
    @Column("int", { default: 1 })
    batchSize?: number;

    /**
     * Indicates whether DPoP is required for the issuance process. Default value is true.
     */
    @Column("boolean", { default: true })
    dPopRequired?: boolean;

    /**
     * Default wallet attestation requirement for managed authorization servers.
     * When enabled, wallets must provide OAuth-Client-Attestation headers.
     * Default value is false.
     */
    @Column("boolean", { default: false })
    walletAttestationRequired?: boolean;

    /**
     * Shared wallet provider trust lists for key attestations at the credential endpoint
     * and default wallet-attestation trust at managed authorization servers.
     * Each entry MUST include `verifierKey`, `verifierKeyPem` or `verifierX509Der`.
     */
    @ApiPropertyOptional({
        type: [WalletProviderTrustListRefDto],
    })
    @Column({ type: "json", nullable: true })
    walletProviderTrustLists?: WalletProviderTrustListRefDto[];

    /**
     * Status check mode for key attestations at the credential endpoint, and
     * default for wallet attestations at managed authorization servers.
     * Unset means best_effort.
     */
    @ApiPropertyOptional({
        description:
            "Status check mode for key attestations at the credential endpoint, and default for presented wallet attestations at managed authorization servers. strict rejects when the status list cannot be fetched or read; best_effort (used when unset) accepts when the list cannot be fetched but rejects an unreadable list or an index outside it; disabled skips the status check. A revoked or suspended attestation is rejected unless the check is disabled. The background check of revokeWithWalletUnit does not use this mode.",
        enum: RevocationCheckMode,
        nullable: true,
    })
    @Column("varchar", { nullable: true })
    walletAttestationStatusCheckMode?: RevocationCheckMode | null;

    /**
     * Dedicated managed authorization servers hosted by this issuer.
     * Each entry creates a distinct AS endpoint and can be bound to a different
     * presentation configuration.
     */
    @ApiProperty({
        description:
            "Dedicated managed authorization servers hosted by this issuer. At least one entry is required.",
        type: "array",
        items: {
            oneOf: [
                { $ref: getSchemaPath(ExternalAuthorizationServerConfig) },
                { $ref: getSchemaPath(Oid4VpAuthorizationServerConfig) },
                { $ref: getSchemaPath(ChainedAuthorizationServerConfig) },
                { $ref: getSchemaPath(BuiltInAuthorizationServerConfig) },
            ],
            discriminator: {
                propertyName: "type",
                mapping: {
                    external: getSchemaPath(ExternalAuthorizationServerConfig),
                    oid4vp: getSchemaPath(Oid4VpAuthorizationServerConfig),
                    chained: getSchemaPath(ChainedAuthorizationServerConfig),
                    "built-in": getSchemaPath(BuiltInAuthorizationServerConfig),
                },
            },
        },
    })
    // Upstream OIDC client secrets of chained servers are encrypted at rest.
    @Column({
        type: "json",
        nullable: true,
        transformer: encryptedJsonPaths("*.upstream.clientSecret"),
    })
    authorizationServers!: ManagedAuthorizationServerConfig[];

    /**
     * Optional OpenID Federation configuration used for trust evaluation.
     * When omitted, trust checks rely on existing LoTE trust-list behavior.
     */
    @ApiPropertyOptional({ type: () => FederationConfig })
    @Column({ type: "json", nullable: true })
    federation?: FederationConfig | null;

    /**
     * Optional registration certificate configuration for issuer metadata (`issuer_info`).
     * The JWT comes from a registrar, for example the EUDI Hub.
     */
    @ApiPropertyOptional({ type: () => IssuerRegistrationCertificateConfig })
    @Column({ type: "json", nullable: true })
    registrationCertificate?: IssuerRegistrationCertificateConfig | null;

    @Column("json", { nullable: true })
    display!: DisplayInfo[];

    /**
     * Whether the OID4VCI notification endpoint is advertised and accepts
     * requests for this issuance configuration.
     * Default: true
     */
    @ApiPropertyOptional({
        description:
            "Whether the OID4VCI notification endpoint is exposed for this issuance configuration.",
        default: true,
    })
    @Column("boolean", { default: true })
    notificationEndpointEnabled?: boolean;

    /**
     * Whether to advertise support for credential response encryption in the
     * credential issuer metadata (`credential_response_encryption`). When
     * enabled, wallets MAY request encrypted credential responses. Some
     * wallets reject issuer metadata that advertises unsupported algorithms,
     * so this defaults to false.
     * Default: false
     */
    @ApiPropertyOptional({
        description:
            "Whether `credential_response_encryption` should be advertised in the credential issuer metadata.",
        default: false,
    })
    @Column("boolean", { default: false })
    credentialResponseEncryption?: boolean;

    /**
     * Whether to advertise `credential_request_encryption` in the credential issuer metadata.
     * When enabled, the issuer publishes its encryption public key so wallets can
     * send encrypted credential requests. Set `encryption_required` to enforce it.
     * Default: false
     */
    @ApiPropertyOptional({
        description:
            "Whether `credential_request_encryption` should be advertised in the credential issuer metadata.",
        default: false,
    })
    @Column("boolean", { default: false })
    credentialRequestEncryption?: boolean;

    /**
     * Maximum number of failed tx_code (transaction code) validation attempts
     * before the pre-authorized code is invalidated. Protects against brute-force
     * attacks on the OID4VCI pre-authorized code flow.
     * Default: 5. Set to null to disable the limit (not recommended).
     */
    @ApiPropertyOptional({
        description:
            "Maximum failed tx_code attempts before the pre-authorized code is invalidated. Defaults to 5.",
        default: 5,
        nullable: true,
    })
    @Column("int", { nullable: true })
    txCodeMaxAttempts?: number;

    /**
     * Default lifetime of credential offers in seconds. After it, the offer
     * (credential offer URI, pre-authorized code, authorization flow) can no
     * longer be redeemed; tokens already issued keep their own lifetimes.
     * An offer request can override it. Unset: offers do not expire.
     */
    @ApiPropertyOptional({
        description:
            "Default lifetime of credential offers in seconds. Can be overridden per offer request. Unset: offers do not expire.",
        nullable: true,
        minimum: 1,
    })
    @Column("int", { nullable: true })
    offerLifetimeSeconds?: number | null;

    /**
     * Signed Credential Issuer metadata (OpenID4VCI 1.0 Section 12.2.3). A
     * metadata request with `Accept: application/jwt` gets the metadata as a
     * JWT, signed with the tenant's default access key chain unless
     * `keyChainId` names another; `enabled: false` turns signing off.
     */
    @ApiPropertyOptional({
        type: () => SignedMetadataConfig,
        nullable: true,
        description:
            "Settings for signed Credential Issuer metadata. Unset: a request with Accept: application/jwt gets the metadata signed with the tenant's default access key chain.",
    })
    @Column({ type: "json", nullable: true })
    signedMetadata?: SignedMetadataConfig | null;

    /**
     * Authentic sources (ETSI TS 119 478 clause 6.1) that claim source rules
     * and the authentic source authorization step of credential
     * configurations name.
     */
    @ApiPropertyOptional({
        type: () => [AuthenticSourceDto],
        nullable: true,
        description:
            "Authentic sources (ETSI TS 119 478) that claim source rules and the authentic source authorization step of credential configurations name.",
    })
    @Column({ type: "json", nullable: true })
    authenticSources?: AuthenticSourceDto[] | null;

    /**
     * The timestamp when the VP request was created.
     */
    @CreateDateColumn()
    createdAt!: Date;

    /**
     * The timestamp when the VP request was last updated.
     */
    @UpdateDateColumn()
    updatedAt!: Date;
}
