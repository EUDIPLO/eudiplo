import { UnsupportedClaimPattern } from "@eudiplo/config-format/claim-patterns.js";
import { publishableDisplayEntries } from "@eudiplo/config-format/display-entries.js";
import {
    ConflictException,
    Inject,
    Injectable,
    NotFoundException,
} from "@nestjs/common";
import type { CredentialConfigurationSupported } from "@openid4vc/openid4vci";
import type { Jwk } from "@owf/jose";
import { CryptoImplementationService } from "../../../crypto/key/crypto-implementation/crypto-implementation.service.js";
import {
    DEFAULT_SIGNING_ALG,
    type KmsSigningAlg,
    signingAlgForCurve,
} from "../../../crypto/key/domain/signing-algs.js";
import { KeyChainService } from "../../../crypto/key/key-chain.service.js";
import { KeyUsageType } from "../../../crypto/key/types/key-usage-type.js";
import type { SessionData as Session } from "../../../session/domain/session-data.js";
import type { IssuedStatusEntry } from "../../status-list/domain/issued-status-entry.js";
import type { WalletUnitReference } from "../../status-list/domain/wallet-unit-reference.js";
import { IssueCredential } from "./application/issue-credential.js";
import {
    CREDENTIAL_SETTINGS,
    type CredentialSettings,
} from "./credential-settings.js";
import {
    assertClaimsMatchConfiguration,
    InvalidCredentialClaims,
} from "./domain/credential-claims-validation.js";
import type { CredentialConfiguration as CredentialConfig } from "./domain/credential-configuration.js";
import { hostedVctDocument, hostedVctUrl } from "./domain/hosted-vct.js";
import { requiresKeyProof } from "./domain/key-proof-requirement.js";
import {
    CredentialFormat,
    CredentialProofType,
} from "./entities/credential.entity.js";
import { InvalidClaimsException } from "./exceptions/invalid-claims.exception.js";
import {
    CREDENTIAL_CONFIGURATION_REPOSITORY,
    type CredentialConfigurationRepository,
} from "./ports/credential-configuration.repository.js";
import {
    type BuildCredentialConfigOptions,
    buildMsoMdocConfig,
    buildSdJwtDcConfig,
    MSO_MDOC_FORMAT,
    type ProofTypesSupported,
    type TypedCredentialConfig,
    toCredentialConfigurationSupported,
} from "./types/credential-config-types.js";
import { buildClaims } from "./utils/derive.js";
import { buildClaimsMetadata, mdocDefaultNamespace } from "./utils/index.js";
import type { ClaimFieldDefinition } from "./utils/types.js";

/**
 * Service for managing credentials and their configurations.
 * Delegates actual credential issuance to format-specific services.
 */
@Injectable()
export class CredentialsService {
    private static readonly DEFAULT_PROOF_TYPES: CredentialProofType[] = [
        CredentialProofType.ATTESTATION,
        CredentialProofType.JWT,
    ];

    /**
     * Constructor for CredentialsService.
     * @param configService
     * @param credentialConfigRepo
     * @param webhookService
     * @param credentialIssuerFormats
     * @param cryptoImplementationService
     */
    constructor(
        @Inject(CREDENTIAL_SETTINGS)
        private readonly settings: CredentialSettings,
        @Inject(CREDENTIAL_CONFIGURATION_REPOSITORY)
        private readonly credentialConfigurationRepository: CredentialConfigurationRepository,
        private readonly issueCredential: IssueCredential,
        private readonly cryptoImplementationService: CryptoImplementationService,
        private readonly keyChainService: KeyChainService,
    ) {}

    /**
     * Returns a single credential configuration by ID.
     * @param id The credential configuration ID
     * @param tenantId The tenant ID
     * @returns The credential configuration or null if not found
     */
    async getCredentialConfig(
        id: string,
        tenantId: string,
    ): Promise<CredentialConfig | null> {
        return this.credentialConfigurationRepository.findForTenant(
            tenantId,
            id,
        );
    }

