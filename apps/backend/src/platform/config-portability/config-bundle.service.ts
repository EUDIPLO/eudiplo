import { createHash } from "node:crypto";
import { sanitizeClaimFields } from "@eudiplo/config-format/claim-constraints.js";
import {
    assertConfigBundle,
    withoutRetiredResources,
} from "@eudiplo/config-format/config-bundle.js";
import {
    CONFIG_SINGLETON_IDS,
    isRetiredConfigIssue,
    resourceId,
    schemaUrl,
    serializeDocument,
} from "@eudiplo/config-format/config-format.js";
import {
    type ConfigChange,
    type ConfigPlaceholder,
    configChanges,
    escapeConfigPlaceholders,
    readConfigFileValues,
    stableConfigJson,
} from "@eudiplo/config-format/config-values.js";
import { publishableDisplayEntries } from "@eudiplo/config-format/display-entries.js";
import { kmsHostBoundSetting } from "@eudiplo/config-format/kms-catalogue.js";
import {
    secretFieldReferences,
    secretFieldValues,
} from "@eudiplo/config-format/secret-fields.js";
import {
    isOutboundSecretField,
    secretSourceRefusal,
} from "@eudiplo/config-format/secret-policy.js";
import { exportedSecretVariable } from "@eudiplo/config-format/tenant-placeholders.js";
import {
    BadRequestException,
    ConflictException,
    Inject,
    Injectable,
    NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { compare as compareSecret } from "bcrypt";
import { In, Not, Repository } from "typeorm";
import { AUTH_SETTINGS, type AuthSettings } from "../../auth/auth-settings.js";
import {
    ClientsManagedByIdentityProvider,
    NAMED_CLIENT_SECRET_KEYCLOAK,
} from "../../auth/client/domain/client-data.js";
import {
    DEFAULT_KEY_CHAIN_ENTRIES,
    type DefaultKeyChains,
    defaultKeyChainsOrNull,
} from "../../auth/tenant/domain/tenant-data.js";
import {
    type KeyChainConfigurationChange,
    KeyChainReferences,
} from "../../crypto/key/application/key-chain-references.js";
import { authorizationServerKeyChainUsageRefusal } from "../../crypto/key/domain/authorization-server-keys.js";
import { isSelfSignedDer } from "../../crypto/key/domain/certificate-issuer.js";
import { normalizedCredentialHeaders } from "../../crypto/key/domain/credential-headers.js";
import { defaultKeyChainUsageRefusal } from "../../crypto/key/domain/default-access-key-chain.js";
import {
    describeKeyChainReferences,
    isKeyChainReferenceKind,
    keyChainReferenceId,
} from "../../crypto/key/domain/key-chain-reference.js";
import { privateKeyExportAllowed } from "../../crypto/key/domain/private-key-export.js";
import {
    type KeyChainEntity,
    KeyUsage,
} from "../../crypto/key/entities/key-chain.entity.js";
import { KmsKeyOwnershipService } from "../../crypto/key/kms/kms-key-ownership.service.js";
import { KmsTenantConfigService } from "../../crypto/key/kms/kms-tenant-config.service.js";
import type { KmsConfig } from "../../crypto/key/schemas/kms-config.schema.js";
import { KeyUsageType } from "../../crypto/key/types/key-usage-type.js";
import { WALLET_UNIT_SOURCE_REMEDY } from "../../issuer/configuration/credentials/domain/wallet-unit-revocation-policy.js";
import { authenticSourceKeyChainUsageRefusal } from "../../issuer/configuration/issuance/domain/authentic-source-key-chain.js";
import { withoutRemovedChainedVp } from "../../issuer/configuration/issuance/domain/removed-authorization-servers.js";
import {
    signedMetadataKeyChainRefusal,
    signedMetadataKeyChainUsageRefusal,
} from "../../issuer/configuration/issuance/domain/signed-metadata.js";
import type { IssuancePolicyRules } from "../../issuer/configuration/issuance-policy/domain/issuance-policy.js";
import { issuancePolicyImportConflicts } from "../../issuer/configuration/issuance-policy/domain/issuance-policy-plan.js";
import { importedWithoutWalletUnitSource } from "../../issuer/configuration/wallet-unit-source/domain/wallet-unit-source-plan.js";
import { WebhookEndpointReferences } from "../../issuer/configuration/webhook-endpoint/application/webhook-endpoint-references.js";
import {
    describeWebhookEndpointReferences,
    isWebhookEndpointReferenceKind,
} from "../../issuer/configuration/webhook-endpoint/domain/webhook-endpoint-reference.js";
import {
    type ConfigurationChange,
    TrustListReferences,
} from "../../issuer/trust-list/application/trust-list-references.js";
import {
    entityKeyChainReferences,
    entityKeyChainUsageRefusal,
    storedEntityKeyChains,
} from "../../issuer/trust-list/domain/trust-list-entity-key-chains.js";
import { takesWalletProviders } from "../../issuer/trust-list/domain/trust-list-profile.js";
import {
    describeTrustListReferences,
    isTrustListReferenceKind,
    trustListProfileInUseMessage,
    trustListReferenceId,
} from "../../issuer/trust-list/domain/trust-list-reference.js";
import {
    trustListKeyChainUsageRefusal,
    trustListSigningKeyChain,
} from "../../issuer/trust-list/domain/trust-list-signing-key-chain.js";
import { trustListConfig } from "../../issuer/trust-list/trust-list-config.js";
import { FileEntity } from "../../storage/entities/files.entity.js";
import { FilesService } from "../../storage/files.service.js";
import {
    type FederationTrustAnchorConfigurationChange,
    FederationTrustAnchorReferences,
} from "../../trust/federation-trust-anchor/application/federation-trust-anchor-references.js";
import {
    describeFederationTrustAnchorReferences,
    federationTrustAnchorReferenceId,
    isFederationTrustAnchorReferenceKind,
} from "../../trust/federation-trust-anchor/domain/federation-trust-anchor-reference.js";
import { PresentationConfigReferences } from "../../verifier/presentations/application/presentation-config-references.js";
import { PresentationRegistrationCertificateService } from "../../verifier/presentations/configuration/presentation-registration-certificate.service.js";
import {
    describePresentationConfigReferences,
    isPresentationConfigReferenceKind,
    presentationConfigReferenceId,
} from "../../verifier/presentations/domain/presentation-config-reference.js";
import { presentationRedirectProblem } from "../../verifier/presentations/domain/presentation-redirect.js";
import {
    SECRET_REFERENCES,
    type SecretReferences,
} from "../secrets/application/secret-references.js";
import {
    SecretReferenceInvalidError,
    SecretReferenceRefusedError,
} from "../secrets/domain/secret-errors.js";
import { isSecretRef } from "../secrets/domain/secret-field-value.js";
import {
    SECRET_FIELD_VALUES,
    type SecretFieldValues,
} from "../secrets/tenant-secrets/application/secret-field-values.js";
import {
    TenantSecretRefused,
    TenantSecretUnknown,
    useRefusal,
} from "../secrets/tenant-secrets/domain/tenant-secret.js";
import type { UpdateSecret } from "../secrets/tenant-secrets/schemas/tenant-secret.schema.js";
import { TenantSecretService } from "../secrets/tenant-secrets/tenant-secret.service.js";
import {
    clientSecretValue,
    referenceWithoutPolicy,
} from "./client-secret-reference.js";
import { ConfigBundleRepositories } from "./config-bundle-repositories.service.js";
import { ConfigDocumentValidationService } from "./config-document-validation.service.js";
import { ConfigKmsReferenceService } from "./config-kms-reference.service.js";
import { ConfigMigrationService } from "./config-migration.service.js";
import {
    ConfigOwnershipService,
    isFolderSource,
    sourceInScope,
} from "./config-ownership.service.js";
import { ConfigResourceRegistry } from "./config-resource.registry.js";
import type {
    ConfigBundle,
    ConfigBundleRequirement,
    ConfigDocument,
    ConfigFile,
    ConfigImportMode,
    ConfigImportPlan,
    ConfigImportPlanItem,
    ConfigMigrationIssue,
    ConfigPlanOptions,
    ConfigResourceKind,
} from "./config-resource.types.js";
import { documentAppliedAsIs } from "./config-source-hash.js";
import { readDocumentFile, wholePlaceholderPaths } from "./document-file.js";
import {
    clientDocumentRefusal,
    clientKeptWarning,
    clientNotExportedWarning,
    clientsManagedByIdentityProvider,
} from "./idp-managed-clients.js";
import {
    appliedKeyChainType,
    appliedKmsProvider,
    appliedRotationPolicy,
    externalKeyIds,
    keyChainProviderChange,
    keyChainSettingsSpec,
} from "./key-chain-document.js";
import { keyChainPrivateKeys } from "./key-chain-secret-reference.js";
import { type NamedSecretUse, namedSecretUses } from "./named-secret-uses.js";
import { OutboundSecretExport } from "./outbound-secret-export.js";
import {
    normalizedSecretSpec,
    type SecretDocumentSpec,
    secretDocumentValue,
    secretSpec,
    storedSourceValue,
} from "./secret-document.js";
import { SecretFieldReferenceError } from "./secret-field-reference.js";
import {
    directSourceReferences,
    rewrittenByPlan,
    secretSourcesAfter,
} from "./secret-source-conflicts.js";
import { newStatusListCapacityIssue } from "./status-list-capacity-issue.js";

const OMITTED_FIELDS = new Set([
    "tenant",
    "tenantId",
    "createdAt",
    "updatedAt",
    "readerAuthCache",
    "cwt",
    "list",
    "statusList",
    "previousJwk",
    "previousCertificate",
    "previousKeyExpiry",
    "retiredKeys",
    "lastRotatedAt",
]);

function sha256(value: string | Buffer): string {
    return createHash("sha256").update(value).digest("hex");
}

/**
 * The configuration revision also leaves out signed artifacts such as a trust
 * list's `jwt`, which change when the list is signed again, not when its
 * configuration changes. Exports keep `jwt`: an imported registration
 * certificate is configuration.
 */
const REVISION_OMITTED_FIELDS = new Set([...OMITTED_FIELDS, "jwt"]);

function canonicalize(
    value: unknown,
    omitted: ReadonlySet<string> = OMITTED_FIELDS,
): unknown {
    if (Array.isArray(value))
        return value.map((item) => canonicalize(item, omitted));
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
            .filter(([key, item]) => !omitted.has(key) && item !== undefined)
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([key, item]) => [key, canonicalize(item, omitted)]),
    );
}

function pathMatches(pattern: string, path: string): boolean {
    const expected = pattern.split(".");
    const actual = path.split(".");
    return (
        expected.length === actual.length &&
        expected.every((part, index) => part === "*" || part === actual[index])
    );
}

/**
 * A copy of `value` in which `change` replaces each value at a path that one
 * of `patterns` (`a.*.b`) matches, given with that path. Values elsewhere
 * are copied as they are.
 */
function mapSensitiveLeaves(
    patterns: readonly string[],
    value: unknown,
    change: (item: unknown, path: string[]) => unknown,
    path: string[] = [],
): unknown {
    if (Array.isArray(value))
        return value.map((item, index) =>
            mapSensitiveLeaves(patterns, item, change, [
                ...path,
                String(index),
            ]),
        );
    if (!value || typeof value !== "object") return value;
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
        const itemPath = [...path, key];
        const dotted = itemPath.join(".");
        output[key] = patterns.some((pattern) => pathMatches(pattern, dotted))
            ? change(item, itemPath)
            : mapSensitiveLeaves(patterns, item, change, itemPath);
    }
    return output;
}

/** What reading the reference of a client secret gave, read once per plan. */
type ClientSecretRead = { value: string } | { refusal: string };

/**
 * The secret a plan compares with the stored hash: the value of a reference
 * that was read, nothing for one that was refused, and the document's own
 * secret when it names no reference.
 */
function comparedClientSecret(
    read: ClientSecretRead | undefined,
    documentSecret: string,
): string | undefined {
    if (!read) return documentSecret;
    return "value" in read ? read.value : undefined;
}

/** The action a plan item gets from its state, in order of precedence. */
function planAction(state: {
    blocked: boolean;
    skip: boolean;
    unchanged: boolean;
    exists: boolean;
}): ConfigImportPlanItem["action"] {
    if (state.blocked) return "blocked";
    if (state.skip) return "skip";
    if (state.unchanged) return "unchanged";
    return state.exists ? "update" : "create";
}

/** The plan items by `<kind>/<id>`. */
function planActions(
    items: ConfigImportPlanItem[],
): Map<string, ConfigImportPlanItem> {
    return new Map(items.map((item) => [`${item.kind}/${item.id}`, item]));
}

/** The documents an import writes and the IDs it deletes, by kind. */
function importedResources(
    documents: ConfigDocument[],
    items: ConfigImportPlanItem[],
) {
    const actions = planActions(items);
    return {
        written: (kind: ConfigResourceKind) =>
            documents.filter((document) => {
                const action = actions.get(
                    `${kind}/${resourceId(document)}`,
                )?.action;
                return (
                    document.kind === kind &&
                    (action === "create" || action === "update")
                );
            }),
        deleted: (kind: ConfigResourceKind) =>
            new Set(
                items
                    .filter(
                        (item) =>
                            item.action === "delete" && item.kind === kind,
                    )
                    .map((item) => item.id),
            ),
    };
}

/**
 * What the importer keeps of the `stored` spec where a document of a kind
 * that can name other resources leaves it out; undefined for kinds that keep
 * no reference. A trust list keeps the key chain that signs it and takes the
 * defaults for the rest. Of a client and the tenant only the field that can
 * name a secret matters here.
 */
function keptWhenOmitted(
    kind: ConfigResourceKind,
    stored: Record<string, unknown>,
): Record<string, unknown> | undefined {
    switch (kind) {
        case "IssuanceConfig":
        case "CredentialConfig":
        case "PresentationConfig":
        case "StatusList":
            return stored;
        case "TrustList":
            return { keyChainId: stored.keyChainId };
        case "Client":
            return { secret: stored.secret };
        case "Tenant":
            return { statusListPublication: stored.statusListPublication };
        default:
            return undefined;
    }
}

/** Records a blocking issue on its plan item, if any, and in `issues`. */
function block(
    item: ConfigImportPlanItem | undefined,
    issues: ConfigMigrationIssue[],
    issue: ConfigMigrationIssue,
): void {
    if (item) {
        item.issues.push(issue);
        item.action = "blocked";
    }
    issues.push(issue);
}

/**
 * The values of a resource as an exported document holds them. Stored text is
 * data, and a file of a tenant folder resolves `${VAR}` from the backend's
 * environment, so every `${` is written in its escaped form `$${`: placed in
 * the folder, the export gives back the text and reads no variable. The
 * placeholders the export itself writes for secrets are added afterwards
 * (`redact`). A client's spec arrives escaped already: clientSpec escapes
 * the stored fields before it adds the placeholder of the secret. A KMS
 * configuration has no escaped form and keeps the placeholders of its file.
 */
function exportedValues(kind: ConfigResourceKind, spec: unknown): unknown {
    if (kind === "KmsConfig" || kind === "Client") return spec;
    return escapeConfigPlaceholders(spec);
}

/**
 * The secret reference an export of `tenantId` writes for the secret at
 * `path` of a resource, and the environment variable it names. The name lies
 * among the tenant's own variables, `EUDIPLO_<TENANT>__*`, which the tenant
 * names without a grant (exportedSecretVariable).
 */
function exportedSecret(
    tenantId: string,
    kind: ConfigResourceKind,
    id: string,
    path: string,
): { variable: string; reference: string } {
    const variable = exportedSecretVariable(tenantId, kind, id, path);
    return { variable, reference: `\${env:${variable}}` };
}

/** The escaped form `$${`, which a file and an export write for stored text. */
const ESCAPED_PLACEHOLDER = "$$" + "{";

/** `value` without the `$` of its escaped form, as the field reads it. */
const unescapedSecretField = (value: string) =>
    value.startsWith(ESCAPED_PLACEHOLDER) ? value.slice(1) : value;

@Injectable()
export class ConfigBundleService {
    constructor(
        private readonly repos: ConfigBundleRepositories,
        @InjectRepository(FileEntity)
        private readonly files: Repository<FileEntity>,
        private readonly filesService: FilesService,
        private readonly kmsTenantConfigService: KmsTenantConfigService,
        private readonly kmsReferenceService: ConfigKmsReferenceService,
        private readonly kmsKeyOwnershipService: KmsKeyOwnershipService,
        private readonly registry: ConfigResourceRegistry,
        private readonly migrationService: ConfigMigrationService,
        private readonly documentValidationService: ConfigDocumentValidationService,
        private readonly ownershipService: ConfigOwnershipService,
        private readonly configService: ConfigService,
        private readonly trustListReferences: TrustListReferences,
        private readonly federationTrustAnchorReferences: FederationTrustAnchorReferences,
        private readonly keyChainReferences: KeyChainReferences,
        private readonly presentationConfigReferences: PresentationConfigReferences,
        private readonly webhookEndpointReferences: WebhookEndpointReferences,
        @Inject(AUTH_SETTINGS)
        private readonly authSettings: AuthSettings,
        private readonly registrationCertificates: PresentationRegistrationCertificateService,
        @Inject(SECRET_REFERENCES)
        private readonly secrets: SecretReferences,
        @Inject(SECRET_FIELD_VALUES)
        private readonly secretValues: SecretFieldValues,
        private readonly tenantSecrets: TenantSecretService,
    ) {}

    /**
     * Leaf certificate of the stored access key chain a presentation config
     * document signs with (its `accessKeyChainId`, or the tenant's default),
     * or `undefined` for other documents and when there is none.
     */
    private async storedAccessCertificate(
        tenantId: string,
        document: ConfigDocument,
    ): Promise<string | undefined> {
        if (document.kind !== "PresentationConfig") return undefined;
        const jwt = (document.spec as { registration_cert?: { jwt?: unknown } })
            .registration_cert?.jwt;
        if (typeof jwt !== "string" || jwt.length === 0) return undefined;
        const keyId = (document.spec as { accessKeyChainId?: unknown })
            .accessKeyChainId;
        return this.registrationCertificates.accessCertificate(
            tenantId,
            typeof keyId === "string" ? keyId : undefined,
        );
    }