    /**
     * Returns tenant credential configurations, optionally filtered by IDs.
     * Throws when one or more requested IDs do not exist.
     */
    async getCredentialConfigsForTenant(
        tenantId: string,
        ids?: string[],
    ): Promise<CredentialConfig[]> {
        if (!ids?.length) {
            return this.credentialConfigurationRepository.listForTenant(
                tenantId,
            );
        }

        const uniqueIds = Array.from(new Set(ids));
        const configs =
            await this.credentialConfigurationRepository.listForTenant(
                tenantId,
                uniqueIds,
            );

        if (configs.length !== uniqueIds.length) {
            const foundIds = new Set(configs.map((config) => config.id));
            const missing = uniqueIds.filter((id) => !foundIds.has(id));
            throw new ConflictException(
                `Credential configuration(s) not found: ${missing.join(", ")}`,
            );
        }

        return configs;
    }

    /**
     * Returns the credential configuration that is required for oid4vci
     * @param tenantId
     * @returns
     */
    async getCredentialConfigurationSupported(
        tenantId: string,
        { includeDisabled = false }: { includeDisabled?: boolean } = {},
    ): Promise<Record<string, CredentialConfigurationSupported>> {
        const credentialConfigurationsSupported: Record<
            string,
            CredentialConfigurationSupported
        > = {};

        // A disabled configuration is not published; requests of sessions
        // that include it are still parsed against it (`includeDisabled`).
        const configs = (
            await this.credentialConfigurationRepository.listForTenant(tenantId)
        ).filter((config) => includeDisabled || !config.disabled);

        const signingAlgs = await Promise.all(
            configs.map((entity) => this.signingAlgOf(entity, tenantId)),
        );
        for (const [index, entity] of configs.entries()) {
            const builtConfig = this.buildCredentialConfiguration(
                entity,
                tenantId,
                signingAlgs[index],
            );
            credentialConfigurationsSupported[entity.id] =
                toCredentialConfigurationSupported(
                    builtConfig,
                ) as CredentialConfigurationSupported;
        }
        return credentialConfigurationsSupported;
    }

    /**
     * Builds a typed credential configuration from the stored entity.
     * Uses format-specific builders for proper type safety.
     * @param entity The credential config entity from the database
     * @param tenantId The tenant ID for generating URLs
     * @returns A properly typed credential configuration
     */
    private buildCredentialConfiguration(
        entity: CredentialConfig,
        tenantId: string,
        signingAlg: KmsSigningAlg,
    ): TypedCredentialConfig & { disclosure_policy?: unknown } {
        const format = entity.config.format;

        if (format === MSO_MDOC_FORMAT) {
            // For mDOC, algorithms are COSE numbers
            const algs = this.cryptoImplementationService.getSigningAlgs(
                format,
                signingAlg,
            ) as number[];
            return this.buildMdocConfiguration(entity, algs);
        } else {
            // For SD-JWT, algorithms are JOSE strings
            const algs = this.cryptoImplementationService.getSigningAlgs(
                format,
                signingAlg,
            ) as string[];
            return this.buildSdJwtConfiguration(entity, tenantId, algs);
        }
    }

    /**
     * The algorithm the credential is signed with: that of its attestation
     * key chain. Without one the metadata still renders, with the default.
     */
    private async signingAlgOf(
        entity: CredentialConfig,
        tenantId: string,
    ): Promise<KmsSigningAlg> {
        try {
            const keyChain = await this.keyChainService.findByUsageType(
                tenantId,
                KeyUsageType.Attestation,
                entity.keyChainId,
            );
            return (
                signingAlgForCurve(keyChain.activeJwk.crv) ??
                DEFAULT_SIGNING_ALG
            );
        } catch (error) {
            if (error instanceof NotFoundException) return DEFAULT_SIGNING_ALG;
            throw error;
        }
    }