    /** With `OIDC_PROVIDER=generic`, bundles neither carry nor change clients. */
    private get clientsManagedByIdentityProvider(): boolean {
        return clientsManagedByIdentityProvider(this.authSettings);
    }

    private get tenants() {
        return this.repos.tenants;
    }
    private get clients() {
        return this.repos.clients;
    }
    private get keyChains() {
        return this.repos.keyChains;
    }
    private get issuanceConfigs() {
        return this.repos.issuanceConfigs;
    }
    private get credentialConfigs() {
        return this.repos.credentialConfigs;
    }
    private get presentationConfigs() {
        return this.repos.presentationConfigs;
    }
    private get attributeProviders() {
        return this.repos.attributeProviders;
    }
    private get webhookEndpoints() {
        return this.repos.webhookEndpoints;
    }

    private get federationTrustAnchors() {
        return this.repos.federationTrustAnchors;
    }
    private get trustLists() {
        return this.repos.trustLists;
    }
    private get statusLists() {
        return this.repos.statusLists;
    }

    async exportBundle(tenantId: string): Promise<ConfigBundle> {
        const tenant = {
            ...(await this.tenants.findOneByOrFail({ id: tenantId })),
            statusListPublication: await this.statusListPublication(tenantId),
        };
        const requirements: ConfigBundleRequirement[] = [];
        const warnings: ConfigMigrationIssue[] = [];
        const documents: ConfigDocument[] = [];
        const tenantSecrets = await this.tenantSecrets.getAll(tenantId);
        const outbound = new OutboundSecretExport(
            tenantId,
            tenantSecrets.map((secret) => secret.id),
        );

        await this.addDocument(
            documents,
            requirements,
            tenantId,
            "Tenant",
            "tenant",
            this.tenantSpec(tenant),
            true,
            outbound,
        );

        for (const client of await this.clients.find({ where: { tenantId } })) {
            if (this.clientsManagedByIdentityProvider) {
                warnings.push(clientNotExportedWarning(client.clientId));
                continue;
            }
            await this.addDocument(
                documents,
                requirements,
                tenantId,
                "Client",
                client.clientId,
                this.clientSpec(client, requirements),
                false,
            );
        }

        const kmsConfig =
            await this.kmsTenantConfigService.getTenantConfig(tenantId);
        if (kmsConfig) {
            await this.addDocument(
                documents,
                requirements,
                tenantId,
                "KmsConfig",
                "kms",
                kmsConfig as unknown as Record<string, unknown>,
            );
        }

        // The tenant's encryption key chain is system-owned, not configuration.
        for (const keyChain of await this.keyChains.find({
            where: { tenantId, usage: KeyUsage.Sign },
        })) {
            const spec = this.keyChainSpec(keyChain);
            if (!keyChain.externalKeyId) {
                requirements.push({
                    code: "PRIVATE_KEY_REQUIRED",
                    resource: { kind: "KeyChain", id: keyChain.id },
                    path: "/spec/keySource",
                    message:
                        "Safe export does not include database-held private keys. Supply the key material or regenerate explicitly.",
                });
            }
            await this.addDocument(
                documents,
                requirements,
                tenantId,
                "KeyChain",
                keyChain.id,
                spec,
                false,
            );
        }

        const defaultKeyChains = defaultKeyChainsOrNull(
            tenant.defaultKeyChains,
        );
        if (defaultKeyChains) {
            await this.addDocument(
                documents,
                requirements,
                tenantId,
                "KeyChainDefaults",
                "defaults",
                { ...defaultKeyChains },
            );
        }

        const issuance = await this.issuanceConfigs.findOneBy({ tenantId });
        if (issuance) {
            await this.addDocument(
                documents,
                requirements,
                tenantId,
                "IssuanceConfig",
                "issuance",
                this.canonicalEntitySpec("IssuanceConfig", issuance),
                true,
                outbound,
            );
        }

        await this.addEntities(
            documents,
            requirements,
            tenantId,
            "CredentialConfig",
            await this.credentialConfigs.find({ where: { tenantId } }),
        );
        await this.addEntities(
            documents,
            requirements,
            tenantId,
            "PresentationConfig",
            await this.presentationConfigs.find({ where: { tenantId } }),
        );
        await this.addEntities(
            documents,
            requirements,
            tenantId,
            "AttributeProvider",
            await this.attributeProviders.find({ where: { tenantId } }),
            outbound,
        );
        await this.addEntities(
            documents,
            requirements,
            tenantId,
            "WebhookEndpoint",
            await this.webhookEndpoints.find({ where: { tenantId } }),
            outbound,
        );
        await this.addEntities(
            documents,
            requirements,
            tenantId,
            "FederationTrustAnchor",
            await this.federationTrustAnchors.find({ where: { tenantId } }),
        );
        await this.addEntities(
            documents,
            requirements,
            tenantId,
            "IssuancePolicy",
            await this.repos.issuancePolicies.find({ where: { tenantId } }),
        );
        for (const trustList of await this.trustLists.find({
            where: { tenantId },
        })) {
            await this.addDocument(
                documents,
                requirements,
                tenantId,
                "TrustList",
                trustList.id,
                trustListConfig(trustList),
            );
        }

        for (const status of await this.statusLists.find({
            where: { tenantId },
        })) {
            await this.addDocument(
                documents,
                requirements,
                tenantId,
                "StatusList",
                status.id,
                this.statusListSpec(status),
            );
        }

        for (const secret of tenantSecrets) {
            // A stored value stays in the secret: the document names a
            // variable for it instead, as for every other secret field.
            await this.addDocument(
                documents,
                requirements,
                tenantId,
                "Secret",
                secret.id,
                secretSpec(secret),
            );
        }
        // The secrets for the outbound fields that hold a value: new
        // resources, whose spec is written escaped already.
        for (const secret of outbound.secrets) {
            documents.push({
                $schema: schemaUrl("Secret"),
                kind: "Secret",
                metadata: { generation: 1, ownership: "unmanaged" },
                spec: secret.spec,
            });
            requirements.push(secret.requirement);
        }

        await this.rewriteAssetReferences(tenantId, documents);
        documents.sort((left, right) =>
            `${left.kind}/${resourceId(left)}`.localeCompare(
                `${right.kind}/${resourceId(right)}`,
            ),
        );
        const assets = await this.exportAssets(tenantId);
        const resources = documents.map((document) => {
            const definition = this.registry.get(document.kind);
            const serialized = JSON.stringify(serializeDocument(document));
            return {
                kind: document.kind,
                id: resourceId(document),
                $schema: schemaUrl(document.kind),
                path:
                    definition.bundlePath ??
                    `${definition.directory}/${resourceId(document)}.json`,
                sha256: sha256(serialized),
                ownership: document.metadata.ownership ?? "unmanaged",
                generation: document.metadata.generation ?? 1,
            };
        });

        return {
            manifest: {
                format: "eudiplo.config-bundle",
                formatVersion: 2,
                sourceVersion:
                    this.configService.get("VERSION") ??
                    process.env.VERSION ??
                    "main",
                exportedAt: new Date().toISOString(),
                tenant: tenantId,
                resources,
                assets: assets.map(({ path, contentType, sha256 }) => ({
                    path,
                    contentType,
                    sha256,
                })),
                requirements,
                warnings,
            },
            documents: documents.map((document) => serializeDocument(document)),
            assets,
        };
    }

    /**
     * Exports one resource as a configuration document: the format of the
     * files in the config folder and of the documents in a bundle. Secrets
     * become placeholders like in the bundle export. A key chain held in the
     * database keeps its private keys only with `KEY_CHAIN_PRIVATE_KEY_EXPORT`,
     * so importing the document restores the same keys; otherwise its key
     * source is `required`, as in the bundle export.
     */
    async exportDocument(
        tenantId: string,
        kind: ConfigResourceKind,
        id: string,
    ): Promise<ConfigFile> {
        const singletonId = CONFIG_SINGLETON_IDS[kind];
        const spec =
            singletonId && id !== singletonId
                ? undefined
                : await this.exportSpec(tenantId, kind, id);
        if (!spec) {
            throw new NotFoundException(`${kind} '${id}' not found`);
        }
        const documents: ConfigDocument[] = [];
        await this.addDocument(
            documents,
            [],
            tenantId,
            kind,
            id,
            spec,
            // A client names a placeholder for its secret; a key chain names
            // its keys by its key source.
            kind !== "Client" && kind !== "KeyChain",
            // An outbound field names a secret as the bundle export does;
            // the document carries only the field. The ID is the bundle's
            // unless two fields of the tenant map to the same one, which
            // the bundle numbers in its own order.
            new OutboundSecretExport(
                tenantId,
                (await this.tenantSecrets.getAll(tenantId)).map(
                    (secret) => secret.id,
                ),
            ),
        );
        await this.rewriteAssetReferences(tenantId, documents);
        return serializeDocument(documents[0]);
    }

    private async exportSpec(
        tenantId: string,
        kind: ConfigResourceKind,
        id: string,
    ): Promise<Record<string, unknown> | undefined> {
        if (kind === "Client") {
            if (this.clientsManagedByIdentityProvider) {
                throw new ClientsManagedByIdentityProvider();
            }
            const client = await this.clients.findOneBy({
                tenantId,
                clientId: id,
            });
            return client ? this.clientSpec(client, []) : undefined;
        }
        if (kind === "KeyChain") {
            // The tenant's encryption key chain is system-owned, not configuration.
            const keyChain = await this.keyChains.findOneBy({
                tenantId,
                id,
                usage: KeyUsage.Sign,
            });
            // Keys held in the database leave only when the operator allows
            // it; otherwise the key source is `required`, as in a bundle.
            return keyChain
                ? this.keyChainSpec(
                      keyChain,
                      privateKeyExportAllowed(this.configService),
                  )
                : undefined;
        }
        return this.storedSpec(tenantId, kind, id);
    }

    async plan(
        tenantId: string,
        received: ConfigBundle,
        mode: ConfigImportMode,
        ownershipSource = `bundle:${received.manifest.tenant}`,
        options: ConfigPlanOptions = {},
    ): Promise<ConfigImportPlan> {
        // Resources of retired kinds, such as a registrar configuration, are
        // skipped with a warning instead of failing the import.
        const bundle = withoutRetiredResources(received);
        try {
            this.assertBundle(bundle);
        } catch (error) {
            throw new BadRequestException(
                error instanceof Error ? error.message : String(error),
            );
        }
        const revision = await this.configurationRevision(tenantId);
        const assets = await this.planAssets(tenantId, bundle, mode);
        const items: ConfigImportPlanItem[] = [];
        const issues: ConfigMigrationIssue[] = (
            bundle.manifest.warnings ?? []
        ).filter(isRetiredConfigIssue);
        const upgradedDocuments: ConfigDocument[] = [];
        const systemOwnedKeyChains =
            await this.systemOwnedKeyChainIds(tenantId);
        const includesKmsConfig = bundle.documents.some(
            (file) =>
                this.migrationService.normalize(file).kind === "KmsConfig",
        );
        // These documents can change which access certificate a presentation
        // config signs with, so the stored one says nothing; apply checks it.
        const changesAccessCertificates = bundle.documents.some((file) => {
            const document = this.migrationService.normalize(file);
            return (
                document.kind === "KeyChainDefaults" ||
                (document.kind === "KeyChain" &&
                    (document.spec as { usageType?: unknown }).usageType ===
                        KeyUsageType.Access)
            );
        });
        for (const file of bundle.documents) {
            const input = this.migrationService.normalize(file);
            const sourceVersion = input.$schema!;
            const result = this.migrationService.upgradeFile(input);
            // A whole ${NAME} in a secret field is the reference ${env:NAME},
            // as in a folder file: read when it is used, never stored.
            const secretFields = secretFieldReferences(
                result.document.kind,
                result.document.spec,
                { type: "tenant", tenantId },
            );
            result.document.spec =
                secretFields.spec as typeof result.document.spec;
            // A document is a file: its values are read here, and no variable
            // of the backend with them. In a folder bundle the loader has
            // filled in every placeholder, or failed the file; a placeholder
            // left here comes from a bundle sent in a request.
            const placeholders = readDocumentFile(result.document);
            // A private key that is a reference is read once, here and on
            // apply, and checked and compared as the key it reads.
            const keys = await keyChainPrivateKeys(
                this.secrets,
                tenantId,
                result.document.kind,
                result.document.spec,
            );
            const keyDocument = keys
                ? {
                      ...result.document,
                      spec: keys.spec as typeof result.document.spec,
                  }
                : result.document;
            // A key that cannot be read is no invalid key: its refusal is
            // reported instead.
            const wholePlaceholders = keys?.refused.length
                ? new Set([
                      ...(wholePlaceholderPaths(placeholders) ?? []),
                      ...keys.refused.map((refusal) => refusal.path),
                  ])
                : wholePlaceholderPaths(placeholders);
            upgradedDocuments.push(result.document);
            const exists = await this.exists(
                tenantId,
                result.document.kind,
                resourceId(result.document),
            );
            const metadata = await this.ownershipService.get(
                tenantId,
                result.document.kind,
                resourceId(result.document),
            );
            const reference = {
                kind: result.document.kind,
                id: resourceId(result.document),
            };
            // Key chains EUDIPLO manages itself, such as the tenant's
            // encryption key chain, are not configuration. Exports of earlier
            // versions contain the encryption key chain; skip it instead of
            // asking for its private key.
            const skipReserved =
                exists &&
                reference.kind === "KeyChain" &&
                systemOwnedKeyChains.has(reference.id);
            const itemIssues = [...result.issues];
            itemIssues.push(
                ...secretFields.issues.map((issue) => ({
                    severity: "error" as const,
                    code: "SECRET_FIELD_DEFAULT",
                    path: `/spec/${issue.at.join("/")}`,
                    message: issue.message,
                    resource: reference,
                })),
                ...this.documentValidationService.validate(
                    keyDocument,
                    wholePlaceholders,
                ),
            );
            if (skipReserved) {
                itemIssues.push({
                    severity: "warning",
                    code: "KEY_CHAIN_ID_RESERVED",
                    path: "/spec/id",
                    message:
                        "This ID belongs to a key chain that EUDIPLO manages itself, such as the tenant's encryption key chain. It is skipped.",
                    resource: reference,
                });
            } else if (
                // A folder's kms.json keeps its placeholders: the folder
                // loader has checked the variables, and KmsConfigService
                // resolves them when the tenant's file is loaded.
                !(
                    result.document.kind === "KmsConfig" &&
                    ownershipSource.startsWith("folder:")
                )
            ) {
                this.collectUnresolvedRequirements(
                    result.document,
                    itemIssues,
                    placeholders,
                    !isFolderSource(ownershipSource),
                );
            }
            // A startup folder import must not fail the whole tenant because
            // one resource diverged; it skips that resource and says how to recover.
            const startupFolder = isFolderSource(ownershipSource);
            let skipDiverged = false;
            if (
                exists &&
                !skipReserved &&
                !options.reattach &&
                metadata.ownership === "detached" &&
                sourceInScope(metadata.source, ownershipSource)
            ) {
                skipDiverged = true;
                itemIssues.push({
                    severity: "warning",
                    code: "RESOURCE_DETACHED",
                    path: "/metadata",
                    message:
                        "Resource was detached from this source and is skipped. Reattach it to apply the file version.",
                    resource: reference,
                });
            } else if (
                exists &&
                !skipReserved &&
                !options.reattach &&
                (result.document.metadata.generation ?? 1) < metadata.generation
            ) {
                skipDiverged = startupFolder;
                itemIssues.push({
                    severity: startupFolder ? "warning" : "error",
                    code: "STALE_GENERATION",
                    path: "/metadata/generation",
                    message: `Generation ${result.document.metadata.generation ?? 1} is older than stored generation ${metadata.generation}.${
                        startupFolder
                            ? " The resource was changed through the API or UI and is skipped. Reattach it to apply the file version, or raise metadata.generation in the file."
                            : ""
                    }`,
                    resource: reference,
                });
            }
            const capacityIssue = newStatusListCapacityIssue(
                result.document,
                exists,
            );
            if (capacityIssue) itemIssues.push(capacityIssue);
            if (
                exists &&
                mode !== "create" &&
                result.document.kind === "StatusList"
            ) {
                const current = await this.statusLists.findOneByOrFail({
                    tenantId,
                    id: resourceId(result.document),
                });
                const spec = result.document.spec;
                for (const [field, value] of [
                    ["capacity", current.elements.length],
                    ["bits", current.bits],
                ] as const) {
                    if (spec[field] !== undefined && spec[field] !== value)
                        itemIssues.push({
                            severity: "error",
                            code: "STATUS_LIST_LAYOUT_IMMUTABLE",
                            path: `/spec/${field}`,
                            message:
                                "Create a new status list ID to change capacity or bits; existing status data must be preserved.",
                            resource: {
                                kind: "StatusList",
                                id: resourceId(result.document),
                            },
                        });
                }
            }
            if (
                result.document.kind === "Client" &&
                this.clientsManagedByIdentityProvider
            ) {
                itemIssues.push(clientDocumentRefusal(reference.id));
            } else if (
                result.document.kind === "Client" &&
                this.authSettings.mode === "keycloak" &&
                isSecretRef(
                    (result.document.spec as { secret?: unknown }).secret,
                )
            ) {
                itemIssues.push({
                    severity: "error",
                    code: "NAMED_SECRET_REFUSED",
                    path: "/spec/secret",
                    message: NAMED_CLIENT_SECRET_KEYCLOAK,
                    resource: {
                        kind: "Client",
                        id: resourceId(result.document),
                    },
                });
            } else if (
                !exists &&
                result.document.kind === "Client" &&
                (await this.clients.countBy({
                    clientId: resourceId(result.document),
                })) > 0
            ) {
                itemIssues.push({
                    severity: "error",
                    code: "CLIENT_ID_TAKEN",
                    path: "/spec/clientId",
                    message:
                        "Client IDs are unique across tenants, and another tenant or the root client already uses this one.",
                    resource: {
                        kind: "Client",
                        id: resourceId(result.document),
                    },
                });
            }
            const skipExisting =
                exists && mode === "create" && !skipDiverged && !skipReserved;
            if (skipExisting) {
                itemIssues.push({
                    severity: "warning",
                    code: "RESOURCE_EXISTS",
                    path: "/metadata/id",
                    message:
                        "Resource already exists and will be skipped in create mode.",
                    resource: {
                        kind: result.document.kind,
                        id: resourceId(result.document),
                    },
                });
            }
            const skipped = skipExisting || skipDiverged || skipReserved;
            // Only a document the plan writes may need a secret it can read.
            if (!skipped)
                itemIssues.push(
                    ...this.referencesWithoutPolicy(result.document),
                );
            const clientSecret =
                skipped || !this.secrets.enabled
                    ? undefined
                    : await this.readClientSecret(tenantId, result.document);
            // A document the plan skips is not written, so what it would
            // store does not matter. A folder's kms.json is the operator's:
            // it may hold placeholders, but no host-bound setting, which only
            // the global kms.json may hold, and no provider may take the id
            // of one of the catalogue.
            let refusedSetting: Awaited<
                ReturnType<KmsTenantConfigService["refusedSetting"]>
            >;
            if (result.document.kind === "KmsConfig" && !skipped) {
                refusedSetting = startupFolder
                    ? await this.kmsTenantConfigService.refusedFolderSetting(
                          tenantId,
                          result.document.spec,
                      )
                    : await this.kmsTenantConfigService.refusedSetting(
                          tenantId,
                          result.document.spec,
                      );
            }
            if (refusedSetting) {
                itemIssues.push({
                    severity: "error",
                    code: refusedSetting.code,
                    path: "/spec",
                    message: refusedSetting.message,
                    resource: { kind: "KmsConfig", id: reference.id },
                });
            }
            let blocked = itemIssues.some(
                (issue) =>
                    issue.severity === "error" ||
                    issue.severity === "required-input",
            );
            let comparison:
                | { unchanged: boolean; changes: ConfigChange[] }
                | undefined;
            if (
                exists &&
                mode !== "create" &&
                !blocked &&
                !skipDiverged &&
                !skipReserved
            ) {
                // Reattach restores the folder version, so it always compares.
                comparison =
                    !options.reattach &&
                    this.skipsComparison(
                        result.document,
                        metadata,
                        ownershipSource,
                    )
                        ? { unchanged: true, changes: [] }
                        : await this.compareDocument(
                              tenantId,
                              keyDocument,
                              clientSecret,
                          );
            }
            // A key whose reference cannot be read fails on apply, unless
            // the plan leaves the key chain as it is.
            if (keys?.refused.length && !skipped && !comparison?.unchanged) {
                for (const refusal of keys.refused)
                    itemIssues.push({
                        severity: "error",
                        code: "SECRET_REFERENCE_REFUSED",
                        path: `/spec${refusal.path}`,
                        message: refusal.message,
                        resource: reference,
                    });
                blocked = true;
            }
            // A client whose reference cannot be read fails on apply, unless
            // the plan leaves it as it is.
            if (
                clientSecret &&
                "refusal" in clientSecret &&
                !comparison?.unchanged
            ) {
                itemIssues.push({
                    severity: "error",
                    code: "SECRET_REFERENCE_REFUSED",
                    path: "/spec/secret",
                    message: clientSecret.refusal,
                    resource: reference,
                });
                blocked = true;
            }
            const metadataChanged =
                metadata.ownership !== "file-managed" ||
                metadata.source !== ownershipSource ||
                metadata.generation !==
                    (result.document.metadata.generation ?? 1);
            let action = planAction({
                blocked,
                skip: skipped,
                unchanged: comparison?.unchanged ?? false,
                exists,
            });
            // Only a document apply writes is checked, as saving checks it.
            if (action === "create" || action === "update") {
                const certificateIssues =
                    this.documentValidationService.validateRegistrationCertificate(
                        result.document,
                        tenantId,
                        wholePlaceholders,
                        changesAccessCertificates
                            ? undefined
                            : await this.storedAccessCertificate(
                                  tenantId,
                                  result.document,
                              ),
                    );
                if (certificateIssues.length > 0) {
                    itemIssues.push(...certificateIssues);
                    action = "blocked";
                }
                const secretIssues = await this.secretDocumentIssues(
                    tenantId,
                    result.document,
                );
                if (secretIssues.length > 0) {
                    itemIssues.push(...secretIssues);
                    action = "blocked";
                }
                const algorithmIssue = await this.keyChainAlgorithmIssue(
                    tenantId,
                    result.document,
                    includesKmsConfig,
                );
                if (algorithmIssue) {
                    itemIssues.push(algorithmIssue);
                    if (algorithmIssue.severity !== "warning")
                        action = "blocked";
                }
            }
            items.push({
                changes: comparison?.changes,
                metadataChanged,
                kind: result.document.kind,
                id: resourceId(result.document),
                action,
                sourceVersion,
                targetVersion: result.document.$schema!,
                migrations: result.migrations,
                issues: itemIssues,
            });
            issues.push(...itemIssues);
        }
        const referenceIssues = await this.validateReferences(
            tenantId,
            upgradedDocuments,
            mode,
            ownershipSource,
            items,
        );
        for (const issue of referenceIssues) {
            const item = issue.resource
                ? items.find(
                      (candidate) =>
                          candidate.kind === issue.resource?.kind &&
                          candidate.id === issue.resource.id,
                  )
                : undefined;
            item?.issues.push(issue);
            if (item && issue.severity !== "warning") item.action = "blocked";
            issues.push(issue);
        }
        if (mode === "replace") {
            const included = new Set(
                upgradedDocuments.map(
                    (document) => `${document.kind}/${resourceId(document)}`,
                ),
            );
            const managed =
                await this.ownershipService.listManagedBySourceScope(
                    tenantId,
                    ownershipSource,
                );
            for (const metadata of managed) {
                if (
                    metadata.kind === "Tenant" ||
                    included.has(`${metadata.kind}/${metadata.resourceId}`) ||
                    (metadata.kind === "KeyChain" &&
                        systemOwnedKeyChains.has(metadata.resourceId))
                ) {
                    continue;
                }
                if (
                    metadata.kind === "Client" &&
                    this.clientsManagedByIdentityProvider
                ) {
                    const warning = clientKeptWarning(metadata.resourceId);
                    items.push({
                        kind: metadata.kind,
                        id: metadata.resourceId,
                        action: "skip",
                        sourceVersion: "stored",
                        targetVersion: "stored",
                        migrations: [],
                        issues: [warning],
                    });
                    issues.push(warning);
                    continue;
                }
                items.push({
                    kind: metadata.kind,
                    id: metadata.resourceId,
                    action: "delete",
                    sourceVersion: "stored",
                    targetVersion: "deleted",
                    migrations: [],
                    issues: [],
                });
            }
        }
        // Tells which configurations still name a resource that the import
        // deletes or changes.
        const documentsAfter = await this.withKeptFields(
            tenantId,
            upgradedDocuments,
            items,
        );
        if (mode === "replace") {
            issues.push(
                // Each before the resources it names: one whose delete is
                // blocked stays, so it keeps blocking the delete of those.
                ...(await this.blockDeletingIssuancePoliciesInUse(
                    tenantId,
                    upgradedDocuments,
                    items,
                )),
                ...(await this.blockDeletingPresentationConfigsInUse(
                    tenantId,
                    documentsAfter,
                    items,
                )),
                ...(await this.blockDeletingWebhookEndpointsInUse(
                    tenantId,
                    documentsAfter,
                    items,
                )),
                ...(await this.blockDeletingTrustListsInUse(
                    tenantId,
                    documentsAfter,
                    items,
                )),
                ...(await this.blockDeletingKeyChainsInUse(
                    tenantId,
                    documentsAfter,
                    items,
                )),
                ...(await this.blockDeletingSecretsInUse(
                    tenantId,
                    documentsAfter,
                    items,
                )),
            );
        }
        issues.push(
            ...(await this.blockRefusedNamedSecrets(
                tenantId,
                upgradedDocuments,
                items,
            )),
            ...(await this.blockSecretSourceConflicts(
                tenantId,
                upgradedDocuments,
                items,
            )),
            // After the source conflicts, which name the secret that reads
            // a source: the same field is not reported twice.
            ...(await this.blockRefusedOutboundReferences(
                tenantId,
                upgradedDocuments,
                items,
            )),
            ...(await this.blockKmsProviderInUse(
                tenantId,
                upgradedDocuments,
                items,
            )),
            ...(await this.blockTrustListProfileChangesInUse(
                tenantId,
                documentsAfter,
                items,
            )),
        );
        const trustAnchors = await this.trustAnchorEntityIdsAfter(
            tenantId,
            upgradedDocuments,
            items,
        );
        issues.push(
            ...(await this.blockUnregisteredTrustAnchors(
                tenantId,
                upgradedDocuments,
                items,
                trustAnchors.registered,
            )),
            ...(await this.blockChangingTrustAnchorsInUse(
                tenantId,
                documentsAfter,
                items,
                trustAnchors,
            )),
            ...(await this.blockIssuancePolicyConflicts(
                tenantId,
                upgradedDocuments,
                items,
            )),
            ...(await this.warnWalletUnitsNotFollowed(
                tenantId,
                upgradedDocuments,
                items,
            )),
        );
        if (revision !== (await this.configurationRevision(tenantId)))
            throw new ConflictException(
                "Configuration changed while planning; request a new plan",
            );
        return {
            tenantId,
            mode,
            assets,
            planFingerprint: sha256(
                stableConfigJson({
                    tenantId,
                    mode,
                    ownershipSource,
                    ...(options.reattach ? { reattach: true } : {}),
                    bundle,
                    revision,
                    assets,
                    items,
                }),
            ),
            applicable: !issues.some(
                (issue) =>
                    issue.severity === "error" ||
                    issue.severity === "required-input",
            ),
            items,
            issues,
        };
    }

    /**
     * The documents with the stored value of each top-level field they leave
     * out and the importer keeps: the configurations as the import leaves
     * them. In the documents alone, a reference that stays looks removed.
     * Reads nothing when the import changes no resource whose references are
     * checked.
     */
    private async withKeptFields(
        tenantId: string,
        documents: ConfigDocument[],
        items: ConfigImportPlanItem[],
    ): Promise<ConfigDocument[]> {
        const checksReferences = items.some(
            ({ action, kind }) =>
                action === "delete" ||
                (action === "update" &&
                    (kind === "TrustList" || kind === "FederationTrustAnchor")),
        );
        if (!checksReferences) return documents;
        return Promise.all(
            documents.map(async (document) => {
                // Without a query for the kinds that keep nothing.
                if (!keptWhenOmitted(document.kind, {})) return document;
                const stored = await this.currentSpec(tenantId, document);
                if (!stored) return document;
                const given = Object.entries(document.spec).filter(
                    ([, value]) => value !== undefined,
                );
                return {
                    ...document,
                    spec: {
                        ...keptWhenOmitted(document.kind, stored),
                        ...Object.fromEntries(given),
                    },
                };
            }),
        );
    }

    /**
     * The configurations of the kinds `isKind` accepts that the plan writes,
     * with their content after the import (see {@link withKeptFields}), or
     * deletes. A skipped document leaves the stored configuration in place,
     * so it is neither.
     */
    private plannedChange<Kind extends string>(
        documents: ConfigDocument[],
        items: ConfigImportPlanItem[],
        isKind: (kind: string) => kind is Kind,
        referenceId: (kind: Kind, id: string) => string | undefined,
    ): {
        written: Array<{ kind: Kind; id?: string; content: unknown }>;
        removed: Array<{ kind: Kind; id?: string }>;
    } {
        const actions = new Map(
            items.map((item) => [`${item.kind}/${item.id}`, item.action]),
        );
        const change: ReturnType<typeof this.plannedChange<Kind>> = {
            written: [],
            removed: [],
        };
        for (const document of documents) {
            const { kind, spec } = document;
            const id = resourceId(document);
            if (!isKind(kind) || actions.get(`${kind}/${id}`) === "skip")
                continue;
            change.written.push({
                kind,
                id: referenceId(kind, id),
                content: spec,
            });
        }
        for (const item of items) {
            if (item.action === "delete" && isKind(item.kind))
                change.removed.push({
                    kind: item.kind,
                    id: referenceId(item.kind, item.id),
                });
        }
        return change;
    }

    /** Marks a planned delete as blocked by `issue`. */
    private block(
        item: ConfigImportPlanItem,
        issue: ConfigMigrationIssue,
    ): ConfigMigrationIssue {
        item.issues.push(issue);
        item.action = "blocked";
        return issue;
    }

    /**
     * Blocks the planned deletes of `kind` whose resource configurations still
     * name once the import is applied, as `usedBy` describes them; undefined
     * when none does.
     */
    private async blockDeletesInUse(
        items: ConfigImportPlanItem[],
        kind: ConfigResourceKind,
        code: string,
        name: string,
        usedBy: (id: string) => Promise<string | undefined>,
    ): Promise<ConfigMigrationIssue[]> {
        const issues: ConfigMigrationIssue[] = [];
        for (const item of items) {
            if (item.action !== "delete" || item.kind !== kind) continue;
            const users = await usedBy(item.id);
            if (!users) continue;
            issues.push(
                this.block(item, {
                    severity: "error",
                    code,
                    path: "/spec/id",
                    message: `${name} ${JSON.stringify(item.id)} is left out of this import, so replace mode deletes it, but it is still used by ${users}. Keep the ${name.toLowerCase()} in the bundle or folder, or remove these references.`,
                    resource: { kind, id: item.id },
                }),
            );
        }
        return issues;
    }

    /**
     * Blocks deleting a presentation config that a configuration surviving
     * the import still names, as for trust lists. OpenID Connect clients are
     * no part of a bundle, so they always survive.
     */
    private blockDeletingPresentationConfigsInUse(
        tenantId: string,
        documents: ConfigDocument[],
        items: ConfigImportPlanItem[],
    ): Promise<ConfigMigrationIssue[]> {
        const change = this.plannedChange(
            documents,
            items,
            isPresentationConfigReferenceKind,
            presentationConfigReferenceId,
        );
        return this.blockDeletesInUse(
            items,
            "PresentationConfig",
            "PRESENTATION_CONFIG_IN_USE",
            "Presentation config",
            async (id) =>
                describePresentationConfigReferences(
                    await this.presentationConfigReferences.findAfter(
                        tenantId,
                        id,
                        change,
                    ),
                ) || undefined,
        );
    }

    /**
     * Blocks deleting a webhook endpoint that a presentation or credential
     * config surviving the import still names, as for trust lists.
     */
    private blockDeletingWebhookEndpointsInUse(
        tenantId: string,
        documents: ConfigDocument[],
        items: ConfigImportPlanItem[],
    ): Promise<ConfigMigrationIssue[]> {
        const change = this.plannedChange(
            documents,
            items,
            isWebhookEndpointReferenceKind,
            (_kind, id) => id,
        );
        return this.blockDeletesInUse(
            items,
            "WebhookEndpoint",
            "WEBHOOK_ENDPOINT_IN_USE",
            "Webhook endpoint",
            async (id) =>
                describeWebhookEndpointReferences(
                    await this.webhookEndpointReferences.configurationsNamingAfter(
                        tenantId,
                        id,
                        change,
                    ),
                ) || undefined,
        );
    }

    /**
     * Blocks deleting a trust list that a configuration surviving the import
     * still references: a stored configuration the plan neither deletes nor
     * rewrites, or a document of the bundle with its new content.
     */
    private async blockDeletingTrustListsInUse(
        tenantId: string,
        documents: ConfigDocument[],
        items: ConfigImportPlanItem[],
    ): Promise<ConfigMigrationIssue[]> {
        const deletedLists = items.filter(
            (item) => item.action === "delete" && item.kind === "TrustList",
        );
        if (deletedLists.length === 0) return [];
        const change: ConfigurationChange = this.plannedChange(
            documents,
            items,
            isTrustListReferenceKind,
            trustListReferenceId,
        );
        const issues: ConfigMigrationIssue[] = [];
        for (const item of deletedLists) {
            const references = await this.trustListReferences.findAfter(
                { tenantId, id: item.id },
                change,
            );
            if (references.length === 0) continue;
            issues.push(
                this.block(item, {
                    severity: "error",
                    code: "TRUST_LIST_IN_USE",
                    path: "/metadata/id",
                    message: `Trust list ${JSON.stringify(item.id)} is left out of this import, so replace mode deletes it, but it is still referenced by ${describeTrustListReferences(references)}. Keep the trust list in the bundle or folder, or remove these references.`,
                    resource: { kind: "TrustList", id: item.id },
                }),
            );
        }
        return issues;
    }

    /**
     * Blocks an update that moves a list publishing wallet providers to
     * another profile while the issuance configuration, as the import leaves
     * it, still checks wallet and key attestations against the list: the
     * apply would refuse it after writing the documents before it. A bundle
     * that also removes the reference stays applicable.
     */
    private async blockTrustListProfileChangesInUse(
        tenantId: string,
        documents: ConfigDocument[],
        items: ConfigImportPlanItem[],
    ): Promise<ConfigMigrationIssue[]> {
        const updated = items.filter(
            (item) => item.kind === "TrustList" && item.action === "update",
        );
        if (updated.length === 0) return [];
        const change: ConfigurationChange = this.plannedChange(
            documents,
            items,
            isTrustListReferenceKind,
            trustListReferenceId,
        );
        // Each list is checked on its own and blocks only its own item.
        const issues = await Promise.all(
            updated.map(async (item) => {
                const document = documents.find(
                    (candidate) =>
                        candidate.kind === "TrustList" &&
                        resourceId(candidate) === item.id,
                );
                const profile = (
                    document?.spec as { profile?: unknown } | undefined
                )?.profile;
                const stored = await this.trustLists.findOne({
                    where: { tenantId, id: item.id },
                    select: {
                        tenantId: true,
                        id: true,
                        profile: true,
                        entityConfig: true,
                    },
                });
                if (
                    !stored ||
                    !takesWalletProviders(
                        stored,
                        typeof profile === "string"
                            ? (profile as Parameters<
                                  typeof takesWalletProviders
                              >[1])
                            : undefined,
                    )
                ) {
                    return undefined;
                }
                const references = (
                    await this.trustListReferences.findAfter(
                        { tenantId, id: item.id },
                        change,
                    )
                ).filter((reference) => reference.kind === "IssuanceConfig");
                if (references.length === 0) return undefined;
                return this.block(item, {
                    severity: "error",
                    code: "TRUST_LIST_PROFILE_IN_USE",
                    path: "/spec/profile",
                    message: trustListProfileInUseMessage(item.id, references),
                    resource: { kind: "TrustList", id: item.id },
                });
            }),
        );
        return issues.filter(
            (issue): issue is ConfigMigrationIssue => issue !== undefined,
        );
    }