    private resolveConfiguredProofTypes(
        config: CredentialConfig["config"],
    ): CredentialProofType[] {
        const configured = config.proofTypesSupported;
        if (!Array.isArray(configured) || configured.length === 0) {
            return [...CredentialsService.DEFAULT_PROOF_TYPES];
        }

        const supported = new Set(configured);
        return CredentialsService.DEFAULT_PROOF_TYPES.filter((proofType) =>
            supported.has(proofType),
        );
    }

    /**
     * Builds `proof_types_supported` for a credential configuration.
     *
     * Both proof types only carry `key_attestations_required` when key attestations
     * are configured as required, otherwise wallets are not required to attach a
     * key attestation. Credential requests are checked against the same
     * requirements.
     */
    private buildProofTypesSupported(
        config: CredentialConfig["config"],
        algs: string[],
    ): ProofTypesSupported {
        const supportedProofTypes = this.resolveConfiguredProofTypes(config);
        // An empty key_storage / user_authentication list means "no
        // constraint"; the metadata only allows non-empty arrays, so it is
        // omitted (an empty object still requires a key attestation).
        const configuredKeyAttestations = config.keyAttestationsRequired
            ? Object.fromEntries(
                  Object.entries(config.keyAttestationsRequired).filter(
                      ([, values]) =>
                          Array.isArray(values) && values.length > 0,
                  ),
              )
            : undefined;
        const proofTypesSupported: Record<string, Record<string, unknown>> = {};

        if (supportedProofTypes.includes(CredentialProofType.ATTESTATION)) {
            proofTypesSupported.attestation = {
                proof_signing_alg_values_supported: algs,
                ...(configuredKeyAttestations && {
                    key_attestations_required: {
                        ...configuredKeyAttestations,
                    },
                }),
            };
        }

        if (supportedProofTypes.includes(CredentialProofType.JWT)) {
            proofTypesSupported.jwt = {
                proof_signing_alg_values_supported: algs,
                ...(configuredKeyAttestations && {
                    key_attestations_required: {
                        ...configuredKeyAttestations,
                    },
                }),
            };
        }

        return proofTypesSupported as ProofTypesSupported;
    }

    /**
     * The binding methods and proof types a configuration publishes, or
     * nothing when its credential requests carry no key proofs
     * (`requiresKeyProof`).
     */
    private buildKeyBinding(
        entity: CredentialConfig,
        bindingMethod: "jwk" | "cose_key",
    ): BuildCredentialConfigOptions["keyBinding"] {
        if (!requiresKeyProof(entity)) return undefined;
        return {
            bindingMethods: [bindingMethod],
            // Proofs are signed by the wallet, so they accept every algorithm
            // EUDIPLO verifies, not only the one of the credential's key chain.
            proofTypesSupported: this.buildProofTypesSupported(
                entity.config,
                this.cryptoImplementationService.getAlgs(
                    CredentialFormat.SD_JWT_VC,
                ) as string[],
            ),
        };
    }

    /**
     * @param defaultNamespace for `mso_mdoc`, the namespace the issuer puts
     *   claims in that name none (see {@link mdocDefaultNamespace})
     */
    private buildCredentialMetadata(
        entity: CredentialConfig,
        defaultNamespace?: string,
    ): Record<string, unknown> | undefined {
        const metadata: Record<string, unknown> = {};
        // OID4VCI 1.0 Section 12.2.4: `display`, when present, is a non-empty array of
        // entries with numerical CSS colors, one per language. Configurations stored before
        // these checks may still break the last two rules until they are saved again.
        if (entity.config.display?.length) {
            metadata.display = publishableDisplayEntries(entity.config.display);
        }
        if (entity.fields.length > 0) {
            metadata.claims = buildClaimsMetadata(
                entity.fields as any,
                defaultNamespace,
            );
        }
        if (entity.config.credentialReusePolicy) {
            metadata.credential_reuse_policy =
                entity.config.credentialReusePolicy;
        }
        return Object.keys(metadata).length > 0 ? metadata : undefined;
    }