    /**
     * Blocks deleting a key chain that a configuration surviving the import
     * still names: a stored configuration the plan neither deletes nor
     * rewrites, or a document of the bundle with its new content. A
     * configuration that names no key chain uses the tenant's default one
     * and does not count.
     */
    private async blockDeletingKeyChainsInUse(
        tenantId: string,
        documents: ConfigDocument[],
        items: ConfigImportPlanItem[],
    ): Promise<ConfigMigrationIssue[]> {
        const deletedKeyChains = items.filter(
            (item) => item.action === "delete" && item.kind === "KeyChain",
        );
        if (deletedKeyChains.length === 0) return [];
        const change: KeyChainConfigurationChange = this.plannedChange(
            documents,
            items,
            isKeyChainReferenceKind,
            keyChainReferenceId,
        );
        const issues: ConfigMigrationIssue[] = [];
        for (const item of deletedKeyChains) {
            const references = await this.keyChainReferences.findAfter(
                { tenantId, id: item.id },
                change,
            );
            if (references.length === 0) continue;
            issues.push(
                this.block(item, {
                    severity: "error",
                    code: "KEY_CHAIN_IN_USE",
                    path: "/spec/id",
                    message: `Key chain ${JSON.stringify(item.id)} is left out of this import, so replace mode deletes it, but it is still used by ${describeKeyChainReferences(references)}. Keep the key chain in the bundle or folder, or remove these references.`,
                    resource: { kind: "KeyChain", id: item.id },
                }),
            );
        }
        return issues;
    }

    /**
     * The federation trust anchor entity IDs of the tenant before the plan
     * (by anchor ID) and once it is applied; a skipped document leaves the
     * stored anchor in place.
     */
    private async trustAnchorEntityIdsAfter(
        tenantId: string,
        documents: ConfigDocument[],
        items: ConfigImportPlanItem[],
    ): Promise<{ stored: Map<string, string>; registered: Set<string> }> {
        const actions = planActions(items);
        const stored = new Map(
            (
                await this.federationTrustAnchors.find({
                    where: { tenantId },
                    select: { id: true, entityId: true },
                })
            ).map((anchor) => [anchor.id, anchor.entityId]),
        );
        const after = new Map(stored);
        for (const document of documents) {
            const entityId = (document.spec as { entityId?: unknown } | null)
                ?.entityId;
            if (
                document.kind === "FederationTrustAnchor" &&
                typeof entityId === "string" &&
                actions.get(`${document.kind}/${resourceId(document)}`)
                    ?.action !== "skip"
            )
                after.set(resourceId(document), entityId);
        }
        for (const item of items) {
            if (
                item.action === "delete" &&
                item.kind === "FederationTrustAnchor"
            )
                after.delete(item.id);
        }
        return { stored, registered: new Set(after.values()) };
    }

    /**
     * Blocks a document that apply would refuse because it names a federation
     * trust anchor entity ID that neither the tenant nor the bundle registers
     * (MISSING_RESOURCE_REFERENCE), so apply does not stop partway.
     */
    private async blockUnregisteredTrustAnchors(
        tenantId: string,
        documents: ConfigDocument[],
        items: ConfigImportPlanItem[],
        registered: Set<string>,
    ): Promise<ConfigMigrationIssue[]> {
        const actions = planActions(items);
        const issues: ConfigMigrationIssue[] = [];
        // As apply stores them: the issuance configuration is refused only
        // for entity IDs it adds to the stored one, a presentation config
        // (stored whole) for every entity ID it names.
        const storedIssuance = await this.issuanceConfigs.findOne({
            where: { tenantId },
            select: { tenantId: true, federation: true },
        });
        const storedIssuanceIds = new Set(
            this.federationTrustAnchorReferences.trustAnchorIds(
                "IssuanceConfig",
                storedIssuance,
            ),
        );
        for (const document of documents) {
            const { kind } = document;
            const item = actions.get(`${kind}/${resourceId(document)}`);
            const action = item?.action;
            if (
                !isFederationTrustAnchorReferenceKind(kind) ||
                (action !== "create" && action !== "update")
            )
                continue;
            const missing = new Set(
                this.federationTrustAnchorReferences
                    .trustAnchorIds(kind, document.spec)
                    .filter(
                        (entityId) =>
                            !registered.has(entityId) &&
                            !(
                                kind === "IssuanceConfig" &&
                                storedIssuanceIds.has(entityId)
                            ),
                    ),
            );
            for (const entityId of missing) {
                block(item, issues, {
                    severity: "error",
                    code: "MISSING_RESOURCE_REFERENCE",
                    path:
                        kind === "IssuanceConfig"
                            ? "/spec/federation/trustAnchors"
                            : "/spec/dcql_query/credentials",
                    message: `No FederationTrustAnchor with entity ID '${entityId}' exists in the target instance or bundle; a trust anchor without pinned keys is never trusted. Add it to federation-trust-anchors/ with its federation keys.`,
                    resource: { kind, id: resourceId(document) },
                });
            }
        }
        return issues;
    }

    /**
     * Blocks deleting a federation trust anchor, or giving it another entity
     * ID, while a configuration surviving the import still names the old
     * entity ID (FEDERATION_TRUST_ANCHOR_IN_USE): a stored configuration the
     * plan neither deletes nor rewrites, or a document of the bundle with its
     * new content.
     */
    private async blockChangingTrustAnchorsInUse(
        tenantId: string,
        documents: ConfigDocument[],
        items: ConfigImportPlanItem[],
        {
            stored,
            registered,
        }: { stored: Map<string, string>; registered: Set<string> },
    ): Promise<ConfigMigrationIssue[]> {
        const lost = [...stored].filter(
            ([, entityId]) => !registered.has(entityId),
        );
        if (lost.length === 0) return [];
        const actions = planActions(items);
        const issues: ConfigMigrationIssue[] = [];
        const change: FederationTrustAnchorConfigurationChange = {
            written: [],
            removed: [],
        };
        for (const document of documents) {
            const { kind, spec } = document;
            if (
                !isFederationTrustAnchorReferenceKind(kind) ||
                actions.get(`${kind}/${resourceId(document)}`)?.action ===
                    "skip"
            )
                continue;
            change.written.push({
                kind,
                id: federationTrustAnchorReferenceId(
                    kind,
                    resourceId(document),
                ),
                content: spec,
            });
        }
        for (const item of items) {
            if (
                item.action === "delete" &&
                isFederationTrustAnchorReferenceKind(item.kind)
            )
                change.removed.push({
                    kind: item.kind,
                    id: federationTrustAnchorReferenceId(item.kind, item.id),
                });
        }
        for (const [id, entityId] of lost) {
            const references =
                await this.federationTrustAnchorReferences.findAfter(
                    tenantId,
                    entityId,
                    change,
                );
            if (references.length === 0) continue;
            const item = actions.get(`FederationTrustAnchor/${id}`);
            const deleted = item?.action === "delete";
            block(item, issues, {
                severity: "error",
                code: "FEDERATION_TRUST_ANCHOR_IN_USE",
                path: deleted ? "/metadata/id" : "/spec/entityId",
                message: `${
                    deleted
                        ? `Federation trust anchor ${JSON.stringify(id)} is left out of this import, so replace mode deletes it`
                        : `This import changes the entity ID of federation trust anchor ${JSON.stringify(id)}`
                }, but ${entityId} is still named by ${describeFederationTrustAnchorReferences(references)}. Keep the trust anchor in the bundle or folder, or remove these references.`,
                resource: { kind: "FederationTrustAnchor", id },
            });
        }
        return issues;
    }

    /**
     * Blocks deleting an issuance policy that a credential configuration
     * surviving the import still references. {@link blockIssuancePolicyConflicts}
     * would block it too, but only after the checks of what a policy names.
     */
    private async blockDeletingIssuancePoliciesInUse(
        tenantId: string,
        documents: ConfigDocument[],
        items: ConfigImportPlanItem[],
    ): Promise<ConfigMigrationIssue[]> {
        if (
            !items.some(
                ({ action, kind }) =>
                    action === "delete" && kind === "IssuancePolicy",
            )
        )
            return [];
        return this.blockIssuancePolicyConflicts(tenantId, documents, items, {
            deletesOnly: true,
        });
    }

    /**
     * Blocks an import whose issuance policies and the configurations that
     * reference them contradict each other once it is applied
     * (ISSUANCE_POLICY_VIOLATION), so apply, which stores them without the
     * check, does not leave them so.
     */
    private async blockIssuancePolicyConflicts(
        tenantId: string,
        documents: ConfigDocument[],
        items: ConfigImportPlanItem[],
        { deletesOnly = false }: { deletesOnly?: boolean } = {},
    ): Promise<ConfigMigrationIssue[]> {
        const actions = planActions(items);
        const { written, deleted } = importedResources(documents, items);
        const policyDocuments = written("IssuancePolicy");
        const credentialDocuments = written("CredentialConfig");
        const [issuanceDocument] = written("IssuanceConfig");
        const deletedPolicies = deleted("IssuancePolicy");
        // Only an import that touches a policy or a configuration bound to
        // one can contradict a policy.
        const storedCredentialConfigs = await this.credentialConfigs.find({
            where: { tenantId },
        });
        if (
            policyDocuments.length === 0 &&
            deletedPolicies.size === 0 &&
            !credentialDocuments.some(
                (document) =>
                    !!(document.spec as { policyId?: unknown }).policyId,
            ) &&
            !storedCredentialConfigs.some((config) => !!config.policyId)
        )
            return [];
        const storedIssuance = await this.issuanceConfigs.findOneBy({
            tenantId,
        });
        const conflicts = issuancePolicyImportConflicts(
            {
                policies: new Map(
                    (
                        await this.repos.issuancePolicies.find({
                            where: { tenantId },
                        })
                    ).map((policy) => [policy.id, policy.rules]),
                ),
                credentialConfigs: new Map(
                    storedCredentialConfigs.map((config) => [
                        config.id,
                        config as never,
                    ]),
                ),
                issuance: (storedIssuance as never) ?? null,
            },
            {
                policies: new Map(
                    policyDocuments.map((document) => [
                        resourceId(document),
                        (document.spec as { rules?: IssuancePolicyRules })
                            .rules ?? {},
                    ]),
                ),
                credentialConfigs: new Map(
                    credentialDocuments.map((document) => [
                        resourceId(document),
                        document.spec as never,
                    ]),
                ),
                issuance: issuanceDocument?.spec,
                deletedPolicies,
                deletedCredentialConfigs: deleted("CredentialConfig"),
                issuanceDeleted: deleted("IssuanceConfig").size > 0,
            },
        );
        const issues: ConfigMigrationIssue[] = [];
        for (const conflict of conflicts) {
            if (
                deletesOnly &&
                !(
                    conflict.kind === "IssuancePolicy" &&
                    deletedPolicies.has(conflict.id)
                )
            )
                continue;
            block(actions.get(`${conflict.kind}/${conflict.id}`), issues, {
                severity: "error",
                code: "ISSUANCE_POLICY_VIOLATION",
                path: conflict.path,
                message: conflict.message,
                resource: { kind: conflict.kind, id: conflict.id },
            });
        }
        return issues;
    }

    /**
     * Warns for credential configurations that have `revokeWithWalletUnit`
     * without a required attestation that names the wallet unit once the
     * import is applied (WALLET_UNIT_NOT_FOLLOWED). The API refuses them.
     */
    private async warnWalletUnitsNotFollowed(
        tenantId: string,
        documents: ConfigDocument[],
        items: ConfigImportPlanItem[],
    ): Promise<ConfigMigrationIssue[]> {
        const { written, deleted } = importedResources(documents, items);
        const credentialDocuments = written("CredentialConfig");
        const [issuanceDocument] = written("IssuanceConfig");
        const issuanceDeleted = deleted("IssuanceConfig").size > 0;
        if (
            credentialDocuments.length === 0 &&
            !issuanceDocument &&
            !issuanceDeleted
        )
            return [];
        const storedConfigs = await this.credentialConfigs.find({
            where: { tenantId },
        });
        const ids = importedWithoutWalletUnitSource(
            {
                credentialConfigs: new Map(
                    storedConfigs.map((config) => [config.id, config]),
                ),
                issuance: await this.issuanceConfigs.findOneBy({ tenantId }),
            },
            {
                credentialConfigs: new Map(
                    credentialDocuments.map((document) => [
                        resourceId(document),
                        document.spec,
                    ]),
                ),
                deletedCredentialConfigs: deleted("CredentialConfig"),
                issuance: issuanceDocument?.spec,
                issuanceDeleted,
            },
        );
        const actions = planActions(items);
        return ids.map((id) => {
            const issue: ConfigMigrationIssue = {
                severity: "warning",
                code: "WALLET_UNIT_NOT_FOLLOWED",
                path: "/spec/revokeWithWalletUnit",
                message: `Credential configuration ${JSON.stringify(id)} has revokeWithWalletUnit, but no required attestation names the wallet unit, so its credentials may not be revoked with it: ${WALLET_UNIT_SOURCE_REMEDY}.`,
                resource: { kind: "CredentialConfig", id },
            };
            // A stored configuration the bundle leaves out has no item: the
            // change of the issuance configuration causes the warning.
            const item =
                actions.get(`CredentialConfig/${id}`) ??
                items.find(({ kind }) => kind === "IssuanceConfig");
            item?.issues.push(issue);
            return issue;
        });
    }

    /**
     * IDs of the key chains EUDIPLO manages itself, such as the tenant's
     * encryption key chain. Imports neither change nor delete them.
     */
    private async systemOwnedKeyChainIds(
        tenantId: string,
    ): Promise<Set<string>> {
        const keyChains = await this.keyChains.find({
            where: { tenantId, usage: Not(KeyUsage.Sign) },
            select: { id: true },
        });
        return new Set(keyChains.map((keyChain) => keyChain.id));
    }

    /** Hash configuration only; live status values and allocation stacks are not configuration. */
    private async configurationRevision(tenantId: string): Promise<string> {
        const repositories: Repository<any>[] = [
            this.clients,
            this.keyChains,
            this.issuanceConfigs,
            this.credentialConfigs,
            this.presentationConfigs,
            this.attributeProviders,
            this.webhookEndpoints,
            this.trustLists,
            this.federationTrustAnchors,
            this.repos.issuancePolicies,
        ];
        const rows: object[][] = await Promise.all(
            repositories.map(async (repository) => {
                const found: object[] = await repository.find({
                    where: { tenantId },
                });
                // The sides recorded on a webhook endpoint are no
                // configuration: a credential offer or a wallet's refresh
                // records them, which must not make an import plan stale.
                // Left out here and not by key name: the omitted fields
                // apply at every depth, also inside free-form content.
                return repository === this.webhookEndpoints
                    ? found.map((endpoint) => ({
                          ...endpoint,
                          sides: undefined,
                      }))
                    : found;
            }),
        );
        // The secrets as their service gives them: without any value.
        rows.push(await this.tenantSecrets.getAll(tenantId));
        const lists = await this.statusLists.find({ where: { tenantId } });
        const state = {
            tenant: await this.tenants.findOneBy({ id: tenantId }),
            resources: rows.map((entries) =>
                entries
                    .map((entry) =>
                        canonicalize(entry, REVISION_OMITTED_FIELDS),
                    )
                    .sort((a, b) =>
                        stableConfigJson(a).localeCompare(stableConfigJson(b)),
                    ),
            ),
            statusLists: lists
                .map((entry) => ({
                    id: entry.id,
                    keyChainId: entry.keyChainId,
                    credentialConfigurationId: entry.credentialConfigurationId,
                    bits: entry.bits,
                    capacity: entry.elements.length,
                }))
                .sort((a, b) => a.id.localeCompare(b.id)),
            ownership: await this.ownershipService.list(tenantId),
            kms: await this.kmsTenantConfigService.getTenantConfig(tenantId),
        };
        return sha256(
            stableConfigJson(canonicalize(state, REVISION_OMITTED_FIELDS)),
        );
    }