    /**
     * Proof requirements of a credential configuration: whether its requests
     * carry key proofs at all (`requiresKeyProof`), the supported proof
     * types and, when configured, the key attestation requirements every
     * proof has to meet.
     */
    async getProofRequirementsForCredentialConfig(
        tenantId: string,
        credentialConfigurationId: string,
    ): Promise<{
        keyProofRequired: boolean;
        proofTypes: CredentialProofType[];
        keyAttestationsRequired?: CredentialConfig["config"]["keyAttestationsRequired"];
        /** Whether credentials follow the wallet unit and its maintenance period. */
        revokeWithWalletUnit: boolean;
    }> {
        const config =
            await this.credentialConfigurationRepository.findForTenant(
                tenantId,
                credentialConfigurationId,
            );

        if (!config) {
            throw new ConflictException(
                `Credential configuration '${credentialConfigurationId}' not found`,
            );
        }

        return {
            keyProofRequired: requiresKeyProof(config),
            proofTypes: this.resolveConfiguredProofTypes(config.config),
            keyAttestationsRequired:
                config.config.keyAttestationsRequired ?? undefined,
            revokeWithWalletUnit: config.revokeWithWalletUnit === true,
        };
    }

    /**
     * The approval rule of a credential configuration; null when its
     * credentials are issued without approval or it does not exist.
     */
    async approvalFor(
        tenantId: string,
        credentialConfigurationId: string,
    ): Promise<{ fourEyes?: boolean } | null> {
        const config =
            await this.credentialConfigurationRepository.findForTenant(
                tenantId,
                credentialConfigurationId,
            );
        return config?.approval ?? null;
    }

    /**
     * The claims a credential of the configuration gets when no claims were
     * resolved for it: those built from its fields, as issuance builds them.
     */
    async defaultClaims(
        tenantId: string,
        credentialConfigurationId: string,
    ): Promise<Record<string, unknown>> {
        const config =
            await this.credentialConfigurationRepository.getForTenant(
                tenantId,
                credentialConfigurationId,
            );
        return buildClaims(config.fields as ClaimFieldDefinition[]) as Record<
            string,
            unknown
        >;
    }

    /**
     * Builds an mDOC credential configuration
     */
    private buildMdocConfiguration(
        entity: CredentialConfig,
        algs: number[],
    ): TypedCredentialConfig & { disclosure_policy?: unknown } {
        const doctype = entity.config.docType;
        if (!doctype) {
            throw new ConflictException(
                `mDOC credential configuration ${entity.id} missing required docType`,
            );
        }

        // Build credential_metadata with display and claims. Claims without
        // a namespace are issued in the docType's default namespace, so their
        // claims path pointers name it (OID4VCI 1.0 Appendix C.2).
        const credentialMetadata = this.buildCredentialMetadata(
            entity,
            mdocDefaultNamespace(doctype),
        );

        // An mDOC is always bound to its device key; `keyBinding` does not
        // apply to it (see `requiresKeyProof`).
        const config = buildMsoMdocConfig(
            doctype,
            {
                signingAlgorithms: algs,
                keyBinding: this.buildKeyBinding(entity, "cose_key"),
            },
            credentialMetadata,
            entity.config.scope,
        );

        // Add disclosure policy if present
        if (entity.embeddedDisclosurePolicy) {
            const policy = { ...entity.embeddedDisclosurePolicy };
            delete (policy as Record<string, unknown>)["$schema"];
            return { ...config, disclosure_policy: policy };
        }

        return config;
    }

    /**
     * Builds an SD-JWT (dc+sd-jwt) credential configuration
     */
    private buildSdJwtConfiguration(
        entity: CredentialConfig,
        tenantId: string,
        algs: string[],
    ): TypedCredentialConfig & { disclosure_policy?: unknown } {
        // Resolve VCT - can be a string URI, an object (hosted by EUDIPLO), or null
        let vct: string;
        if (entity.vct && typeof entity.vct === "object") {
            vct = hostedVctUrl(this.settings.publicUrl, tenantId, entity.id);
        } else if (typeof entity.vct === "string") {
            // Use the string URI directly
            vct = entity.vct;
        } else {
            throw new ConflictException(
                `SD-JWT credential configuration ${entity.id} missing required vct`,
            );
        }

        // Build credential_metadata with display and claims
        const credentialMetadata = this.buildCredentialMetadata(entity);

        const config = buildSdJwtDcConfig(
            vct,
            {
                signingAlgorithms: algs,
                keyBinding: this.buildKeyBinding(entity, "jwk"),
            },
            credentialMetadata,
            entity.config.scope,
        );

        // Add disclosure policy if present
        if (entity.embeddedDisclosurePolicy) {
            const policy = { ...entity.embeddedDisclosurePolicy };
            delete (policy as Record<string, unknown>)["$schema"];
            return { ...config, disclosure_policy: policy };
        }

        return config;
    }