    private async planAssets(
        tenantId: string,
        bundle: ConfigBundle,
        mode: ConfigImportMode,
    ): Promise<NonNullable<ConfigImportPlan["assets"]>> {
        const result: NonNullable<ConfigImportPlan["assets"]> = [];
        for (const asset of bundle.assets) {
            const file = await this.files.findOneBy({
                tenantId,
                filename: asset.path.replace(/^images\//, ""),
            });
            let currentHash: string | undefined;
            let currentContentType: string | undefined;
            if (file) {
                const stored = await this.filesService.getStream(file.id);
                currentContentType = stored.contentType;
                const hash = createHash("sha256");
                for await (const chunk of stored.stream) hash.update(chunk);
                currentHash = hash.digest("hex");
            }
            result.push({
                path: asset.path,
                sha256: asset.sha256,
                currentHash,
                currentContentType,
                action: !file
                    ? "create"
                    : currentHash === asset.sha256 &&
                        (!asset.contentType ||
                            asset.contentType === currentContentType)
                      ? "unchanged"
                      : mode === "create"
                        ? "skip"
                        : "update",
            });
        }
        return result;
    }

    /**
     * Each entry of the key chain defaults must name a key chain of the
     * tenant or the bundle with the entry's usage type, else every request
     * that falls back to it fails after the import.
     */
    private async checkDefaultKeyChains(
        tenantId: string,
        documents: ConfigDocument[],
        availableKeyChains: Set<string> | undefined,
    ): Promise<ConfigMigrationIssue[]> {
        const defaults = documents.find(
            (document) => document.kind === "KeyChainDefaults",
        );
        if (!defaults) return [];
        const defaultKeyChains = defaults.spec as unknown;
        if (!defaultKeyChains || typeof defaultKeyChains !== "object")
            return [];
        const resource = {
            kind: "KeyChainDefaults" as const,
            id: resourceId(defaults),
        };
        // Only the known entries: schema validation reports other keys, and
        // each entry costs a lookup.
        const entries = DEFAULT_KEY_CHAIN_ENTRIES.flatMap((entry) => {
            const keyChainId = (defaultKeyChains as Record<string, unknown>)[
                entry
            ];
            return typeof keyChainId === "string"
                ? [{ entry, keyChainId, path: `/spec/${entry}` }]
                : [];
        });
        const usageTypes = await Promise.all(
            entries.map(({ keyChainId }) =>
                availableKeyChains?.has(keyChainId)
                    ? this.keyChainUsageType(tenantId, documents, keyChainId)
                    : undefined,
            ),
        );
        return entries.flatMap(
            ({ entry, keyChainId, path }, index): ConfigMigrationIssue[] => {
                if (!availableKeyChains?.has(keyChainId)) {
                    return [
                        {
                            severity: "error",
                            code: "MISSING_RESOURCE_REFERENCE",
                            path,
                            message: `KeyChain '${keyChainId}' does not exist in the target instance or bundle.`,
                            resource,
                        },
                    ];
                }
                const refusal = defaultKeyChainUsageRefusal(
                    entry,
                    keyChainId,
                    usageTypes[index],
                );
                return refusal
                    ? [
                          {
                              severity: "error",
                              code: "KEY_CHAIN_USAGE_MISMATCH",
                              path,
                              message: refusal,
                              resource,
                          },
                      ]
                    : [];
            },
        );
    }

    /**
     * The `token.signingKeyId` of each authorization server must name a key
     * chain with usage type `authorizationServer`, and the `keyChainId` of
     * each authentic source one with usage type `access`, else the token
     * requests of that server or the sign-in at that source fail after the
     * import. A missing key chain is reported as a missing reference. Like
     * the API, the plan does not refuse a value the stored configuration
     * already has, so an unchanged folder from before the check does not
     * block the tenant's import; it warns instead, as the requests fail.
     */
    private async checkIssuanceKeyChainUsages(
        tenantId: string,
        documents: ConfigDocument[],
        availableKeyChains: Set<string> | undefined,
    ): Promise<ConfigMigrationIssue[]> {
        const named = documents
            .filter((document) => document.kind === "IssuanceConfig")
            .flatMap((document) =>
                issuanceKeyChainReferences(document.spec).map((reference) => ({
                    document,
                    ...reference,
                })),
            )
            .filter(({ keyChainId }) => availableKeyChains?.has(keyChainId));
        if (named.length === 0) return [];
        const [stored, usageTypes] = await Promise.all([
            this.issuanceConfigs
                .findOne({
                    where: { tenantId },
                    select: {
                        tenantId: true,
                        authorizationServers: true,
                        authenticSources: true,
                    },
                })
                .then(
                    (config) =>
                        new Map(
                            issuanceKeyChainReferences(config).map(
                                ({ owner, keyChainId }) => [owner, keyChainId],
                            ),
                        ),
                ),
            Promise.all(
                named.map(({ keyChainId }) =>
                    this.keyChainUsageType(tenantId, documents, keyChainId),
                ),
            ),
        ]);
        return named.flatMap(
            (
                { document, owner, path, keyChainId, usageRefusal },
                position,
            ): ConfigMigrationIssue[] => {
                const refusal = usageRefusal(keyChainId, usageTypes[position]);
                if (!refusal) return [];
                // A stored value does not block the import, but its requests
                // fail until it is changed.
                const unchanged = stored.get(owner) === keyChainId;
                return [
                    {
                        severity: unchanged ? "warning" : "error",
                        code: "KEY_CHAIN_USAGE_MISMATCH",
                        path,
                        message: refusal,
                        resource: {
                            kind: document.kind,
                            id: resourceId(document),
                        },
                    },
                ];
            },
        );
    }

    /**
     * `signedMetadata.keyChainId` must name a key chain with usage type
     * `access`, else the issuance configuration is refused when applied. A
     * missing key chain is reported as a missing reference, and a stored
     * key chain also needs a CA-issued certificate
     * (`KEY_CHAIN_CERTIFICATE_REFUSED`). As for
     * `token.signingKeyId`, a value the stored configuration already has
     * only warns, as signed metadata requests fail until it is changed.
     */
    private async checkSignedMetadataKeyChain(
        tenantId: string,
        documents: ConfigDocument[],
        availableKeyChains: Set<string> | undefined,
    ): Promise<ConfigMigrationIssue[]> {
        const named = documents.flatMap((document) => {
            if (document.kind !== "IssuanceConfig") return [];
            const keyChainId = signedMetadataKeyChainId(document.spec);
            return keyChainId && availableKeyChains?.has(keyChainId)
                ? [{ document, keyChainId }]
                : [];
        });
        if (named.length === 0) return [];
        const stored = await this.issuanceConfigs.findOne({
            where: { tenantId },
            select: { tenantId: true, signedMetadata: true },
        });
        const refusals = await Promise.all(
            named.map(({ keyChainId }) =>
                this.signedMetadataKeyChainRefusal(
                    tenantId,
                    documents,
                    keyChainId,
                ),
            ),
        );
        return named.flatMap(
            ({ document, keyChainId }, index): ConfigMigrationIssue[] => {
                const refusal = refusals[index];
                if (!refusal) return [];
                return [
                    {
                        severity:
                            signedMetadataKeyChainId(stored) === keyChainId
                                ? "warning"
                                : "error",
                        code: refusal.code,
                        path: "/spec/signedMetadata/keyChainId",
                        message: refusal.message,
                        resource: {
                            kind: document.kind,
                            id: resourceId(document),
                        },
                    },
                ];
            },
        );
    }

    /**
     * Why the key chain cannot sign the issuer metadata, with the issue code:
     * `KEY_CHAIN_USAGE_MISMATCH` for another usage type, else
     * `KEY_CHAIN_CERTIFICATE_REFUSED` for a self-signed certificate (or an
     * unreadable one of a stored key chain). A key chain of the bundle
     * without a certificate gets one when applied, which checks it then.
     */
    private async signedMetadataKeyChainRefusal(
        tenantId: string,
        documents: ConfigDocument[],
        keyChainId: string,
    ): Promise<{ code: string; message: string } | undefined> {
        const usage = signedMetadataKeyChainUsageRefusal(
            keyChainId,
            await this.keyChainUsageType(tenantId, documents, keyChainId),
        );
        if (usage) return { code: "KEY_CHAIN_USAGE_MISMATCH", message: usage };
        const bundled = documents.find(
            (document) =>
                document.kind === "KeyChain" &&
                resourceId(document) === keyChainId,
        );
        if (bundled) {
            // A bundled key chain with a certificate is checked by it; one
            // without (EUDIPLO creates it) is checked when applied.
            const spec = bundled.spec as {
                type?: unknown;
                crt?: unknown;
            };
            const leaf = Array.isArray(spec.crt) ? spec.crt[0] : undefined;
            return spec.type !== "internalChain" &&
                typeof leaf === "string" &&
                isSelfSignedDer(
                    leaf.replace(/-----(BEGIN|END) CERTIFICATE-----|\s/g, ""),
                )
                ? {
                      code: "KEY_CHAIN_CERTIFICATE_REFUSED",
                      message: `Key chain ${JSON.stringify(keyChainId)} has a self-signed certificate; signed issuer metadata needs a certificate issued by a CA (HAIP 1.0 Section 4.1).`,
                  }
                : undefined;
        }
        const keyChain = await this.keyChains.findOne({
            where: { tenantId, id: keyChainId },
            select: {
                id: true,
                usageType: true,
                activeCertificate: true,
                rootCertificate: true,
            },
        });
        const refusal = signedMetadataKeyChainRefusal(keyChainId, keyChain);
        return refusal
            ? { code: "KEY_CHAIN_CERTIFICATE_REFUSED", message: refusal }
            : undefined;
    }

    /**
     * The key chain that signs a trust list the import writes, the one in
     * `keyChainId` or else the one the stored list is signed with, must have
     * usage type `trustList`, else applying the document fails. A document
     * the plan leaves unchanged is not applied, so it only warns: the list
     * stays signed with that key chain, renewals go on using it, and its next
     * update fails. A missing `keyChainId` is reported as a missing
     * reference; a kept key chain exists, and `replace` cannot delete it while
     * the list uses it (`KEY_CHAIN_IN_USE`).
     */
    private async checkTrustListKeyChains(
        tenantId: string,
        documents: ConfigDocument[],
        availableKeyChains: Set<string> | undefined,
        actions: ReturnType<typeof planActions>,
    ): Promise<ConfigMigrationIssue[]> {
        const issues = await Promise.all(
            documents
                .filter((document) => document.kind === "TrustList")
                .map(
                    async (
                        document,
                    ): Promise<ConfigMigrationIssue | undefined> => {
                        const id = resourceId(document);
                        const action = actions.get(`TrustList/${id}`)?.action;
                        if (!action || action === "skip") return undefined;
                        const named = (
                            document.spec as { keyChainId?: unknown }
                        ).keyChainId;
                        const keyChainId =
                            typeof named === "string" ? named : undefined;
                        const stored = keyChainId
                            ? undefined
                            : await this.trustLists.findOne({
                                  where: { tenantId, id },
                                  select: { id: true, keyChainId: true },
                              });
                        const signing = trustListSigningKeyChain(
                            keyChainId,
                            stored?.keyChainId,
                        );
                        if (!signing || !availableKeyChains?.has(signing.id))
                            return undefined;
                        const refusal = trustListKeyChainUsageRefusal(
                            signing,
                            await this.keyChainUsageType(
                                tenantId,
                                documents,
                                signing.id,
                            ),
                        );
                        if (!refusal) return undefined;
                        return {
                            severity:
                                action === "unchanged" ? "warning" : "error",
                            code: "KEY_CHAIN_USAGE_MISMATCH",
                            path: "/spec/keyChainId",
                            message: refusal,
                            resource: { kind: "TrustList", id },
                        };
                    },
                ),
        );
        return issues.filter(
            (issue): issue is ConfigMigrationIssue => issue !== undefined,
        );
    }

    /**
     * The key chains that internal entities of a trust list name must have a
     * usage type that provides their certificate (`attestation` for
     * `issuerKeyChainId`, `statusList` or `attestation` for
     * `revocationKeyChainId`), else the trust list service refuses them when
     * the import applies the list. A missing key chain is reported as a
     * missing reference. Like the API, the plan does not refuse a value the
     * stored list already has in that field; it warns instead. It only warns
     * for a list the import skips as well (for example a detached one), as
     * that document is not applied.
     */
    private async checkTrustListEntityKeyChains(
        tenantId: string,
        documents: ConfigDocument[],
        availableKeyChains: Set<string> | undefined,
        actions: ReturnType<typeof planActions>,
    ): Promise<ConfigMigrationIssue[]> {
        const named = documents
            .filter((document) => document.kind === "TrustList")
            .flatMap((document) =>
                entityKeyChainReferences(
                    (document.spec as { entities?: unknown } | undefined)
                        ?.entities,
                ).map((reference) => ({ document, ...reference })),
            )
            .filter(({ keyChainId }) => availableKeyChains?.has(keyChainId));
        if (named.length === 0) return [];
        const listIds = [
            ...new Set(named.map(({ document }) => resourceId(document))),
        ];
        // Each list and key chain is read once, however many entities name it.
        const keyChainIds = [
            ...new Set(named.map(({ keyChainId }) => keyChainId)),
        ];
        const [stored, usageTypes] = await Promise.all([
            this.trustLists
                .find({
                    where: { tenantId, id: In(listIds) },
                    select: { tenantId: true, id: true, entityConfig: true },
                })
                .then(
                    (lists) =>
                        new Map(
                            lists.map((list) => [
                                list.id,
                                storedEntityKeyChains(list.entityConfig),
                            ]),
                        ),
                ),
            Promise.all(
                keyChainIds.map(
                    async (keyChainId) =>
                        [
                            keyChainId,
                            await this.keyChainUsageType(
                                tenantId,
                                documents,
                                keyChainId,
                            ),
                        ] as const,
                ),
            ).then((entries) => new Map(entries)),
        ]);
        return named.flatMap((reference): ConfigMigrationIssue[] => {
            const { document, index, field, keyChainId } = reference;
            const refusal = entityKeyChainUsageRefusal(
                field,
                keyChainId,
                usageTypes.get(keyChainId),
            );
            if (!refusal) return [];
            // A skipped list is not applied, and a stored value is kept when
            // the list is applied, but its certificate still does not
            // certify what the field says.
            const warnOnly =
                actions.get(`${document.kind}/${resourceId(document)}`)
                    ?.action === "skip" ||
                (stored.get(resourceId(document))?.(reference) ?? false);
            return [
                {
                    severity: warnOnly ? "warning" : "error",
                    code: "KEY_CHAIN_USAGE_MISMATCH",
                    path: `/spec/entities/${index}/${field}`,
                    message: refusal,
                    resource: {
                        kind: document.kind,
                        id: resourceId(document),
                    },
                },
            ];
        });
    }

    /** Usage type of a key chain of the bundle, else of the tenant. */
    private async keyChainUsageType(
        tenantId: string,
        documents: ConfigDocument[],
        keyChainId: string,
    ): Promise<unknown> {
        const bundled = documents.find(
            (document) =>
                document.kind === "KeyChain" &&
                resourceId(document) === keyChainId,
        );
        if (bundled) return (bundled.spec as { usageType?: unknown }).usageType;
        return (
            await this.keyChains.findOne({
                where: { tenantId, id: keyChainId },
                select: { id: true, usageType: true },
            })
        )?.usageType;
    }

    /**
     * The tenant's own KMS configuration once the plan is applied: the
     * `KmsConfig` document the plan writes, nothing when the plan deletes
     * it, else the stored one.
     */
    private async tenantKmsFileAfter(
        tenantId: string,
        documents: ConfigDocument[],
        items: ConfigImportPlanItem[],
    ): Promise<Pick<KmsConfig, "providers"> | null> {
        const action = items.find((item) => item.kind === "KmsConfig")?.action;
        if (action === "delete") return null;
        const document = documents.find(
            (candidate) => candidate.kind === "KmsConfig",
        );
        if (document && (action === "create" || action === "update")) {
            return document.spec as unknown as Pick<KmsConfig, "providers">;
        }
        return (await this.kmsKeyOwnershipService.storedFile(tenantId)) ?? null;
    }

    /**
     * Blocks writing or deleting the tenant's own KMS configuration, also
     * from a folder's `kms.json`, while key chains would lose a provider of their own
     * (KmsKeyOwnershipService.keyChainsLosingOwnProvider). Runs once the
     * deletions of `replace` are planned.
     */
    private async blockKmsProviderInUse(
        tenantId: string,
        documents: ConfigDocument[],
        items: ConfigImportPlanItem[],
    ): Promise<ConfigMigrationIssue[]> {
        const inUse =
            await this.kmsKeyOwnershipService.keyChainsLosingOwnProvider(
                tenantId,
                await this.tenantKmsFileAfter(tenantId, documents, items),
            );
        if (!inUse) return [];
        const issue: ConfigMigrationIssue = {
            severity: "error",
            code: "KMS_PROVIDER_IN_USE",
            path: "/spec/providers",
            message: inUse,
            resource: { kind: "KmsConfig", id: "kms" },
        };
        const item = items.find((candidate) => candidate.kind === "KmsConfig");
        if (item) {
            item.issues.push(issue);
            item.action = "blocked";
        }
        return [issue];
    }

    private async validateReferences(
        tenantId: string,
        documents: ConfigDocument[],
        mode: ConfigImportMode,
        ownershipSource: string,
        items: ConfigImportPlanItem[],
    ): Promise<ConfigMigrationIssue[]> {
        const available = new Map<ConfigResourceKind, Set<string>>();
        const load = (kind: ConfigResourceKind, ids: string[]) =>
            available.set(kind, new Set(ids));
        load(
            "KeyChain",
            (
                await this.keyChains.find({
                    where: { tenantId },
                    select: { id: true },
                })
            ).map((item) => item.id),
        );
        load(
            "CredentialConfig",
            (
                await this.credentialConfigs.find({
                    where: { tenantId },
                    select: { id: true },
                })
            ).map((item) => item.id),
        );
        load(
            "PresentationConfig",
            (
                await this.presentationConfigs.find({
                    where: { tenantId },
                    select: { id: true },
                })
            ).map((item) => item.id),
        );
        load(
            "WebhookEndpoint",
            (
                await this.webhookEndpoints.find({
                    where: { tenantId },
                    select: { id: true },
                })
            ).map((item) => item.id),
        );
        load(
            "AttributeProvider",
            (
                await this.attributeProviders.find({
                    where: { tenantId },
                    select: { id: true },
                })
            ).map((item) => item.id),
        );
        load(
            "IssuancePolicy",
            (
                await this.repos.issuancePolicies.find({
                    where: { tenantId },
                    select: { id: true },
                })
            ).map((item) => item.id),
        );
        load(
            "TrustList",
            (
                await this.trustLists.find({
                    where: { tenantId },
                    select: { id: true },
                })
            ).map((item) => item.id),
        );
        for (const document of documents) {
            available.get(document.kind)?.add(resourceId(document));
        }
        if (mode === "replace") {
            const included = new Set(
                documents.map(
                    (document) => `${document.kind}/${resourceId(document)}`,
                ),
            );
            const managed =
                await this.ownershipService.listManagedBySourceScope(
                    tenantId,
                    ownershipSource,
                );
            for (const metadata of managed) {
                if (!included.has(`${metadata.kind}/${metadata.resourceId}`)) {
                    available.get(metadata.kind)?.delete(metadata.resourceId);
                }
            }
        }

        const referenceFields: Record<string, ConfigResourceKind> = {
            keychainid: "KeyChain",
            signingkeyid: "KeyChain",
            credentialconfigid: "CredentialConfig",
            credentialconfigurationid: "CredentialConfig",
            presentationconfigid: "PresentationConfig",
            webhookendpointid: "WebhookEndpoint",
            attributeproviderid: "AttributeProvider",
            policyid: "IssuancePolicy",
            trustlistid: "TrustList",
        };
        const arrayReferenceFields: Record<string, ConfigResourceKind> = {
            allowedpresentationconfigs: "PresentationConfig",
            allowedissuanceconfigs: "CredentialConfig",
        };
        const issues: ConfigMigrationIssue[] = [];
        const visit = (
            document: ConfigDocument,
            value: unknown,
            path: string,
        ): void => {
            if (Array.isArray(value)) {
                value.forEach((item, index) =>
                    visit(document, item, `${path}/${index}`),
                );
                return;
            }
            if (!value || typeof value !== "object") return;
            for (const [key, item] of Object.entries(
                value as Record<string, unknown>,
            )) {
                const normalizedKey = key.toLowerCase();
                const target = normalizedKey.endsWith("keychainid")
                    ? "KeyChain"
                    : referenceFields[normalizedKey];
                if (
                    target &&
                    typeof item === "string" &&
                    item.length > 0 &&
                    !available.get(target)?.has(item)
                ) {
                    issues.push({
                        severity: "error",
                        code: "MISSING_RESOURCE_REFERENCE",
                        path: `${path}/${key}`,
                        message: `${target} '${item}' does not exist in the target instance or bundle.`,
                        resource: {
                            kind: document.kind,
                            id: resourceId(document),
                        },
                    });
                }
                const arrayTarget = arrayReferenceFields[normalizedKey];
                if (arrayTarget && Array.isArray(item)) {
                    for (const [index, reference] of item.entries()) {
                        if (
                            typeof reference === "string" &&
                            reference.length > 0 &&
                            !available.get(arrayTarget)?.has(reference)
                        ) {
                            issues.push({
                                severity: "error",
                                code: "MISSING_RESOURCE_REFERENCE",
                                path: `${path}/${key}/${index}`,
                                message: `${arrayTarget} '${reference}' does not exist in the target instance or bundle.`,
                                resource: {
                                    kind: document.kind,
                                    id: resourceId(document),
                                },
                            });
                        }
                    }
                }
                visit(document, item, `${path}/${key}`);
            }
        };
        for (const document of documents)
            visit(document, document.spec, "/spec");
        // A key chain document the plan skips is not written, so the usage
        // checks take the stored key chain's usage type instead.
        const actions = planActions(items);
        const written = documents.filter(
            (document) =>
                document.kind !== "KeyChain" ||
                actions.get(`KeyChain/${resourceId(document)}`)?.action !==
                    "skip",
        );
        issues.push(
            ...(await this.checkDefaultKeyChains(
                tenantId,
                written,
                available.get("KeyChain"),
            )),
            ...(await this.checkIssuanceKeyChainUsages(
                tenantId,
                written,
                available.get("KeyChain"),
            )),
            ...(await this.checkSignedMetadataKeyChain(
                tenantId,
                written,
                available.get("KeyChain"),
            )),
            ...(await this.checkTrustListKeyChains(
                tenantId,
                written,
                available.get("KeyChain"),
                actions,
            )),
            ...(await this.checkTrustListEntityKeyChains(
                tenantId,
                written,
                available.get("KeyChain"),
                actions,
            )),
        );

        const includesKmsConfig = documents.some(
            (document) => document.kind === "KmsConfig",
        );
        // A folder is the operator's: it may name any key.
        const fromRequest = !isFolderSource(ownershipSource);
        const tenantKmsFile = fromRequest
            ? await this.tenantKmsFileAfter(tenantId, documents, items)
            : null;
        for (const document of documents.filter(
            (candidate) => candidate.kind === "KeyChain",
        )) {
            const source = (document.spec as any).keySource;
            if (source?.type !== "external-reference") continue;
            // A document the plan does not write attaches no key.
            const action = items.find(
                (item) =>
                    item.kind === "KeyChain" &&
                    item.id === resourceId(document),
            )?.action;
            if (action === "skip" || action === "unchanged") continue;
            // Before the preflight, which signs with the key.
            const refused = fromRequest
                ? await this.kmsKeyOwnershipService.refusedExternalKeys(
                      tenantId,
                      source.provider,
                      externalKeyIds(source),
                      tenantKmsFile,
                  )
                : undefined;
            if (refused) {
                issues.push({
                    severity: "error",
                    code: "KMS_REFERENCE_REFUSED",
                    path: "/spec/keySource",
                    message: refused,
                    resource: {
                        kind: document.kind,
                        id: resourceId(document),
                    },
                });
                continue;
            }
            // The provider is the tenant's own only once the bundle's
            // kms.json is written: until then the ID may name a shared
            // provider, whose keys must not sign for this tenant.
            const notYetOwn = fromRequest
                ? await this.kmsKeyOwnershipService.refusedExternalKeys(
                      tenantId,
                      source.provider,
                      externalKeyIds(source),
                  )
                : undefined;
            if (notYetOwn) {
                issues.push({
                    severity: "warning",
                    code: "KMS_PREFLIGHT_DEFERRED",
                    path: "/spec/keySource",
                    message:
                        "The bundle changes KMS configuration, so this external key can only be verified after that configuration is applied.",
                    resource: {
                        kind: document.kind,
                        id: resourceId(document),
                    },
                });
                continue;
            }
            try {
                await this.kmsReferenceService.verify(tenantId, source);
            } catch (error) {
                issues.push({
                    severity: includesKmsConfig ? "warning" : "error",
                    code: includesKmsConfig
                        ? "KMS_PREFLIGHT_DEFERRED"
                        : "KMS_REFERENCE_UNAVAILABLE",
                    path: "/spec/keySource",
                    message: includesKmsConfig
                        ? "The bundle changes KMS configuration, so this external key can only be verified after that configuration is applied."
                        : `The external KMS key could not sign a preflight challenge: ${error instanceof Error ? error.message : String(error)}`,
                    resource: {
                        kind: document.kind,
                        id: resourceId(document),
                    },
                });
            }
        }
        issues.push(
            ...(await this.keyChainProviderChanges(tenantId, documents, items)),
        );
        return issues;
    }

    /**
     * Issues for key chain documents the plan writes that name another KMS
     * provider than the stored key chain uses (keyChainProviderChange), for
     * example after the operator moved the tenant's key chains to a
     * provider of the global kms.json.
     */
    private async keyChainProviderChanges(
        tenantId: string,
        documents: ConfigDocument[],
        items: ConfigImportPlanItem[],
    ): Promise<ConfigMigrationIssue[]> {
        const actions = planActions(items);
        // A new key chain has no provider to compare with.
        const written = documents.filter(
            (document) =>
                document.kind === "KeyChain" &&
                actions.get(`KeyChain/${resourceId(document)}`)?.action ===
                    "update",
        );
        if (written.length === 0) return [];
        // The tenant's configuration as the import leaves it, the bundle's
        // or the folder's kms.json included.
        const own = (await this.tenantKmsFileAfter(
            tenantId,
            documents,
            items,
        )) as Pick<KmsConfig, "providers" | "defaultProvider"> | null;
        const blocked = (id: string) =>
            (own?.providers ?? []).some(
                (provider) =>
                    provider.id === id && !!kmsHostBoundSetting(provider),
            );
        const stored = new Map(
            (
                await this.keyChains.find({
                    where: {
                        tenantId,
                        id: In(written.map((document) => resourceId(document))),
                    },
                    select: { id: true, kmsProvider: true },
                })
            ).map((keyChain) => [keyChain.id, keyChain.kmsProvider]),
        );
        const issues: ConfigMigrationIssue[] = [];
        for (const document of written) {
            const change = keyChainProviderChange(
                resourceId(document),
                document.spec as Record<string, any>,
                stored.get(resourceId(document)),
                blocked,
                own?.defaultProvider,
            );
            if (change)
                issues.push({
                    ...change,
                    resource: { kind: document.kind, id: resourceId(document) },
                });
        }
        return issues;
    }

    /**
     * An issue when the KMS provider of a key chain document does not offer
     * the algorithm of one of its keys, checked against the configuration in
     * place; only a warning when the bundle also changes KMS configuration.
     */
    private async keyChainAlgorithmIssue(
        tenantId: string,
        document: ConfigDocument,
        includesKmsConfig: boolean,
    ): Promise<ConfigMigrationIssue | undefined> {
        if (document.kind !== "KeyChain") return undefined;
        const unsupported = await this.kmsReferenceService.unsupportedAlgorithm(
            tenantId,
            document.spec,
        );
        if (!unsupported) return undefined;
        return {
            severity: includesKmsConfig ? "warning" : "error",
            code: includesKmsConfig
                ? "KMS_PREFLIGHT_DEFERRED"
                : "UNSUPPORTED_KEY_ALGORITHM",
            path: unsupported.path,
            message: includesKmsConfig
                ? `The bundle changes KMS configuration, so whether its KMS provider offers this key's algorithm can only be checked after that configuration is applied: ${unsupported.message}`
                : unsupported.message,
            resource: { kind: document.kind, id: resourceId(document) },
        };
    }

    private async addEntities(
        documents: ConfigDocument[],
        requirements: ConfigBundleRequirement[],
        tenantId: string,
        kind: ConfigResourceKind,
        entities: Array<Record<string, any>>,
        outbound?: OutboundSecretExport,
    ): Promise<void> {
        for (const entity of entities) {
            await this.addDocument(
                documents,
                requirements,
                tenantId,
                kind,
                String(entity.id),
                this.canonicalEntitySpec(kind, entity),
                true,
                outbound,
            );
        }
    }

    /**
     * Map persistence entities to the public desired-state schema explicitly.
     * This prevents later runtime/cache columns from silently entering exports.
     */
    private canonicalEntitySpec(
        kind: ConfigResourceKind,
        entity: Record<string, any>,
    ): Record<string, unknown> {
        switch (kind) {
            case "IssuanceConfig":
                return {
                    batchSize: entity.batchSize,
                    dPopRequired: entity.dPopRequired,
                    walletAttestationRequired: entity.walletAttestationRequired,
                    walletProviderTrustLists:
                        entity.walletProviderTrustLists ?? undefined,
                    // The schema accepts null, and applying null clears it.
                    walletAttestationStatusCheckMode:
                        entity.walletAttestationStatusCheckMode,
                    // Removed authorization server options are not exported.
                    authorizationServers: Array.isArray(
                        entity.authorizationServers,
                    )
                        ? withoutRemovedChainedVp(entity.authorizationServers)
                              .servers
                        : entity.authorizationServers,
                    // The schema accepts null for these, and applying null clears them.
                    federation: entity.federation,
                    registrationCertificate: entity.registrationCertificate,
                    // An unset display column is null; the schema has it optional.
                    display: entity.display ?? undefined,
                    notificationEndpointEnabled:
                        entity.notificationEndpointEnabled,
                    credentialResponseEncryption:
                        entity.credentialResponseEncryption,
                    credentialRequestEncryption:
                        entity.credentialRequestEncryption,
                    txCodeMaxAttempts: entity.txCodeMaxAttempts,
                    offerLifetimeSeconds:
                        entity.offerLifetimeSeconds ?? undefined,
                    // The schema accepts null, and applying null clears it.
                    signedMetadata: entity.signedMetadata ?? null,
                    authenticSources: entity.authenticSources ?? undefined,
                };
            case "CredentialConfig":
                return {
                    id: entity.id,
                    description: entity.description,
                    // Stored before CredentialConfig v4, display entries may hold colors
                    // or repeated locales v4 refuses; the export leaves them out as the
                    // issuer metadata does
                    config: entity.config.display
                        ? {
                              ...entity.config,
                              display: publishableDisplayEntries(
                                  entity.config.display,
                              ),
                          }
                        : entity.config,
                    // Stored before CredentialConfig v3, constraints may carry
                    // keys that v3 refuses; the export leaves them out
                    fields: sanitizeClaimFields(entity.fields ?? []).fields,
                    attributeProviderId: entity.attributeProviderId,
                    webhookEndpointId: entity.webhookEndpointId,
                    // Only when set, so that exports of configurations
                    // without a policy stay as they were
                    policyId: entity.policyId ?? undefined,
                    vct: entity.vct,
                    keyBinding: entity.keyBinding,
                    keyChainId: entity.keyChainId ?? undefined,
                    statusManagement: entity.statusManagement,
                    // Only when enabled, so that exports of configurations
                    // without it stay as they were
                    revokeWithWalletUnit: entity.revokeWithWalletUnit
                        ? true
                        : undefined,
                    iaeActions: entity.iaeActions,
                    sdJwtTrustFormat: entity.sdJwtTrustFormat,
                    lifeTime: entity.lifeTime ?? undefined,
                    // Only when set, so that exports of configurations
                    // without it keep the content of an earlier export.
                    timeGranularity: entity.timeGranularity ?? undefined,
                    schemaMeta: entity.schemaMeta,
                    embeddedDisclosurePolicy: entity.embeddedDisclosurePolicy,
                    // Only when set, so that exports of configurations
                    // without them keep the content of an earlier export.
                    claimSources: entity.claimSources ?? undefined,
                    subjectBinding: entity.subjectBinding ?? undefined,
                    approval: entity.approval ?? undefined,
                    authorizationServers:
                        entity.authorizationServers ?? undefined,
                    // Only when disabled (CredentialConfig v10), so that
                    // exports of enabled configurations stay v9 content. The
                    // version is instance state and never exported.
                    disabled: entity.disabled ? true : undefined,
                };
            case "PresentationConfig":
                return {
                    id: entity.id,
                    description: entity.description,
                    lifeTime: entity.lifeTime ?? undefined,
                    skewSeconds: entity.skewSeconds,
                    statusCheckMode: entity.statusCheckMode,
                    dcql_query: entity.dcql_query,
                    transaction_data: entity.transaction_data,
                    registration_cert: entity.registration_cert,
                    webhookEndpointId: entity.webhookEndpointId,
                    attached: entity.attached,
                    // Stored before it was checked, it may be a URI that an
                    // import refuses and no presentation uses; the export
                    // leaves it out.
                    redirectUri:
                        entity.redirectUri &&
                        presentationRedirectProblem(entity.redirectUri)
                            ? undefined
                            : entity.redirectUri,
                    accessKeyChainId: entity.accessKeyChainId,
                    // An empty list restricts nothing, like no list.
                    allowedOrigins: entity.allowedOrigins?.length
                        ? entity.allowedOrigins
                        : undefined,
                    readerAuth: entity.readerAuth,
                    // Only an opt-in is exported, like a default left unset.
                    allowUntrustedIssuers:
                        entity.allowUntrustedIssuers || undefined,
                    allowOverasking: entity.allowOverasking || undefined,
                    dropUnrequestedClaims:
                        entity.dropUnrequestedClaims || undefined,
                };
            case "AttributeProvider":
                return {
                    id: entity.id,
                    name: entity.name,
                    description: entity.description,
                    url: entity.url,
                    auth: entity.auth,
                };
            case "WebhookEndpoint":
                return {
                    id: entity.id,
                    name: entity.name,
                    description: entity.description,
                    url: entity.url,
                    auth: entity.auth,
                    events: entity.events ?? undefined,
                };
            case "FederationTrustAnchor":
                return {
                    id: entity.id,
                    entityId: entity.entityId,
                    description: entity.description ?? undefined,
                    jwks: entity.jwks,
                };
            // The version is the instance's own revision count, not part
            // of the document: an import of changed rules starts a new one.
            case "IssuancePolicy":
                return {
                    id: entity.id,
                    oid: entity.oid,
                    description: entity.description ?? undefined,
                    rules: entity.rules,
                };
            default:
                throw new Error(
                    `No entity export mapper registered for ${kind}`,
                );
        }
    }

    /**
     * The tenant's status list publication target, which a plain load of
     * the tenant leaves out (`select: false`).
     */
    private async statusListPublication(tenantId: string) {
        const row = await this.tenants.findOne({
            select: { id: true, statusListPublication: true },
            where: { id: tenantId },
        });
        return row?.statusListPublication ?? null;
    }

    private tenantSpec(tenant: Record<string, any>): Record<string, unknown> {
        return {
            name: tenant.name,
            description: tenant.description ?? undefined,
            sessionConfig: tenant.sessionConfig ?? undefined,
            statusListConfig: tenant.statusListConfig ?? undefined,
            statusListPublication: tenant.statusListPublication ?? undefined,
        };
    }

    /**
     * The spec of a client as an export writes it. Client secrets are one-way
     * hashed, so the spec names a placeholder. The stored fields are escaped
     * here, before the placeholder is added, so that the stored text stays
     * text and the placeholder stays one; exportedValues leaves the spec as
     * it is.
     */
    private clientSpec(
        client: Record<string, any>,
        requirements: ConfigBundleRequirement[],
    ): Record<string, unknown> {
        const spec: Record<string, unknown> = escapeConfigPlaceholders({
            clientId: client.clientId,
            description: client.description ?? undefined,
            roles: client.roles,
            allowedPresentationConfigs: client.allowedPresentationConfigs,
            allowedIssuanceConfigs: client.allowedIssuanceConfigs,
        });
        if (client.secretRef) {
            // The ID of a secret of the tenant is no secret: exported as
            // written, it names the same secret on import.
            spec.secret = { secretRef: client.secretRef };
        } else if (client.secret || this.authSettings.mode === "keycloak") {
            const secret = exportedSecret(
                client.tenantId,
                "Client",
                client.clientId,
                "secret",
            );
            spec.secret = secret.reference;
            requirements.push({
                code: "CLIENT_SECRET_REQUIRED",
                resource: { kind: "Client", id: client.clientId },
                path: "/spec/secret",
                placeholder: secret.variable,
                reference: secret.reference,
                message: `Client secrets are one-way hashed. Set ${secret.variable} in the backend's environment, replace the reference with a secret, or set secret to !generate during import.`,
            });
        }
        return spec;
    }

    /**
     * A key chain held in the database names its private keys only with
     * `privateKeys`; otherwise its key source is `required`. Keys held in an
     * external KMS are always an `external-reference`.
     */
    private keyChainSpec(
        keyChain: KeyChainEntity,
        privateKeys = false,
    ): Record<string, unknown> {
        const internal = keyChain.hasInternalCa();
        const keySource = this.keyChainKeySource(keyChain, privateKeys);
        return {
            id: keyChain.id,
            ...keyChainSettingsSpec(keyChain),
            usageType: keyChain.usageType,
            kmsProvider: keyChain.kmsProvider,
            keySource,
            crt: [
                internal
                    ? keyChain.rootCertificate
                    : keyChain.activeCertificate,
            ],
            activeCertificate: internal
                ? keyChain.activeCertificate
                : undefined,
        };
    }

    private keyChainKeySource(
        keyChain: KeyChainEntity,
        privateKeys: boolean,
    ): Record<string, unknown> {
        const internal = keyChain.hasInternalCa();
        if (keyChain.externalKeyId) {
            return {
                type: "external-reference",
                provider: keyChain.kmsProvider,
                externalKeyId: internal
                    ? keyChain.rootExternalKeyId
                    : keyChain.externalKeyId,
                publicJwk: this.toPublicJwk(
                    internal ? keyChain.rootJwk : keyChain.activeJwk,
                ),
                ...(internal
                    ? {
                          activeExternalKeyId: keyChain.externalKeyId,
                          activePublicJwk: this.toPublicJwk(keyChain.activeJwk),
                      }
                    : {}),
            };
        }
        if (privateKeys) {
            return {
                type: "private-jwk",
                jwk: internal ? keyChain.rootJwk : keyChain.activeJwk,
                ...(internal ? { activeJwk: keyChain.activeJwk } : {}),
            };
        }
        return {
            type: "required",
            publicJwk: this.toPublicJwk(
                internal ? keyChain.rootJwk : keyChain.activeJwk,
            ),
        };
    }

    private statusListSpec(
        statusList: Record<string, any>,
    ): Record<string, unknown> {
        return {
            id: statusList.id,
            credentialConfigurationId: statusList.credentialConfigurationId,
            // A list without its own key chain has null; the schema has it optional.
            keyChainId: statusList.keyChainId ?? undefined,
            capacity: statusList.elements.length,
            bits: statusList.bits,
        };
    }

    private async addDocument(
        documents: ConfigDocument[],
        requirements: ConfigBundleRequirement[],
        tenantId: string,
        kind: ConfigResourceKind,
        id: string,
        rawSpec: object,
        redact = true,
        outbound?: OutboundSecretExport,
    ): Promise<void> {
        const metadata = await this.ownershipService.get(tenantId, kind, id);
        const canonical = canonicalize(rawSpec);
        const values = exportedValues(kind, canonical);
        const spec = redact
            ? this.redact(
                  tenantId,
                  kind,
                  id,
                  values,
                  requirements,
                  outbound && {
                      secrets: outbound,
                      destinations: OutboundSecretExport.destinations(
                          kind,
                          canonical,
                      ),
                  },
              )
            : values;
        if (!CONFIG_SINGLETON_IDS[kind]) {
            // Escaped like every other value: an ID is text a tenant chose.
            (spec as Record<string, unknown>)[
                kind === "Client" ? "clientId" : "id"
            ] = escapeConfigPlaceholders(id);
        }
        documents.push({
            $schema: schemaUrl(kind),
            kind,
            metadata: {
                generation: metadata.generation,
                // Detachment is local instance state, not part of the bundle format.
                ownership:
                    metadata.ownership === "detached"
                        ? "unmanaged"
                        : metadata.ownership,
            },
            spec: spec as Record<string, unknown>,
        });
    }

    private redact(
        tenantId: string,
        kind: ConfigResourceKind,
        id: string,
        value: unknown,
        requirements: ConfigBundleRequirement[],
        outbound?: {
            secrets: OutboundSecretExport;
            /** Where each outbound field sends its value, by its path. */
            destinations: Map<string, string | undefined>;
        },
    ): unknown {
        // Every value but a KMS configuration's and a client's is escaped
        // already (exportedValues): `$${vault:…}` is the stored reference.
        const escaped = kind !== "KmsConfig" && kind !== "Client";
        return mapSensitiveLeaves(
            this.registry.get(kind).sensitivePaths,
            value,
            (item, path) => {
                const stored =
                    escaped && typeof item === "string"
                        ? unescapedSecretField(item)
                        : item;
                // A reference is no secret: the export keeps it as written.
                // Nor is the ID of a secret of the tenant.
                if (isSecretRef(stored)) return stored;
                if (typeof stored === "string" && this.secrets.isShown(stored))
                    return stored;
                // An outbound field names one of the tenant's own references
                // only through a secret of the tenant.
                const field = OutboundSecretExport.field(kind, path);
                if (outbound && field)
                    return {
                        secretRef: outbound.secrets.add(
                            kind,
                            id,
                            path,
                            field,
                            outbound.destinations.get(path.join(".")),
                        ),
                    };
                const secret = exportedSecret(
                    tenantId,
                    kind,
                    id,
                    path.join("."),
                );
                requirements.push({
                    code: "SECRET_REQUIRED",
                    resource: { kind, id },
                    path: `/spec/${path.join("/")}`,
                    placeholder: secret.variable,
                    reference: secret.reference,
                    message: `Set ${secret.variable} in the backend's environment, or replace the reference with the value.`,
                });
                return secret.reference;
            },
        );
    }

    private toPublicJwk(value: unknown): Record<string, unknown> | undefined {
        if (!value || typeof value !== "object") return undefined;
        const { d, p, q, dp, dq, qi, k, ...publicJwk } = value as Record<
            string,
            unknown
        >;
        return publicJwk;
    }

    private async exportAssets(tenantId: string) {
        const assets = [];
        for (const file of await this.files.find({ where: { tenantId } })) {
            const stored = await this.filesService.getStream(file.id);
            const chunks: Buffer[] = [];
            for await (const chunk of stored.stream) {
                chunks.push(
                    Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk),
                );
            }
            const data = Buffer.concat(chunks);
            assets.push({
                path: `images/${file.filename}`,
                contentType: stored.contentType,
                sha256: sha256(data),
                data: data.toString("base64"),
            });
        }
        return assets.sort((left, right) =>
            left.path.localeCompare(right.path),
        );
    }

    private async rewriteAssetReferences(
        tenantId: string,
        documents: ConfigDocument[],
    ): Promise<void> {
        const rewrite = await this.assetReferenceRewriter(tenantId, true);
        for (const document of documents) {
            document.spec = rewrite(document.spec) as Record<string, unknown>;
        }
    }

    /**
     * Maps public storage URLs of tenant files back to their bundle filenames.
     *
     * @param forExport the result is an exported document: a filename is the
     * name the uploader chose, so its `${` is written in the escaped form
     * like every other stored text (exportedValues).
     */
    private async assetReferenceRewriter(
        tenantId: string,
        forExport = false,
    ): Promise<(value: unknown) => unknown> {
        const byId = new Map(
            (await this.files.find({ where: { tenantId } })).map((file) => [
                file.id,
                file.filename,
            ]),
        );
        const rewrite = (value: unknown): unknown => {
            if (typeof value === "string") {
                const match = /\/storage\/([^/?#]+)(?:[?#].*)?$/.exec(value);
                if (!match || !byId.has(match[1])) return value;
                const filename = byId.get(match[1]);
                return forExport
                    ? escapeConfigPlaceholders(filename)
                    : filename;
            }
            if (Array.isArray(value)) return value.map(rewrite);
            // Leave non-plain values (dates, buffers) of stored entities intact.
            if (
                !value ||
                typeof value !== "object" ||
                Object.getPrototypeOf(value) !== Object.prototype
            )
                return value;
            return Object.fromEntries(
                Object.entries(value as Record<string, unknown>).map(
                    ([key, item]) => [key, rewrite(item)],
                ),
            );
        };
        return rewrite;
    }

    private assertBundle(bundle: ConfigBundle): void {
        assertConfigBundle(bundle);
    }

    /**
     * Blocks a document whose outbound field (the API key of a webhook
     * endpoint or attribute provider, an upstream client secret, the status
     * list publication key) names a secret reference the policy refuses for
     * it (`SECRET_REFERENCE_REFUSED`), such as one of the tenant's own, which
     * these fields use only through a secret of the tenant. The reference is
     * checked, not read. Without the plan's check, the apply would stop at
     * that document and leave the documents after it unapplied.
     */
    private async blockRefusedOutboundReferences(
        tenantId: string,
        documents: ConfigDocument[],
        items: ConfigImportPlanItem[],
    ): Promise<ConfigMigrationIssue[]> {
        const issues: ConfigMigrationIssue[] = [];
        if (!this.secrets.enabled) return issues;
        for (const document of documents) {
            const item = items.find(
                (candidate) =>
                    candidate.kind === document.kind &&
                    candidate.id === resourceId(document),
            );
            if (item?.action !== "create" && item?.action !== "update")
                continue;
            for (const field of secretFieldValues(
                document.kind,
                document.spec,
                {
                    type: "tenant",
                    tenantId,
                },
            )) {
                if (!isOutboundSecretField(field.use.field)) continue;
                const path = `/spec/${field.at.join("/")}`;
                if (item.issues.some((issue) => issue.path === path)) continue;
                // A file may write the reference in its escaped form; the
                // field reads it as the reference all the same.
                const value = unescapedSecretField(field.value);
                if (!this.secrets.isReference(value)) continue;
                try {
                    await this.secrets.assertAllowed(value, field.use);
                } catch (error) {
                    if (
                        !(error instanceof SecretReferenceRefusedError) &&
                        !(error instanceof SecretReferenceInvalidError)
                    )
                        throw error;
                    issues.push(
                        this.block(item, {
                            severity: "error",
                            code: "SECRET_REFERENCE_REFUSED",
                            path,
                            message: error.message,
                            resource: {
                                kind: document.kind,
                                id: resourceId(document),
                            },
                        }),
                    );
                }
            }
        }
        return issues;
    }

    /**
     * Blocks a document the plan would write whose field names a secret the
     * tenant will not have after the plan, or one that is not meant for the
     * field or its address (`NAMED_SECRET_REFUSED`): saving the document
     * would be refused. A secret counts as its document of this bundle
     * writes it, when the plan writes that document; a secret document the
     * plan skips or blocks leaves the stored secret, which then counts.
     */
    private async blockRefusedNamedSecrets(
        tenantId: string,
        documents: ConfigDocument[],
        items: ConfigImportPlanItem[],
    ): Promise<ConfigMigrationIssue[]> {
        const itemOf = (document: ConfigDocument) =>
            items.find(
                (item) =>
                    item.kind === document.kind &&
                    item.id === resourceId(document),
            );
        const written = new Map<string, SecretDocumentSpec>();
        for (const document of documents) {
            const action = itemOf(document)?.action;
            if (
                document.kind === "Secret" &&
                (action === "create" ||
                    action === "update" ||
                    action === "unchanged")
            )
                written.set(
                    resourceId(document),
                    normalizedSecretSpec(document.spec),
                );
        }
        const issues: ConfigMigrationIssue[] = [];
        for (const document of documents) {
            const item = itemOf(document);
            if (item?.action !== "create" && item?.action !== "update")
                continue;
            // A KMS credential is judged by the address its provider sends
            // it to, with the operator's placeholders resolved.
            const spec =
                document.kind === "KmsConfig"
                    ? this.kmsTenantConfigService.resolvedForPlan(
                          tenantId,
                          document.spec,
                      )
                    : document.spec;
            for (const named of namedSecretUses(
                document.kind,
                spec,
                tenantId,
            )) {
                const reason = await this.namedSecretRefusal(
                    named,
                    written.get(named.value.secretRef),
                );
                if (reason)
                    issues.push(
                        this.block(item, {
                            severity: "error",
                            code: "NAMED_SECRET_REFUSED",
                            path: named.path,
                            message: `${reason}. Define the secret in the tenant or in this bundle before you apply this document.`,
                            resource: {
                                kind: document.kind,
                                id: resourceId(document),
                            },
                        }),
                    );
            }
        }
        return issues;
    }

    /**
     * Keeps a secret's source to the secret, judged by the secrets and fields
     * as they are after the plan, not only by what is stored:
     *
     * - A document the plan writes whose secret field names the source of a
     *   secret of the tenant directly, as a secret reference
     *   (`SECRET_REFERENCE_REFUSED`): a secret the bundle creates or changes
     *   counts, one it deletes does not, and a secret document the plan
     *   skips or blocks leaves the stored secret. Saving the document would
     *   be refused, or the field would not be read.
     * - A secret document the plan writes whose new source a stored field
     *   names directly, unless the plan rewrites that field's resource
     *   (`SECRET_SOURCE_NAMED`): the field would stop being read. A bundle
     *   that defines the secret and changes the field to name it passes.
     *
     * Every issue blocks the whole apply, so the order of the two checks
     * only decides which documents a plan reports.
     */
    private async blockSecretSourceConflicts(
        tenantId: string,
        documents: ConfigDocument[],
        items: ConfigImportPlanItem[],
    ): Promise<ConfigMigrationIssue[]> {
        const itemOf = (document: ConfigDocument) =>
            items.find(
                (item) =>
                    item.kind === document.kind &&
                    item.id === resourceId(document),
            );
        const written = (document: ConfigDocument) => {
            const item = itemOf(document);
            return item?.action === "create" || item?.action === "update"
                ? item
                : undefined;
        };
        const stored = await this.tenantSecrets.getAll(tenantId);
        const owners = secretSourcesAfter(stored, documents, items);
        const issues: ConfigMigrationIssue[] = [];
        for (const document of documents) {
            const item = written(document);
            if (!item) continue;
            for (const named of directSourceReferences(
                document,
                tenantId,
                owners,
            ))
                issues.push(
                    this.block(item, {
                        severity: "error",
                        code: "SECRET_REFERENCE_REFUSED",
                        path: named.path,
                        message: `${named.reference} is refused: ${secretSourceRefusal(named.owner)}`,
                        resource: {
                            kind: document.kind,
                            id: resourceId(document),
                        },
                    }),
                );
        }
        const rewrites = rewrittenByPlan(items, documents);
        for (const document of documents) {
            if (document.kind !== "Secret") continue;
            const item = written(document);
            if (!item) continue;
            const id = resourceId(document);
            const message = await this.tenantSecrets.sourceNamedRefusal(
                tenantId,
                id,
                (document.spec as { source?: unknown }).source,
                stored.find((secret) => secret.id === id)?.source,
                { rewrites },
            );
            if (message)
                issues.push(
                    this.block(item, {
                        severity: "error",
                        code: "SECRET_SOURCE_NAMED",
                        path: "/spec/source",
                        message,
                        resource: { kind: "Secret", id },
                    }),
                );
        }
        return issues;
    }

    /**
     * Why the field `named` may not use the secret it names, or undefined:
     * judged by `planned`, the secret as this plan writes it, or else by
     * the secret the tenant has.
     */
    private async namedSecretRefusal(
        named: NamedSecretUse,
        planned: SecretDocumentSpec | undefined,
    ): Promise<string | undefined> {
        const id = named.value.secretRef;
        if (planned) {
            const refusal = useRefusal(
                planned,
                named.use.field,
                named.use.destination,
            );
            return refusal && new TenantSecretRefused(id, refusal).message;
        }
        try {
            await this.secretValues.assertAllowed(named.value, named.use);
            return undefined;
        } catch (error) {
            if (
                error instanceof TenantSecretUnknown ||
                error instanceof TenantSecretRefused
            )
                return error.message;
            throw error;
        }
    }

    /**
     * The value a secret document gives for a stored secret, for the issue
     * and the comparison of a plan; the resolver keeps a value it read, so
     * its source is asked once. A reference that cannot be read is a
     * refusal; a document without a stored value gives undefined.
     */
    private async readSecretValue(
        tenantId: string,
        document: ConfigDocument,
    ): Promise<{ value: string } | { refusal: string } | undefined> {
        const value = storedSourceValue(document.spec);
        if (value === undefined) return undefined;
        try {
            return {
                value: await secretDocumentValue(
                    this.secrets,
                    tenantId,
                    resourceId(document),
                    value,
                ),
            };
        } catch (error) {
            if (error instanceof SecretFieldReferenceError)
                return { refusal: error.message };
            throw error;
        }
    }

    /**
     * Why applying a secret document would be refused: a stored secret that
     * needs a value the document does not give (`SECRET_VALUE_REQUIRED`), a
     * value that is a reference which cannot be read
     * (`SECRET_REFERENCE_REFUSED`), or a source, origin or combination the
     * secret service refuses (`SECRET_REFUSED`).
     */
    private async secretDocumentIssues(
        tenantId: string,
        document: ConfigDocument,
    ): Promise<ConfigMigrationIssue[]> {
        if (document.kind !== "Secret") return [];
        const resource = { kind: document.kind, id: resourceId(document) };
        const spec = document.spec as unknown as UpdateSecret;
        const read = await this.readSecretValue(tenantId, document);
        if (read && "refusal" in read)
            return [
                {
                    severity: "error",
                    code: "SECRET_REFERENCE_REFUSED",
                    path: "/spec/source/value",
                    message: read.refusal,
                    resource,
                },
            ];
        const refusal = await this.tenantSecrets.refusal(
            tenantId,
            resource.id,
            spec,
        );
        if (!refusal) return [];
        return [
            refusal.reason === "value-required"
                ? {
                      severity: "required-input",
                      code: "SECRET_VALUE_REQUIRED",
                      path: "/spec/source/value",
                      message: refusal.message,
                      resource,
                  }
                : {
                      severity: "error",
                      code: "SECRET_REFUSED",
                      path: "/spec",
                      message: refusal.message,
                      resource,
                  },
        ];
    }

    /**
     * Blocks the delete of a secret that replace mode leaves out while a
     * webhook endpoint, attribute provider, client, the issuance
     * configuration, the tenant's KMS configuration or its status list
     * publication target still names it after the plan (`SECRET_IN_USE`): the
     * apply would refuse the delete after writing the documents before it.
     */
    private async blockDeletingSecretsInUse(
        tenantId: string,
        documents: ConfigDocument[],
        items: ConfigImportPlanItem[],
    ): Promise<ConfigMigrationIssue[]> {
        const deleted = items.filter(
            (item) => item.action === "delete" && item.kind === "Secret",
        );
        if (deleted.length === 0) return [];
        const itemOf = (kind: string, id?: string) =>
            items.find(
                (item) =>
                    item.kind === kind && (id === undefined || item.id === id),
            );
        // What the bundle's documents name, unless the plan skips them.
        const namedByBundle = documents.flatMap((document) =>
            itemOf(document.kind, resourceId(document))?.action === "skip"
                ? []
                : namedSecretUses(document.kind, document.spec, tenantId).map(
                      (named) => ({
                          secret: named.value.secretRef,
                          by: `${document.kind} ${JSON.stringify(resourceId(document))}`,
                      }),
                  ),
        );
        const issues: ConfigMigrationIssue[] = [];
        for (const item of deleted) {
            const users = namedByBundle
                .filter((named) => named.secret === item.id)
                .map((named) => named.by);
            // What is stored and stays as it is.
            for (const user of await this.tenantSecrets.usedBy(
                tenantId,
                item.id,
            )) {
                // Singletons: one document holds every server or provider.
                const planned = itemOf(
                    user.kind,
                    user.kind === "IssuanceConfig" ||
                        user.kind === "KmsConfig" ||
                        user.kind === "Tenant"
                        ? undefined
                        : user.id,
                );
                if (!planned || planned.action === "skip")
                    users.push(user.description);
            }
            if (users.length === 0) continue;
            issues.push(
                this.block(item, {
                    severity: "error",
                    code: "SECRET_IN_USE",
                    path: "/metadata/id",
                    message: `Secret ${JSON.stringify(item.id)} is left out of this import, so replace mode deletes it, but it is still named by ${[...new Set(users)].join(", ")}. Keep the secret in the bundle or folder, or change these first.`,
                    resource: { kind: "Secret", id: item.id },
                }),
            );
        }
        return issues;
    }

    /**
     * References in the secret fields of a document that no secret policy
     * reads (`SECRET_REFERENCE_WITHOUT_POLICY`): stored, their text would
     * become the secret. Only for documents the plan writes. The messages
     * name the source and the path, never the text, which may be a literal
     * secret.
     */
    private referencesWithoutPolicy(
        document: ConfigDocument,
    ): ConfigMigrationIssue[] {
        const resource = { kind: document.kind, id: resourceId(document) };
        const issues: ConfigMigrationIssue[] = [];
        mapSensitiveLeaves(
            this.registry.get(document.kind).sensitivePaths,
            document.spec,
            (item, path) => {
                const pointer = `/spec/${path.join("/")}`;
                const reason =
                    typeof item === "string"
                        ? referenceWithoutPolicy(this.secrets, item, pointer)
                        : undefined;
                if (reason)
                    issues.push({
                        severity: "required-input",
                        code: "SECRET_REFERENCE_WITHOUT_POLICY",
                        path: pointer,
                        message: reason,
                        resource,
                    });
                return item;
            },
        );
        return issues;
    }

    /**
     * The value of a client document's secret reference, read once for the
     * issue and the comparison of a plan; undefined for a document that is
     * no client or whose secret is no reference.
     *
     * @throws what the resolver throws besides the secret errors, such as a
     * failing source: the plan answers 500 then, as for every other fault
     */
    private async readClientSecret(
        tenantId: string,
        document: ConfigDocument,
    ): Promise<ClientSecretRead | undefined> {
        const secret = (document.spec as { secret?: unknown }).secret;
        if (
            document.kind !== "Client" ||
            typeof secret !== "string" ||
            !this.secrets.isReference(secret)
        )
            return undefined;
        try {
            return {
                value: await clientSecretValue(
                    this.secrets,
                    tenantId,
                    resourceId(document),
                    secret,
                ),
            };
        } catch (error) {
            if (error instanceof SecretFieldReferenceError)
                return { refusal: error.message };
            throw error;
        }
    }

    /**
     * The inputs a document needs before it can be applied: SECRET_REQUIRED
     * for each value that is an unresolved placeholder, at its JSON pointer.
     *
     * @param placeholders those of the document file (readDocumentFile);
     * undefined for a KMS configuration, whose file has no escaped form and
     * is searched here.
     * @param fromRequest whether a request sent the bundle: a placeholder
     * inside a longer value is then stored as text, with a warning.
     */
    private collectUnresolvedRequirements(
        document: ConfigDocument,
        issues: ConfigMigrationIssue[],
        placeholders: ConfigPlaceholder[] | undefined,
        fromRequest: boolean,
    ): void {
        const resource = { kind: document.kind, id: resourceId(document) };
        const kms = document.kind === "KmsConfig";
        // Each value once, also when it holds several placeholders.
        const reported = new Set<string>();
        for (const { path, placeholder: text, whole } of placeholders ??
            readConfigFileValues(document.spec, "none").placeholders) {
            if (reported.has(path)) continue;
            reported.add(path);
            if (whole) {
                issues.push({
                    severity: "required-input",
                    code: "SECRET_REQUIRED",
                    path: `/spec${path}`,
                    message: `Resolve ${text} before applying this resource.`,
                    resource,
                });
            } else if (fromRequest && !kms) {
                // Stored as text, as before. A folder file never gets here
                // with a placeholder: its loader fails a file for an unset
                // variable.
                // KmsTenantConfigService resolves those of a KMS
                // configuration when it loads the tenant's file.
                issues.push({
                    severity: "warning",
                    code: "PLACEHOLDER_STORED_AS_TEXT",
                    path: `/spec${path}`,
                    message: `${text} is stored as text: an import through the API reads no environment variable. Replace it with the value, or write $\${ to say that the text \${ is meant.`,
                    resource,
                });
            }
        }
        if (
            document.kind === "KeyChain" &&
            (document.spec as any).keySource?.type === "required"
        ) {
            issues.push({
                severity: "required-input",
                code: "PRIVATE_KEY_REQUIRED",
                path: "/spec/keySource",
                message:
                    "Supply private key material, an accessible external KMS reference, or explicitly regenerate the key.",
                resource,
            });
        }
    }

    /**
     * Whether a document this source applied as it is plans `unchanged`
     * without comparing it. With Keycloak, clients are applied again to undo
     * changes made there; apply keeps the secret of a client applied as it is.
     */
    private skipsComparison(
        document: ConfigDocument,
        metadata: Parameters<typeof documentAppliedAsIs>[1],
        source: string,
    ): boolean {
        if (document.kind === "Client" && this.authSettings.mode === "keycloak")
            return false;
        return documentAppliedAsIs(document, metadata, source);
    }

    /** Compare the fields this import would write with current persisted configuration. */
    /**
     * @param clientSecret the value a client document's secret reference
     * gave in this plan (readClientSecret); read here when not given.
     */
    async compareDocument(
        tenantId: string,
        document: ConfigDocument,
        clientSecret?: ClientSecretRead,
    ): Promise<{ unchanged: boolean; changes: ConfigChange[] }> {
        const stored = await this.currentSpec(tenantId, document);
        if (!stored) return { unchanged: false, changes: [] };
        // Stored image references are storage URLs; bundles name the file.
        const current = (await this.assetReferenceRewriter(tenantId))(
            stored,
        ) as Record<string, any>;
        let desired = structuredClone(document.spec) as Record<string, any>;
        // Importers derive the identifier from metadata when it is omitted.
        if (document.kind === "Client")
            desired.clientId ??= resourceId(document);
        else if (!this.registry.get(document.kind).singletonId)
            desired.id ??= resourceId(document);
        // Compare with the settings the importers store for the document.
        if (document.kind === "KeyChain") {
            desired.rotationPolicy = appliedRotationPolicy(desired);
            desired.kmsProvider = appliedKmsProvider(desired);
            desired.type = appliedKeyChainType(desired);
            desired.credentialHeaders = normalizedCredentialHeaders(
                desired.credentialHeaders,
            );
        }
        if (
            document.kind === "Client" &&
            typeof desired.secret === "string" &&
            desired.secret !== "!generate" &&
            typeof current.secret === "string"
        ) {
            // A reference is compared by its value, which the apply would
            // hash; only the reference stays in the plan. One that cannot be
            // read is a change, which the plan blocks.
            const read =
                clientSecret ??
                (await this.readClientSecret(tenantId, document));
            const secret = comparedClientSecret(read, desired.secret);
            if (secret !== undefined) {
                try {
                    if (await compareSecret(secret, current.secret))
                        current.secret = desired.secret;
                } catch {
                    /* Treat an unknown secret encoding as a change. */
                }
            }
        }
        if (document.kind === "Secret") {
            desired = normalizedSecretSpec(desired);
            const given = desired.source?.value;
            if (
                desired.source?.type === "stored" &&
                current.source?.type === "stored"
            ) {
                if (given === undefined) {
                    // Left out: the stored value is kept.
                    desired.source = current.source;
                } else {
                    // Compared by the value the apply would store; one that
                    // cannot be read is a change, which the plan blocks.
                    const read = await this.readSecretValue(tenantId, document);
                    if (
                        read &&
                        "value" in read &&
                        (await this.tenantSecrets.hasValue(
                            tenantId,
                            resourceId(document),
                            read.value,
                        ))
                    )
                        current.source = desired.source;
                }
            }
        }
        const before = this.documentValidationService.normalizeForComparison({
            ...document,
            spec: current,
        });
        const replacesSpec =
            document.kind === "KmsConfig" ||
            document.kind === "KeyChain" ||
            document.kind === "KeyChainDefaults" ||
            // Applying a secret replaces it: a field left out is removed.
            document.kind === "Secret";
        const after = this.documentValidationService.normalizeForComparison({
            ...document,
            spec: replacesSpec ? desired : { ...current, ...desired },
        });
        // Omitted top-level fields retain their existing values in the importers.
        const previous = replacesSpec
            ? before
            : Object.fromEntries(
                  Object.keys(desired).map((key) => [key, before[key]]),
              );
        const next = replacesSpec
            ? after
            : Object.fromEntries(
                  Object.keys(desired).map((key) => [key, after[key]]),
              );
        const changes = configChanges(
            previous,
            next,
            this.registry.get(document.kind).sensitivePaths,
            "/spec",
        );
        const alwaysApply =
            (document.kind === "KeyChain" &&
                desired.keySource?.type === "regenerate") ||
            (document.kind === "Client" &&
                (desired.secret === "!generate" ||
                    this.authSettings.mode === "keycloak"));
        return {
            unchanged:
                !alwaysApply &&
                stableConfigJson(previous) === stableConfigJson(next),
            changes,
        };
    }

    private currentSpec(
        tenantId: string,
        document: ConfigDocument,
    ): Promise<Record<string, any> | undefined> {
        return this.storedSpec(tenantId, document.kind, resourceId(document));
    }

    /**
     * The persisted configuration of one resource in the fields of its spec.
     * Client secrets are the stored hashes and key chains held in the
     * database carry their private keys, which only the plan comparison may
     * see: an export of a key chain goes through `exportSpec`, which follows
     * `KEY_CHAIN_PRIVATE_KEY_EXPORT`.
     */
    private async storedSpec(
        tenantId: string,
        kind: ConfigResourceKind,
        id: string,
    ): Promise<Record<string, any> | undefined> {
        let entity: any;
        switch (kind) {
            case "Tenant": {
                entity = await this.tenants.findOneBy({ id: tenantId });
                if (entity)
                    entity.statusListPublication =
                        await this.statusListPublication(tenantId);
                return entity ? this.tenantSpec(entity) : undefined;
            }
            case "Client": {
                entity = await this.clients.findOneBy({
                    tenantId,
                    clientId: id,
                });
                return entity
                    ? {
                          clientId: entity.clientId,
                          description: entity.description ?? undefined,
                          roles: entity.roles,
                          // A named secret as the document gives it; else
                          // the hash, which only the plan compares.
                          secret: entity.secretRef
                              ? { secretRef: entity.secretRef }
                              : entity.secret,
                          allowedPresentationConfigs:
                              entity.allowedPresentationConfigs,
                          allowedIssuanceConfigs: entity.allowedIssuanceConfigs,
                      }
                    : undefined;
            }
            case "KmsConfig":
                return (
                    (await this.kmsTenantConfigService.getTenantConfig(
                        tenantId,
                    )) ?? undefined
                );
            case "KeyChain": {
                entity = await this.keyChains.findOneBy({ tenantId, id });
                return entity ? this.keyChainSpec(entity, true) : undefined;
            }
            case "KeyChainDefaults": {
                // Without entries, all key chains are picked by rule.
                const defaults = await this.tenantDefaultKeyChains(tenantId);
                return defaults === undefined ? undefined : { ...defaults };
            }
            case "IssuanceConfig":
                entity = await this.issuanceConfigs.findOneBy({ tenantId });
                break;
            case "CredentialConfig":
                entity = await this.credentialConfigs.findOneBy({
                    tenantId,
                    id,
                });
                break;
            case "PresentationConfig":
                entity = await this.presentationConfigs.findOneBy({
                    tenantId,
                    id,
                });
                break;
            case "AttributeProvider":
                entity = await this.attributeProviders.findOneBy({
                    tenantId,
                    id,
                });
                break;
            case "WebhookEndpoint":
                entity = await this.webhookEndpoints.findOneBy({
                    tenantId,
                    id,
                });
                break;
            case "FederationTrustAnchor":
                entity = await this.federationTrustAnchors.findOneBy({
                    tenantId,
                    id,
                });
                break;
            case "IssuancePolicy":
                entity = await this.repos.issuancePolicies.findOneBy({
                    tenantId,
                    id,
                });
                break;
            case "TrustList": {
                entity = await this.trustLists.findOneBy({ tenantId, id });
                return entity ? { ...trustListConfig(entity), id } : undefined;
            }
            case "StatusList": {
                entity = await this.statusLists.findOneBy({ tenantId, id });
                return entity
                    ? { ...this.statusListSpec(entity), id }
                    : undefined;
            }
            case "Secret": {
                const secret = await this.tenantSecrets.find(tenantId, id);
                return secret ? secretSpec(secret) : undefined;
            }
        }
        return entity ? this.canonicalEntitySpec(kind, entity) : undefined;
    }

    /**
     * The tenant's default key chains: null when they name none, undefined
     * when the tenant does not exist.
     */
    private async tenantDefaultKeyChains(
        tenantId: string,
    ): Promise<DefaultKeyChains | null | undefined> {
        const tenant = await this.tenants.findOne({
            where: { id: tenantId },
            select: { id: true, defaultKeyChains: true },
        });
        return tenant
            ? defaultKeyChainsOrNull(tenant.defaultKeyChains)
            : undefined;
    }

    private async exists(
        tenantId: string,
        kind: ConfigResourceKind,
        id: string,
    ): Promise<boolean> {
        switch (kind) {
            case "Tenant":
                return (await this.tenants.countBy({ id: tenantId })) > 0;
            case "Client":
                return (
                    (await this.clients.countBy({ tenantId, clientId: id })) > 0
                );
            case "KmsConfig":
                return (
                    (await this.kmsTenantConfigService.getTenantConfig(
                        tenantId,
                    )) !== null
                );
            case "KeyChain":
                return (await this.keyChains.countBy({ tenantId, id })) > 0;
            case "KeyChainDefaults": {
                // Defaults without entries exist once they were applied or
                // changed through the API, so create mode and the detached
                // and stale checks see a removed default as a change.
                const defaults = await this.tenantDefaultKeyChains(tenantId);
                if (defaults === undefined) return false;
                return (
                    defaults !== null ||
                    !!(await this.ownershipService.findStored(
                        tenantId,
                        kind,
                        id,
                    ))
                );
            }
            case "IssuanceConfig":
                return (await this.issuanceConfigs.countBy({ tenantId })) > 0;
            case "CredentialConfig":
                return (
                    (await this.credentialConfigs.countBy({ tenantId, id })) > 0
                );
            case "PresentationConfig":
                return (
                    (await this.presentationConfigs.countBy({ tenantId, id })) >
                    0
                );
            case "AttributeProvider":
                return (
                    (await this.attributeProviders.countBy({ tenantId, id })) >
                    0
                );
            case "WebhookEndpoint":
                return (
                    (await this.webhookEndpoints.countBy({ tenantId, id })) > 0
                );
            case "TrustList":
                return (await this.trustLists.countBy({ tenantId, id })) > 0;
            case "FederationTrustAnchor":
                return (
                    (await this.federationTrustAnchors.countBy({
                        tenantId,
                        id,
                    })) > 0
                );
            case "IssuancePolicy":
                return (
                    (await this.repos.issuancePolicies.countBy({
                        tenantId,
                        id,
                    })) > 0
                );
            case "StatusList":
                return (await this.statusLists.countBy({ tenantId, id })) > 0;
            case "Secret":
                return (await this.tenantSecrets.find(tenantId, id)) !== null;
        }
    }
}

/**
 * The `signedMetadata.keyChainId` of an issuance configuration spec or
 * entity, if it names one.
 */
function signedMetadataKeyChainId(spec: unknown): string | undefined {
    const keyChainId = (
        spec as { signedMetadata?: { keyChainId?: unknown } | null } | null
    )?.signedMetadata?.keyChainId;
    return typeof keyChainId === "string" && keyChainId !== ""
        ? keyChainId
        : undefined;
}

/** A key chain an issuance configuration names, with the check of its usage type. */
interface IssuanceKeyChainReference {
    /** The authorization server or authentic source that names it. */
    owner: string;
    path: string;
    keyChainId: string;
    usageRefusal: (
        keyChainId: string,
        usageType: unknown,
    ) => string | undefined;
}

/**
 * The `token.signingKeyId` of each authorization server and the `keyChainId`
 * of each authentic source of an issuance configuration spec or entity.
 */
function issuanceKeyChainReferences(
    spec: unknown,
): IssuanceKeyChainReference[] {
    const { authorizationServers, authenticSources } = (spec ?? {}) as {
        authorizationServers?: unknown;
        authenticSources?: unknown;
    };
    const references = (
        field: string,
        entries: unknown,
        keyChainPath: string,
        keyChainIdOf: (entry: any) => unknown,
        usageRefusal: IssuanceKeyChainReference["usageRefusal"],
    ): IssuanceKeyChainReference[] =>
        (Array.isArray(entries) ? entries : []).flatMap((entry, index) => {
            const keyChainId = keyChainIdOf(entry);
            return typeof keyChainId === "string"
                ? [
                      {
                          owner: JSON.stringify([field, entry.id]),
                          path: `/spec/${field}/${index}/${keyChainPath}`,
                          keyChainId,
                          usageRefusal,
                      },
                  ]
                : [];
        });
    return [
        ...references(
            "authorizationServers",
            authorizationServers,
            "token/signingKeyId",
            (server) => server?.token?.signingKeyId,
            authorizationServerKeyChainUsageRefusal,
        ),
        ...references(
            "authenticSources",
            authenticSources,
            "keyChainId",
            (source) => source?.keyChainId,
            authenticSourceKeyChainUsageRefusal,
        ),
    ];
}