    /**
     * Validates claims against the schema derived from the credential configuration fields.
     * @throws InvalidClaimsException (409) naming claim paths, never claim values, or a stored claim pattern that cannot be used
     */
    async validateClaimsForCredential(
        credentialConfigurationId: string,
        claims: Record<string, unknown>,
        tenantId: string,
    ): Promise<void> {
        const credentialConfiguration =
            await this.credentialConfigurationRepository.getForTenant(
                tenantId,
                credentialConfigurationId,
            );
        try {
            assertClaimsMatchConfiguration(credentialConfiguration, claims);
        } catch (error) {
            throw toInvalidClaimsException(error);
        }
    }

    /**
     * Issues a credential based on the provided configuration and session.
     * Delegates to format-specific issuer services.
     * @param credentialConfigurationId
     * @param holderCnf The proven holder key; absent for a configuration whose requests carry no key proofs
     * @param session
     * @param preloadedClaims Claims resolved from the session's claim source; without them, the static defaults are issued
     * @param issuanceSetId Opaque identifier grouping credentials issued with one access token
     * @param walletUnit Wallet unit attestation that attested `holderCnf`, if any
     * @param validUntil End of validity the source of the claims gave, if any
     * @returns
     */
    async getCredential(
        credentialConfigurationId: string,
        holderCnf: Jwk | undefined,
        session: Session,
        preloadedClaims?: Record<string, any>,
        issuanceSetId?: string,
        walletUnit?: WalletUnitReference,
        issuedStatusEntries?: IssuedStatusEntry[],
        validUntil?: Date,
    ) {
        return this.issueCredential
            .execute({
                credentialConfigurationId,
                holderKey: holderCnf,
                session,
                preloadedClaims,
                issuanceSetId,
                walletUnit,
                issuedStatusEntries,
                validUntil,
            })
            .catch((error: unknown) => {
                throw toInvalidClaimsException(error);
            });
    }

    /**
     * The type metadata document EUDIPLO hosts for a credential configuration
     * whose `vct` is an object, as the exact string the endpoint serves. The
     * SD-JWT VC issuer hashes the same string for `vct#integrity`.
     */
    async getHostedVctDocument(
        credentialId: string,
        tenantId: string,
    ): Promise<string> {
        const credentialConfig = await this.credentialConfigurationRepository
            .getForTenant(tenantId, credentialId)
            .catch(() => {
                throw new ConflictException(
                    `Credential configuration with id ${credentialId} not found`,
                );
            });
        if (!credentialConfig.vct) {
            throw new ConflictException(
                `VCT for credential configuration with id ${credentialId} not found`,
            );
        }
        // If vct is a string URI, this endpoint doesn't apply
        if (typeof credentialConfig.vct === "string") {
            throw new ConflictException(
                `VCT for credential configuration with id ${credentialId} is a URI, not hosted by this server`,
            );
        }
        return hostedVctDocument(
            credentialConfig.vct,
            hostedVctUrl(
                this.settings.publicUrl,
                tenantId,
                credentialConfig.id,
            ),
        );
    }
}

/** Maps the domain errors to the HTTP-facing exception; other errors pass through. */
function toInvalidClaimsException(error: unknown): unknown {
    return error instanceof InvalidCredentialClaims ||
        error instanceof UnsupportedClaimPattern
        ? new InvalidClaimsException(error.message)
        : error;
}
