// Canonical portable-config identity and migration implementation.
// The CLI bundles this module through assets:sync; do not maintain a second engine.
import {
    byteFormatForMdocImageFields,
    MDOC_IMAGE_FIELD_MESSAGE,
} from "./mdoc-image-elements.js";
import {
    findUnsupportedClaimPatterns,
    sanitizeClaimFields,
} from "./claim-constraints.js";
import {
    DISPLAY_COLOR_KEYS,
    DISPLAY_COLOR_MESSAGE,
    duplicateDisplayLocaleMessage,
    findDuplicateDisplayLocales,
    readableDisplayColor,
} from "./display-entries.js";
import {
    isTrustListEmail,
    isTrustListEntityUri,
    TRUST_LIST_COUNTRY_MESSAGE,
    TRUST_LIST_EMAIL_MESSAGE,
    TRUST_LIST_LANGUAGE_MESSAGE,
    TRUST_LIST_URI_MESSAGE,
    TRUST_LIST_WEBSITE_MESSAGE,
    trustListCountryCode,
    trustListLanguageTag,
} from "./trust-list-entity-info.js";
import {
    TRUST_LIST_PROFILE_MIXED_MESSAGE,
    trustListProfileIssues,
    trustListProfileOfProviderTypes,
} from "./trust-list-profile.js";

import {
    specsWithEmptyAllowLists,
    withoutEmptyAllowLists,
} from "./client-allow-lists.js";
import {
    rolesBeforeRoleModel11,
    upgradeRolesToRoleModel11,
} from "./client-roles.js";

export const CONFIG_FORMATS = {
    Tenant: { slug: "tenant", file: "TenantConfigFile", version: 7 },
    Client: { slug: "client", file: "ClientConfigFile", version: 6 },
    KmsConfig: { slug: "kms-config", file: "KmsConfigFile", version: 4 },
    KeyChain: { slug: "key-chain", file: "KeyChainConfigFile", version: 6 },
    KeyChainDefaults: {
        slug: "key-chain-defaults",
        file: "KeyChainDefaultsConfigFile",
        version: 3,
    },
    IssuanceConfig: {
        slug: "issuance-config",
        file: "IssuanceConfigFile",
        version: 12,
    },
    CredentialConfig: {
        slug: "credential-config",
        file: "CredentialConfigFile",
        version: 15,
    },
    PresentationConfig: {
        slug: "presentation-config",
        file: "PresentationConfigFile",
        version: 8,
    },
    AttributeProvider: {
        slug: "attribute-provider",
        file: "AttributeProviderConfigFile",
        version: 3,
    },
    WebhookEndpoint: {
        slug: "webhook-endpoint",
        file: "WebhookEndpointConfigFile",
        version: 4,
    },
    TrustList: { slug: "trust-list", file: "TrustListConfigFile", version: 4 },
    FederationTrustAnchor: {
        slug: "federation-trust-anchor",
        file: "FederationTrustAnchorConfigFile",
        version: 2,
    },
    IssuancePolicy: {
        slug: "issuance-policy",
        file: "IssuancePolicyConfigFile",
        version: 3,
    },
    StatusList: {
        slug: "status-list",
        file: "StatusListConfigFile",
        version: 2,
    },
    Secret: { slug: "secret", file: "SecretConfigFile", version: 2 },
} as const;
export type ConfigResourceKind = keyof typeof CONFIG_FORMATS;
export const CONFIG_RESOURCE_KINDS = Object.keys(
    CONFIG_FORMATS,
) as ConfigResourceKind[];
/**
 * The last format version of each kind whose schema URL is on eudiplo.dev, the
 * project's former domain. The URL is an identifier in configuration files and
 * in released snapshots, so these versions keep it; every later version, and
 * every kind that is not listed, is on eudiplo.com. Never change an entry.
 */
const LAST_VERSION_ON_FORMER_DOMAIN: Partial<
    Record<ConfigResourceKind, number>
> = {
    Tenant: 6,
    Client: 5,
    KmsConfig: 3,
    KeyChain: 5,
    KeyChainDefaults: 2,
    IssuanceConfig: 11,
    CredentialConfig: 13,
    PresentationConfig: 6,
    AttributeProvider: 2,
    WebhookEndpoint: 3,
    TrustList: 3,
    FederationTrustAnchor: 1,
    IssuancePolicy: 2,
    StatusList: 1,
    Secret: 1,
};
interface ConfigMetadata {
    generation?: number;
    ownership?: "unmanaged" | "file-managed";
}
export interface ConfigFile<T = Record<string, unknown>> {
    $schema: string;
    metadata?: ConfigMetadata;
    spec: T;
}
/** Normalized internal document with kind derived from the schema URL. */
export interface ConfigDocument<T = Record<string, unknown>>
    extends ConfigFile<T> {
    kind: ConfigResourceKind;
    metadata: ConfigMetadata;
}
export interface SchemaConfigFile<T = Record<string, unknown>> {
    $schema: string;
    metadata?: ConfigMetadata;
    spec: T;
}
export const CONFIG_SINGLETON_IDS: Partial<Record<ConfigResourceKind, string>> =
    {
        Tenant: "tenant",
        KmsConfig: "kms",
        IssuanceConfig: "issuance",
        KeyChainDefaults: "defaults",
    };
/** Resolve identity without copying it into metadata. Singletons have no data ID. */
export function resourceId(input: ConfigFile<unknown>): string {
    const { kind } = resolveConfigIdentity(input);
    const singleton = CONFIG_SINGLETON_IDS[kind];
    if (singleton) return singleton;
    const spec = input.spec as Record<string, unknown>;
    const field = kind === "Client" ? "clientId" : "id";
    const id = spec?.[field];
    if (typeof id !== "string" || !id.trim())
        throw new Error(`Configuration spec.${field} is required`);
    return id;
}
/** Whether an `etsi_tl` value of the presentation spec names its `format`. */
function hasTrustListFormat(spec: Record<string, unknown>): boolean {
    const query = spec.dcql_query as { credentials?: unknown } | undefined;
    const credentials = Array.isArray(query?.credentials)
        ? query.credentials
        : [];
    return credentials.some((credential) => {
        const authorities = (credential as { trusted_authorities?: unknown })
            ?.trusted_authorities;
        return (
            Array.isArray(authorities) &&
            authorities.some((authority) => {
                const values = (authority as { values?: unknown })?.values;
                return (
                    Array.isArray(values) &&
                    values.some(
                        (value) =>
                            typeof value === "object" &&
                            value !== null &&
                            "format" in value,
                    )
                );
            })
        );
    });
}

/** Whether the upstream client secret of an authorization server names a secret. */
function namesUpstreamSecret(spec: Record<string, unknown>): boolean {
    const servers = Array.isArray(spec.authorizationServers)
        ? spec.authorizationServers
        : [];
    return servers.some((server) => {
        const secret = (server as { upstream?: { clientSecret?: unknown } })
            ?.upstream?.clientSecret;
        return (
            typeof secret === "object" && secret !== null && "secretRef" in secret
        );
    });
}

/**
 * Whether `value` holds `{ "secretRef": … }` at any depth: in a KMS provider
 * only a credential can.
 */
function holdsSecretRef(value: unknown): boolean {
    if (Array.isArray(value)) return value.some(holdsSecretRef);
    if (!object(value)) return false;
    return (
        typeof value.secretRef === "string" ||
        Object.values(value).some(holdsSecretRef)
    );
}

/** Members of hosted type metadata that CredentialConfig v12 added. */
function hasTypeMetadataV12Member(vct: unknown): boolean {
    return (
        object(vct) &&
        ["display", "claims", "category", "transaction_data_types"].some(
            (key) => key in vct,
        )
    );
}

/** Whether `iaeActions` holds an `authentic_source_authorization` step. */
function hasAuthenticSourceStep(spec: Record<string, unknown>): boolean {
    return (
        Array.isArray(spec.iaeActions) &&
        spec.iaeActions.some(
            (action) =>
                object(action) &&
                action.type === "authentic_source_authorization",
        )
    );
}

/** Whether the API key of a webhook endpoint or attribute provider names a secret. */
function namesSecret(spec: Record<string, unknown>): boolean {
    const value = (spec.auth as { config?: { value?: unknown } } | undefined)
        ?.config?.value;
    return (
        typeof value === "object" && value !== null && "secretRef" in value
    );
}

/** Whether an authorization server entry sets `token.refreshTokenClaims` (IssuanceConfig v10). */
function namesRefreshTokenClaims(spec: Record<string, unknown>): boolean {
    const servers = spec.authorizationServers;
    return (
        Array.isArray(servers) &&
        servers.some((server) => {
            const token = (server as { token?: unknown } | null)?.token;
            return (
                typeof token === "object" &&
                token !== null &&
                "refreshTokenClaims" in token
            );
        })
    );
}

/** Whether an authorization server entry sets `walletInitiatedRedirectUris` (IssuanceConfig v11). */
function namesWalletInitiated(spec: Record<string, unknown>): boolean {
    const servers = spec.authorizationServers;
    return (
        Array.isArray(servers) &&
        servers.some(
            (server) =>
                typeof server === "object" &&
                server !== null &&
                "walletInitiatedRedirectUris" in server,
        )
    );
}

/**
 * The format version that `eudiplo config upgrade` gives a bare file (a spec
 * without envelope). For every bare file that the import of 10.x could read,
 * it is the version 10.x read it as, so that wrapping the file keeps its
 * meaning. A bare file that holds a field only a later version has was
 * refused by the version 10.x guessed, whose schema does not allow the field;
 * such a file gets the first version that has the field instead, which is
 * the only one it can mean. The backend uses this only for `kms.json`
 * ({@link acceptsBareConfigFile}); it refuses other bare files
 * ({@link bareConfigFileIssue}). The version is v1,
 * except a key chain with `type`, which KeyChain v2 added and which the bare
 * key chain export writes (v3 for usage type `federation`, which KeyChain v3
 * added, v4 for `authorizationServer`, which KeyChain v4 added, v5 for
 * `credentialHeaders`, which KeyChain v5 added), and a KMS configuration with a provider that sets
 * `algorithms` or `defaultAlgorithm`, which KmsConfig v2 added and which the
 * tenant `kms.json` is saved as, or `tenants`, which KmsConfig v3 added for
 * the global `kms.json`, or a credential that names a secret of the tenant,
 * which KmsConfig v3 accepts too, key chain defaults
 * with `authorizationServer`, which KeyChainDefaults v2 added, and a tenant
 * `info.json` with `defaultAccessKeyChainId`, which TenantConfig v2 added, or
 * with `defaultKeyChains`, which TenantConfig v3 replaced it with (TenantConfig
 * v4 moved it to `key-chain-defaults.json`), and a presentation configuration
 * with `allowedOrigins` or an `etsi_tl` value with `format`, which
 * PresentationConfig v4 added, or with `registration_cert.purpose` or
 * `registration_cert.privacy_policy`, which PresentationConfig v5 added, or
 * with `allowUntrustedIssuers` or `allowOverasking`, which PresentationConfig
 * v6 added (10.x read such a file as v5 and refused it), or with
 * `dropUnrequestedClaims`, which PresentationConfig v8 added, a credential
 * configuration with `format` on a claim field, which CredentialConfig v5
 * added, `policyId`, which CredentialConfig v6 added, `subjectBinding`,
 * which CredentialConfig v7 added, `approval`, which CredentialConfig v8
 * added, the claim field format `byte`, which CredentialConfig v9 added, or
 * `disabled`, which CredentialConfig v10 added, or `claimSources` or an
 * `authentic_source_authorization` step in `iaeActions`, which
 * CredentialConfig v11 added, or hosted type metadata (`vct` object) with
 * `display`, `claims`, `category` or `transaction_data_types`, which
 * CredentialConfig v12 added, or `revokeWithWalletUnit` without
 * `config.keyAttestationsRequired`, which CredentialConfig v13 allows, or
 * `timeGranularity`, which it added, or `authorizationServers`, which
 * CredentialConfig v15 added, and a trust list with an entity whose
 * `info` has `website` or
 * `phone`, which TrustList v2 added and which
 * `GET /api/trust-list/{id}/export` writes (10.x read it as v1, whose step to
 * v2 always stops on the missing web site), or with `scheme` or `profile`,
 * which TrustList v3 added and the export of 11.0 writes. A v2 trust list
 * then stops at the v2 -> v3 step, which asks for the scheme. A file that
 * names a secret of the tenant (`{ "secretRef": … }`) gets the first version
 * that allows it: WebhookEndpoint v3 and AttributeProvider v2 for the API
 * key, IssuanceConfig v8 for an upstream client secret (v9 with
 * `authenticSources`), ClientConfig v4 for
 * a client secret (TenantConfig v6, which added `statusListPublication`,
 * allows it for the publication key).
 */
export function bareFileVersion(
    kind: ConfigResourceKind,
    spec: Record<string, unknown>,
): number {
    if (kind === "KeyChain") {
        if ("credentialHeaders" in spec) return 5;
        if (spec.usageType === "authorizationServer") return 4;
        if (spec.usageType === "federation") return 3;
        return "type" in spec ? 2 : 1;
    }
    if (kind === "KeyChainDefaults") return "authorizationServer" in spec ? 2 : 1;
    // A file whose API key names a secret of the tenant is from 11.0.
    if (kind === "WebhookEndpoint") {
        if (namesSecret(spec)) return 3;
        return "events" in spec ? 2 : 1;
    }
    if (kind === "AttributeProvider") return namesSecret(spec) ? 2 : 1;
    if (kind === "IssuanceConfig") {
        if (namesWalletInitiated(spec)) return 11;
        if (namesRefreshTokenClaims(spec)) return 10;
        if ("authenticSources" in spec) return 9;
        return namesUpstreamSecret(spec) ? 8 : 1;
    }
    if (kind === "Client") return holdsSecretRef(spec.secret) ? 4 : 1;
    if (kind === "TrustList") {
        // The export of 11.0 has `scheme`, which TrustList v3 added.
        if ("scheme" in spec || "profile" in spec) return 3;
        return hasTrustListV2EntityInfo(spec) ? 2 : 1;
    }
    if (kind === "CredentialConfig") {
        if ("authorizationServers" in spec) return 15;
        if (revokesWithWalletAttestationOnly(spec) || "timeGranularity" in spec)
            return 13;
        if (hasTypeMetadataV12Member(spec.vct)) return 12;
        if ("claimSources" in spec || hasAuthenticSourceStep(spec)) return 11;
        if ("disabled" in spec) return 10;
        if (hasClaimFieldFormat(spec.fields, "byte")) return 9;
        if ("approval" in spec) return 8;
        if ("subjectBinding" in spec) return 7;
        if ("policyId" in spec) return 6;
        return hasClaimFieldFormat(spec.fields) ? 5 : 1;
    }
    if (kind === "PresentationConfig") {
        if ("dropUnrequestedClaims" in spec) return 8;
        if ("allowUntrustedIssuers" in spec || "allowOverasking" in spec)
            return 6;
        const certificate = spec.registration_cert;
        if (
            object(certificate) &&
            ("purpose" in certificate || "privacy_policy" in certificate)
        )
            return 5;
        return "allowedOrigins" in spec || hasTrustListFormat(spec) ? 4 : 1;
    }
    if (kind === "Tenant") {
        if ("statusListPublication" in spec) return 6;
        if ("defaultKeyChains" in spec) return 3;
        return "defaultAccessKeyChainId" in spec ? 2 : 1;
    }
    if (kind === "KmsConfig") {
        const providers = (
            Array.isArray(spec.providers) ? spec.providers : []
        ).filter(object);
        // `tenants`, and a credential that names a secret of the tenant.
        if (
            providers.some(
                (provider) => "tenants" in provider || holdsSecretRef(provider),
            )
        )
            return 3;
        return providers.some(
            (provider) =>
                "algorithms" in provider || "defaultAlgorithm" in provider,
        )
            ? 2
            : 1;
    }
    return 1;
}
/**
 * Whether the configuration has `revokeWithWalletUnit` without a required key
 * attestation, which CredentialConfig v12 refuses.
 */
function revokesWithWalletAttestationOnly(
    spec: Record<string, unknown>,
): boolean {
    return (
        spec.revokeWithWalletUnit === true &&
        !(object(spec.config) && object(spec.config.keyAttestationsRequired))
    );
}
/**
 * Whether an entity of the trust list spec has `info.website` or
 * `info.phone`, which TrustList v2 added. The v1 entity info allows neither.
 */
function hasTrustListV2EntityInfo(spec: Record<string, unknown>): boolean {
    return (
        Array.isArray(spec.entities) &&
        spec.entities.some(
            (entity) =>
                object(entity) &&
                object(entity.info) &&
                ("website" in entity.info || "phone" in entity.info),
        )
    );
}
/**
 * Whether a claim field, nested ones included, declares a `format`
 * (CredentialConfig v5), or the format `value` (`byte`: CredentialConfig v9).
 */
function hasClaimFieldFormat(fields: unknown, value?: string): boolean {
    return (
        Array.isArray(fields) &&
        fields.some(
            (field) =>
                object(field) &&
                ((value === undefined
                    ? "format" in field
                    : field.format === value) ||
                    hasClaimFieldFormat(field.children, value)),
        )
    );
}
export interface ConfigMigrationIssue {
    severity: "warning" | "required-input" | "error";
    code: string;
    path: string;
    message: string;
    resource?: { kind: ConfigResourceKind; id: string };
}
export interface ConfigMigration {
    id: string;
    kind: ConfigResourceKind;
    from: number;
    to: number;
    migrate(
        spec: Record<string, unknown>,
        metadata: ConfigMetadata,
    ): {
        spec: Record<string, unknown>;
        metadata?: ConfigMetadata;
        issues?: ConfigMigrationIssue[];
    };
    /**
     * For a step that rewrites `spec`: the specs other than `spec` that it
     * turns into `spec`, so a document applied under the earlier version is
     * still recognized (see `earlierSpecs`). Steps that keep `spec` need none.
     */
    earlierSpecs?(spec: Record<string, unknown>): Record<string, unknown>[];
}
/**
 * IssuanceConfig v5 adds optional fields to `federation` for the published
 * entity configuration (entityTypes, authorityHints, entityKeyChainId,
 * entityConfigurationLifetimeSeconds, trustMarks, entityMetadata,
 * includeTrustChain) and requires a set `federation.entityId` to be an
 * Entity Identifier ({@link federationEntityIdProblem}; `http` is accepted
 * here, the backend decides by OUTBOUND_URL_ALLOW_HTTP). An empty value means
 * "not set". Another value is reported, not rewritten: only the operator
 * knows the URL of the entity.
 */
const issuanceConfigV4ToV5: ConfigMigration = {
    id: "issuance-config-v5-federation-entity",
    kind: "IssuanceConfig",
    from: 4,
    to: 5,
    migrate(spec) {
        const federation = spec.federation;
        const problem =
            object(federation) &&
            typeof federation.entityId === "string" &&
            federation.entityId !== ""
                ? federationEntityIdProblem(federation.entityId, {
                      allowHttp: true,
                  })
                : undefined;
        if (!problem) return { spec };
        return {
            spec,
            issues: [
                {
                    severity: "required-input",
                    code: "FEDERATION_ENTITY_ID_INVALID",
                    path: "/spec/federation/entityId",
                    message: `${problem}: set an https URL with a host and without query or fragment, usually <PUBLIC_URL>/issuers/<tenant>`,
                },
            ],
        };
    },
};

/**
 * Tenant IDs: lowercase letters, digits, `-` and `_`, starting with a letter
 * or digit, at most 63 characters. A tenant ID is also the name of the
 * tenant's folder in the configuration folder, so it must not collide with
 * another tenant's folder on case-insensitive file systems, nor with a file
 * there such as `kms.json`.
 */
export const TENANT_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/;

/**
 * Why `entityId` is no OpenID Federation Entity Identifier, or `undefined`
 * when it is one. OpenID Federation 1.0 Section 1.2: an https URL with a host
 * and without query or fragment. Credentials, whitespace and control
 * characters are refused as well, as a URL parser drops or changes them, so
 * the value would differ from the URL a resolver fetches. `http` passes only
 * with `allowHttp`, for local setups whose federation peers also allow it.
 */
export function federationEntityIdProblem(
    entityId: string,
    options: { allowHttp: boolean },
): string | undefined {
    const value = `federation.entityId '${JSON.stringify(entityId).slice(1, -1)}'`;
    // A URL parser drops an empty "?" or "#" and strips whitespace and
    // control characters, so look at the string itself.
    if (/[\s\u0000-\u001f\u007f]/.test(entityId)) {
        return `${value} must not contain whitespace or control characters`;
    }
    if (entityId.includes("?") || entityId.includes("#")) {
        return `${value} must not have a query or fragment`;
    }
    let url: URL;
    try {
        url = new URL(entityId);
    } catch {
        return `${value} is not a URL`;
    }
    if (url.protocol !== "https:" && !(options.allowHttp && url.protocol === "http:")) {
        return options.allowHttp
            ? `${value} must be an https or http URL`
            : `${value} must be an https URL (http only with OUTBOUND_URL_ALLOW_HTTP=true)`;
    }
    // Entity Identifiers are compared as strings, so a value the parser
    // rewrites ("HTTPS://", "https:///x", a backslash, an IDN host, a
    // default port) would name another entity than the URL it fetches.
    if (url.href !== entityId && url.href !== `${entityId}/`) {
        return `${value} must be written as the URL it stands for: ${url.href}`;
    }
    if (url.username || url.password) {
        return `${value} must not contain credentials`;
    }
    return undefined;
}

/**
 * PresentationConfig v2 replaces `registration_cert.body.provided_attestations`
 * with the registrar's `provides_attestations` (credential type identifiers).
 * v1 only accepted objects there, which the registrar API does not define and
 * ignored, so the field is dropped with a warning instead of being converted.
 */
const presentationConfigV1ToV2: ConfigMigration = {
    id: "presentation-config-v2-provides-attestations",
    kind: "PresentationConfig",
    from: 1,
    to: 2,
    migrate(spec) {
        const registrationCert = spec.registration_cert;
        if (
            !object(registrationCert) ||
            !object(registrationCert.body) ||
            !("provided_attestations" in registrationCert.body)
        ) {
            return { spec };
        }
        const { provided_attestations: _, ...body } = registrationCert.body;
        return {
            spec: { ...spec, registration_cert: { ...registrationCert, body } },
            issues: [
                {
                    severity: "warning",
                    code: "PROVIDED_ATTESTATIONS_REMOVED",
                    path: "/spec/registration_cert/body/provided_attestations",
                    message:
                        "provided_attestations is not part of the registrar API and was removed. Set provides_attestations to the credential type identifiers (SD-JWT VC vct or mdoc doctype) the issuer provides.",
                },
            ],
        };
    },
};

/**
 * IssuanceConfig v6 removes the top-level `signingKeyId`. It only selected
 * the key chain for the access tokens of the built-in authorization server,
 * and from v6 on only a key chain with usage type `authorizationServer` signs them,
 * which no key chain of an earlier version has. A set value is therefore
 * dropped with a warning; the built-in authorization server then uses the
 * tenant's authorization server key chain. A `token.signingKeyId` of an
 * authorization server stays, with a warning: it must now name such a key
 * chain, which only its author can create or choose.
 */
const issuanceConfigV5ToV6: ConfigMigration = {
    id: "issuance-config-v6-access-token-signing-key",
    kind: "IssuanceConfig",
    from: 5,
    to: 6,
    migrate(spec) {
        const issues: ConfigMigrationIssue[] = [];
        const { signingKeyId, ...rest } = spec;
        if (typeof signingKeyId === "string" && signingKeyId !== "") {
            issues.push({
                severity: "warning",
                code: "ISSUANCE_SIGNING_KEY_ID_REMOVED",
                path: "/spec/signingKeyId",
                message: `signingKeyId ${JSON.stringify(signingKeyId)} was removed. The built-in authorization server now signs access tokens with the tenant's authorization server key chain (usage type "authorizationServer"); to choose one, set token.signingKeyId of its entry.`,
            });
        }
        const servers = Array.isArray(rest.authorizationServers)
            ? rest.authorizationServers
            : [];
        servers.forEach((server, index) => {
            const keyChainId =
                object(server) && object(server.token)
                    ? server.token.signingKeyId
                    : undefined;
            if (typeof keyChainId !== "string" || keyChainId === "") return;
            issues.push({
                severity: "warning",
                code: "AUTHORIZATION_SERVER_KEY_CHAIN_REQUIRED",
                path: `/spec/authorizationServers/${index}/token/signingKeyId`,
                message: `token.signingKeyId ${JSON.stringify(keyChainId)} must name a key chain with usage type "authorizationServer" from now on, else the import is refused. Remove it to use the tenant's authorization server key chain, or point it to such a key chain.`,
            });
        });
        return { spec: "signingKeyId" in spec ? rest : spec, issues };
    },
};

const tenantConfigV3ToV4: ConfigMigration = {
    id: "tenant-v4-key-chain-defaults",
    kind: "Tenant",
    from: 3,
    to: 4,
    // v4 moves the tenant's default key chains to their own resource,
    // KeyChainDefaults (key-chain-defaults.json). Only development builds of
    // 10.0 wrote defaultKeyChains, so the step drops it with a warning instead
    // of creating that document.
    migrate(spec) {
        if (!("defaultKeyChains" in spec)) return { spec };
        const { defaultKeyChains: _, ...rest } = spec;
        return {
            spec: rest,
            issues: [
                {
                    severity: "warning",
                    code: "DEFAULT_KEY_CHAINS_MOVED",
                    path: "/spec/defaultKeyChains",
                    message:
                        "defaultKeyChains is no longer part of the tenant settings and was removed. Set the default key chains in key-chain-defaults.json (KeyChainDefaults), for example { \"access\": \"<key chain ID>\" }.",
                },
            ],
        };
    },
};

/**
 * CredentialConfig v3 accepts only JSON Schema validation and annotation
 * keywords in claim field `constraints`. Other keys were stored unchecked
 * before; they are dropped with a warning. The strict claims validation at
 * issuance refused them already, and form renderers such as the Web Client's
 * formly read their own keys (`widget`) from the schema.
 *
 * v3 also matches claim patterns with RE2 ({@link findUnsupportedClaimPatterns}).
 * A pattern RE2 cannot run is reported, not rewritten: only the author knows
 * what it should accept.
 */
const credentialConfigV2ToV3: ConfigMigration = {
    id: "credential-config-v3-claim-constraint-keywords",
    kind: "CredentialConfig",
    from: 2,
    to: 3,
    migrate(spec) {
        if (!Array.isArray(spec.fields)) return { spec };
        const { fields, removed } = sanitizeClaimFields(
            spec.fields,
            "/spec/fields",
        );
        const issues: ConfigMigrationIssue[] = [
            ...removed.map((path) => ({
                severity: "warning" as const,
                code: "CLAIM_CONSTRAINT_KEYWORD_REMOVED",
                path,
                message:
                    "Removed: constraints accept only JSON Schema validation and annotation keywords.",
            })),
            ...findUnsupportedClaimPatterns(fields, "/spec/fields").map(
                ({ path, message }) => ({
                    severity: "required-input" as const,
                    code: "CLAIM_PATTERN_UNSUPPORTED",
                    path,
                    message,
                }),
            ),
        ];
        if (issues.length === 0) return { spec };
        return {
            spec: removed.length > 0 ? { ...spec, fields } : spec,
            issues,
        };
    },
};

/**
 * CredentialConfig v4 holds credential display entries to OID4VCI 1.0 Section
 * 12.2.4: colors are CSS Color Level 3 numerical values, and each locale has
 * one entry. Colors are trimmed and their function names lowercased; one that
 * still cannot be read is removed with a warning, so the wallet uses its own
 * (an empty one, which earlier Web Clients sent for "no color", silently).
 * Which of two entries with the same locale to keep is the author's decision.
 */
const credentialConfigV3ToV4: ConfigMigration = {
    id: "credential-config-v4-display-colors-locales",
    kind: "CredentialConfig",
    from: 3,
    to: 4,
    migrate(spec) {
        const config = spec.config;
        if (
            typeof config !== "object" ||
            config === null ||
            !Array.isArray((config as { display?: unknown }).display)
        )
            return { spec };
        const issues: ConfigMigrationIssue[] = [];
        let changed = false;
        const display = (config as { display: unknown[] }).display.map(
            (entry, index) => {
                if (typeof entry !== "object" || entry === null) return entry;
                const next: Record<string, unknown> = { ...entry };
                for (const key of DISPLAY_COLOR_KEYS) {
                    const value = next[key];
                    if (value === undefined) continue;
                    const color = readableDisplayColor(value);
                    if (color === value) continue;
                    changed = true;
                    if (color !== undefined) {
                        next[key] = color;
                        continue;
                    }
                    delete next[key];
                    if (typeof value === "string" && value.trim() === "")
                        continue;
                    issues.push({
                        severity: "warning",
                        code: "DISPLAY_COLOR_REMOVED",
                        path: `/spec/config/display/${index}/${key}`,
                        message: `Removed ${JSON.stringify(value)}, so wallets use their own color. ${DISPLAY_COLOR_MESSAGE}`,
                    });
                }
                return next;
            },
        );
        for (const duplicate of findDuplicateDisplayLocales(display))
            issues.push({
                severity: "required-input",
                code: "DISPLAY_LOCALE_DUPLICATE",
                path: `/spec/config/display/${duplicate.index}/locale`,
                message: duplicateDisplayLocaleMessage(duplicate),
            });
        if (!changed && issues.length === 0) return { spec };
        return {
            spec: changed ? { ...spec, config: { ...config, display } } : spec,
            issues,
        };
    },
};

/**
 * CredentialConfig v9 adds the claim field format `byte` and requires it on
 * the image data elements of mDOC configurations (`portrait` and the others
 * of `MDOC_IMAGE_ELEMENTS`), which mDOC encodes as byte strings. The step
 * adds `format: "byte"` to a `string` field of such an element
 * without a format (its claims must then be base64 or base64url values) and
 * asks for a decision on one typed otherwise, nested fields of objects
 * included (`byteFormatForMdocImageFields`).
 */
const credentialConfigV8ToV9: ConfigMigration = {
    id: "credential-config-v9-mdoc-image-bytes",
    kind: "CredentialConfig",
    from: 8,
    to: 9,
    migrate(spec) {
        const { fields, changed, refused } = byteFormatForMdocImageFields(
            spec.config,
            spec.fields,
        );
        const issues: ConfigMigrationIssue[] = [
            ...changed.map((field) => ({
                severity: "warning" as const,
                code: "MDOC_IMAGE_FORMAT_BYTE",
                path: `/spec/fields${field.pointer}/format`,
                message: `Set format "byte" on ${field.namespace}/${field.element}, which mDOC now issues as a byte string. Its claims must be base64 or base64url values of the image, not data URLs.`,
            })),
            ...refused.map((field) => ({
                severity: "required-input" as const,
                code: "MDOC_IMAGE_FORMAT_BYTE",
                path: `/spec/fields${field.pointer}`,
                message: `${field.namespace}/${field.element} ${MDOC_IMAGE_FIELD_MESSAGE}.`,
            })),
        ];
        if (issues.length === 0) return { spec };
        return {
            spec: changed.length > 0 ? { ...spec, fields } : spec,
            issues,
        };
    },
};

/**
 * TrustList v2 holds entity info to ETSI TS 119 602 V1.1.1: `country` is an
 * ISO 3166-1 alpha-2 code in capital letters with the exceptions of clause
 * 6.1.5 ("UK", "EL", "EU"), `lang` a lower-case RFC 5646 language tag (clause
 * 6.1.4), `uri` an absolute URI, and the electronic address of clause 6.5.3.2
 * needs an e-mail address (`contactUri`) and a web site (`website`, new in
 * v2). No web site can be derived, so the author rewrites every v1 file; the
 * step lists what to change, including the code to write for "gb" or "GR".
 */
const trustListV1ToV2: ConfigMigration = {
    id: "trust-list-v2-etsi-entity-info",
    kind: "TrustList",
    from: 1,
    to: 2,
    // Report-only: v1 has no website field, so the step always ends with a
    // required input and migrateDocument keeps the v1 document. It names
    // every value the author must write differently in the v2 file.
    migrate(spec) {
        if (!Array.isArray(spec.entities)) return { spec };
        const issues: ConfigMigrationIssue[] = [];
        spec.entities.forEach((entity, index) => {
            if (!object(entity) || !object(entity.info)) return;
            const info = entity.info;
            const path = `/spec/entities/${index}/info`;
            for (const { key, fix, message, invalid } of [
                {
                    key: "country",
                    fix: trustListCountryCode,
                    message: TRUST_LIST_COUNTRY_MESSAGE,
                    invalid: "TRUST_LIST_COUNTRY_INVALID",
                },
                {
                    key: "lang",
                    fix: trustListLanguageTag,
                    message: TRUST_LIST_LANGUAGE_MESSAGE,
                    invalid: "TRUST_LIST_LANGUAGE_INVALID",
                },
            ] as const) {
                const value = info[key];
                if (value === undefined) continue;
                const fixed = fix(value);
                if (fixed === value) continue;
                issues.push({
                    severity: "required-input",
                    code: invalid,
                    path: `${path}/${key}`,
                    message:
                        fixed === undefined
                            ? `${JSON.stringify(value)} cannot be published. ${message}`
                            : `Write ${JSON.stringify(fixed)} instead of ${JSON.stringify(value)}. ${message}`,
                });
            }
            if (
                info.uri !== undefined &&
                !(typeof info.uri === "string" && isTrustListEntityUri(info.uri))
            ) {
                issues.push({
                    severity: "required-input",
                    code: "TRUST_LIST_URI_INVALID",
                    path: `${path}/uri`,
                    message: `${JSON.stringify(info.uri)} cannot be published. ${TRUST_LIST_URI_MESSAGE} Or remove uri.`,
                });
            }
            // TEElectronicAddress (clause 6.5.3.2) needs an e-mail address
            // and a web site.
            const contactUri = info.contactUri;
            if (contactUri === undefined) {
                issues.push({
                    severity: "required-input",
                    code: "TRUST_LIST_CONTACT_URI_MISSING",
                    path: `${path}/contactUri`,
                    message: `Add contactUri: ETSI TS 119 602 clause 6.5.3.2 requires an e-mail address. ${TRUST_LIST_EMAIL_MESSAGE}`,
                });
            } else if (
                !(typeof contactUri === "string" && isTrustListEmail(contactUri))
            ) {
                issues.push({
                    severity: "required-input",
                    code: "TRUST_LIST_CONTACT_URI_INVALID",
                    path: `${path}/contactUri`,
                    message: `${JSON.stringify(contactUri)} cannot be published. ${TRUST_LIST_EMAIL_MESSAGE}`,
                });
            }
            issues.push({
                severity: "required-input",
                code: "TRUST_LIST_WEBSITE_MISSING",
                path: `${path}/website`,
                message: `Add website and write the file as TrustList v3 ($schema ${schemaUrl("TrustList", 3)}, which also needs scheme and profile): ETSI TS 119 602 clause 6.5.3.2 requires a web site, and v1 has no such field. ${TRUST_LIST_WEBSITE_MESSAGE}`,
            });
        });
        return { spec, issues };
    },
};

/**
 * TrustList v3 replaces the `providerType` of each entity with one `profile`
 * per list (`eaa-providers`, `pid-providers`, `wallet-providers`) and adds
 * the scheme information of ETSI TS 119 602 clause 6.3.0 (`scheme`), which
 * every list publishes, and the wallet solution of each wallet provider
 * (`walletSolution`, Table E.3). The profile is derived from the
 * `providerType` values: `wallet-providers` when every entity is a wallet
 * provider, else `eaa-providers`. A PID list cannot be told from an EAA list
 * by a v2 file; set `profile` to `pid-providers` by hand. A mixed list cannot
 * be converted, and no v2 value supplies the scheme information, the wallet
 * solution or, on a wallet providers list, a missing country, telephone
 * number, street address or information URI, so each is a required input:
 * the step only reports, naming every field to add, and migrateDocument
 * keeps the v2 document.
 */
const trustListV2ToV3: ConfigMigration = {
    id: "trust-list-v3-profile-scheme",
    kind: "TrustList",
    from: 2,
    to: 3,
    migrate(spec) {
        const entities = Array.isArray(spec.entities) ? spec.entities : [];
        const issues: ConfigMigrationIssue[] = [];
        const profile = trustListProfileOfProviderTypes(
            entities.map((entity) =>
                object(entity) ? entity.providerType : undefined,
            ),
        );
        if (!profile) {
            issues.push({
                severity: "required-input",
                code: "TRUST_LIST_PROFILE_MIXED",
                path: "/spec/entities",
                message: `The list mixes wallet providers and attestation providers. ${TRUST_LIST_PROFILE_MIXED_MESSAGE}`,
            });
        }
        const migrated: Record<string, unknown> = {
            ...spec,
            ...(profile ? { profile } : {}),
            entities: entities.map((entity) => {
                if (!object(entity) || !profile) return entity;
                const { providerType: _, ...rest } = entity;
                return rest;
            }),
        };
        // A v2 file has no scheme (the v2 schema refuses the field), so the
        // step only reports: it always ends with this required input, and
        // migrateDocument keeps the v2 document.
        issues.push({
            severity: "required-input",
            code: "TRUST_LIST_SCHEME_MISSING",
            path: "/spec/scheme",
            message: `Add scheme after changing $schema to ${schemaUrl("TrustList", 3)}: ETSI TS 119 602 clause 6.3.0 requires the scheme name (scheme.name), the address of the scheme operator (scheme.operatorAddress with streetAddress, country, contactUri and website), the scheme information URI (scheme.informationUri) and the policy or legal notice (scheme.policyUri or scheme.legalNotice) on every list.`,
        });
        if (profile) {
            for (const issue of trustListProfileIssues(migrated)) {
                issues.push({
                    severity: "required-input",
                    code: issue.code,
                    path: `/spec/${issue.path.join("/")}`,
                    message: issue.message,
                });
            }
        }
        return { spec: migrated, issues };
    },
};

/**
 * IssuanceConfig v7 removes `registrationCertificate.mode` and `.renewal`:
 * EUDIPLO no longer generates issuer registration certificates at the
 * sandbox registrar, it advertises the configured `jwt` only. Both fields are
 * dropped. A certificate that was generated (mode `generate`, the default)
 * is not carried by the file, so an enabled one gets a warning to request one
 * from the EUDI Hub or set `jwt`; a `jwt` outside import mode was never
 * served and is dropped with a warning.
 */
const issuanceConfigV6ToV7: ConfigMigration = {
    id: "issuance-config-v7-registration-certificate-import-only",
    kind: "IssuanceConfig",
    from: 6,
    to: 7,
    migrate(spec) {
        const certificate = spec.registrationCertificate;
        if (!object(certificate)) return { spec };
        const { mode, renewal: _, ...rest } = certificate;
        const issues: ConfigMigrationIssue[] = [];
        // v6 served `jwt` only in import mode; generate mode, the default,
        // served the generated certificate, which a file does not carry.
        if (mode !== "import") {
            if ("jwt" in rest) {
                delete rest.jwt;
                issues.push({
                    severity: "warning",
                    code: "ISSUER_REGISTRATION_CERTIFICATE_JWT_DROPPED",
                    path: "/spec/registrationCertificate/jwt",
                    message:
                        "registrationCertificate.jwt was not used in generate mode and is dropped, so that the issuer metadata does not start to carry it. Set it again if it is the certificate you want to publish.",
                });
            }
            if (rest.enabled === true) {
                issues.push(registrationCertificateNotGenerated());
            }
        }
        return { spec: { ...spec, registrationCertificate: rest }, issues };
    },
};

function registrationCertificateNotGenerated(): ConfigMigrationIssue {
    return {
        severity: "warning",
        code: "ISSUER_REGISTRATION_CERTIFICATE_NOT_GENERATED",
        path: "/spec/registrationCertificate",
        message:
            "EUDIPLO no longer generates issuer registration certificates at the sandbox registrar, so the issuer metadata carries none until registrationCertificate.jwt is set. Request one from the EUDI Hub (Issuer Settings → Request from EUDI Hub, or POST /api/eudi-hub/registration-certificate/issuer), or set the JWT from another registrar.",
    };
}

/**
 * PresentationConfig v6 adds the optional `allowUntrustedIssuers` and
 * `allowOverasking`, which replace the `SKIP_TRUST_AUTHORITY` and
 * `SKIP_OVERASKING_CHECK` environment variables of earlier releases. A v5
 * spec is a valid v6 spec. The step does not set `allowOverasking`: whether
 * a registration certificate overasks is checked by the backend (bundle
 * plan and import), which reports `REGISTRATION_CERTIFICATE_REFUSED`. One
 * with a credential query
 * without `trusted_authorities` was only accepted with that variable; v6
 * refuses it unless the spec opts in. The step does not opt in on its own,
 * since only the operator can decide to accept any issuer; it asks for that
 * decision (`required-input`). The rule matches `missingTrustedAuthorities`
 * in the backend and `credentialsWithoutTrust` in the Web Client.
 */
const presentationConfigV5ToV6: ConfigMigration = {
    id: "presentation-config-v6-allow-untrusted-issuers",
    kind: "PresentationConfig",
    from: 5,
    to: 6,
    migrate(spec) {
        if (spec.allowUntrustedIssuers === true) return { spec };
        const query = object(spec.dcql_query) ? spec.dcql_query : {};
        const credentials = Array.isArray(query.credentials)
            ? query.credentials
            : [];
        const missing = credentials
            .filter(object)
            .filter(
                (credential) =>
                    !(
                        Array.isArray(credential.trusted_authorities) &&
                        credential.trusted_authorities.some(
                            (authority) =>
                                object(authority) &&
                                Array.isArray(authority.values) &&
                                authority.values.length > 0,
                        )
                    ),
            )
            .map((credential) => String(credential.id ?? ""));
        if (missing.length === 0) return { spec };
        return {
            spec,
            issues: [
                {
                    severity: "required-input",
                    code: "TRUSTED_AUTHORITY_REQUIRED",
                    path: "/spec/dcql_query/credentials",
                    message: `Credential queries without trusted_authorities: ${missing.join(", ")}. EUDIPLO 11.0 no longer reads SKIP_TRUST_AUTHORITY and refuses this configuration. Add a trust list or an OpenID Federation trust anchor to each, or set $schema to v6 and allowUntrustedIssuers to true to accept credentials of any issuer (development and interoperability tests only).`,
                },
            ],
        };
    },
};

/** The flat registration certificate fields of PresentationConfig v4 and earlier. */
const PRESENTATION_REGISTRATION_CERT_FORM_FIELDS = [
    "registrationCertImportJwt",
    "registrationCertImportId",
    "registrationCertBodyPrivacyPolicy",
    "registrationCertBodySupportUri",
    "registrationCertBodyIntermediary",
    "registrationCertBodyPurpose",
] as const;

/**
 * PresentationConfig v5 keeps only what a registrar-issued certificate needs
 * in `registration_cert`: the `jwt`, and the `purpose` and `privacy_policy`
 * a new certificate is requested with. `body.purpose` and
 * `body.privacy_policy` move up a level; `id` and the other `body` fields
 * only served requests to the removed sandbox registrar and are dropped with
 * a warning. The flat `registrationCert*` form fields are mapped the same
 * way when no `registration_cert` is set, which took precedence over them;
 * next to one they had no effect and are dropped. Empty values, which v5
 * refuses, are dropped; a `registration_cert` left empty is removed.
 */
const presentationConfigV4ToV5: ConfigMigration = {
    id: "presentation-config-v5-registration-certificate",
    kind: "PresentationConfig",
    from: 4,
    to: 5,
    migrate(spec) {
        const issues: ConfigMigrationIssue[] = [];
        const removed = (path: string, what: string) =>
            issues.push({
                severity: "warning",
                code: "REGISTRATION_CERT_FIELD_REMOVED",
                path,
                message: `${what} was only used to request certificates from the sandbox registrar, which EUDIPLO no longer supports, and was removed.`,
            });
        const result: Record<string, unknown> = { ...spec };
        for (const field of PRESENTATION_REGISTRATION_CERT_FORM_FIELDS) {
            delete result[field];
        }

        let jwt: unknown;
        let purpose: unknown;
        let privacyPolicy: unknown;
        let requested = false;
        if (Object.hasOwn(spec, "registration_cert")) {
            const current = spec.registration_cert;
            if (!object(current)) return { spec: result };
            const body = object(current.body) ? current.body : {};
            jwt = current.jwt;
            purpose = body.purpose;
            privacyPolicy = body.privacy_policy;
            requested = "id" in current || "body" in current;
            if ("id" in current) {
                removed("/spec/registration_cert/id", "registration_cert.id");
            }
            for (const field of [
                "support_uri",
                "intermediary",
                "credentials",
                "provides_attestations",
            ]) {
                if (field in body) {
                    removed(
                        `/spec/registration_cert/body/${field}`,
                        `registration_cert.body.${field}`,
                    );
                }
            }
        } else {
            jwt = spec.registrationCertImportJwt;
            purpose = spec.registrationCertBodyPurpose;
            privacyPolicy = spec.registrationCertBodyPrivacyPolicy;
            for (const field of [
                "registrationCertImportId",
                "registrationCertBodySupportUri",
                "registrationCertBodyIntermediary",
            ] as const) {
                if (hasText(spec[field])) {
                    requested = true;
                    removed(`/spec/${field}`, field);
                }
            }
            requested ||= hasText(privacyPolicy) || Array.isArray(purpose);
        }

        const certificate: Record<string, unknown> = {};
        if (hasText(jwt)) certificate.jwt = jwt;
        if (Array.isArray(purpose)) {
            const complete = purpose.filter(
                (entry) =>
                    object(entry) &&
                    hasText(entry.lang) &&
                    hasText(entry.content),
            );
            if (complete.length < purpose.length) {
                issues.push({
                    severity: "warning",
                    code: "REGISTRATION_CERT_PURPOSE_INCOMPLETE",
                    path: "/spec/registration_cert/purpose",
                    message:
                        "Purpose entries without lang or content were removed.",
                });
            }
            if (complete.length > 0) {
                certificate.purpose = complete.map((entry) => ({
                    lang: entry.lang,
                    content: entry.content,
                }));
            }
        }
        if (hasText(privacyPolicy)) certificate.privacy_policy = privacyPolicy;

        if (requested && certificate.jwt === undefined) {
            issues.push({
                severity: "warning",
                code: "REGISTRATION_CERT_NOT_REQUESTED",
                path: "/spec/registration_cert",
                message:
                    "EUDIPLO no longer requests registration certificates from the sandbox registrar, so requests of this configuration carry none until registration_cert.jwt is set. Request one from the EUDI Hub (the presentation configuration's Security tab → Request from EUDI Hub, or POST /api/eudi-hub/registration-certificate/presentation), or set the JWT from another registrar.",
            });
        }
        if (Object.keys(certificate).length > 0) {
            result.registration_cert = certificate;
        } else {
            delete result.registration_cert;
        }
        return { spec: result, issues };
    },
};

function hasText(value: unknown): value is string {
    return typeof value === "string" && value.trim() !== "";
}

/**
 * The first version of each kind on eudiplo.com. Only the schema URL changes:
 * every spec of the version before is valid and stays as it is.
 */
const schemaDomainSteps: readonly ConfigMigration[] = CONFIG_RESOURCE_KINDS.flatMap(
    (kind) => {
        const from = LAST_VERSION_ON_FORMER_DOMAIN[kind];
        if (from === undefined) return [];
        return {
            id: `${CONFIG_FORMATS[kind].slug}-v${from + 1}-schema-domain`,
            kind,
            from,
            to: from + 1,
            migrate: (spec: Record<string, unknown>) => ({ spec }),
        };
    },
);

// The first published format is v1. Register one step per later version.
const CONFIG_MIGRATIONS: readonly ConfigMigration[] = [
    {
        id: "issuance-config-v2-offer-lifetime",
        kind: "IssuanceConfig",
        from: 1,
        to: 2,
        // v2 only adds the optional offerLifetimeSeconds: a v1 spec is a
        // valid v2 spec whose offers keep having no lifetime.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "issuance-config-v3-trust-list-verifier-pem",
        kind: "IssuanceConfig",
        from: 2,
        to: 3,
        // v3 only adds the optional verifierKeyPem to wallet provider trust
        // list references: a v2 spec is a valid v3 spec.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "issuance-config-v4-wallet-attestation-status-check-mode",
        kind: "IssuanceConfig",
        from: 3,
        to: 4,
        // v4 only adds the optional walletAttestationStatusCheckMode to the
        // issuance configuration and its authorization servers: a v3 spec is
        // a valid v4 spec.
        migrate: (spec) => ({ spec }),
    },
    issuanceConfigV4ToV5,
    issuanceConfigV5ToV6,
    issuanceConfigV6ToV7,
    {
        id: "issuance-config-v8-signed-metadata",
        kind: "IssuanceConfig",
        from: 7,
        to: 8,
        // v8 only adds the optional signedMetadata (signing on or off, the
        // signing access key chain and the lifetime) and lets the upstream
        // client secret of a chained authorization server name a secret of
        // the tenant (`{ "secretRef": … }`): a v7 spec is a valid v8 spec
        // whose metadata is signed as before.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "issuance-config-v9-authentic-sources",
        kind: "IssuanceConfig",
        from: 8,
        to: 9,
        // v9 only adds the optional `authenticSources` (ETSI TS 119 478
        // authentic source interface providers): a v8 spec is a valid v9
        // spec without authentic sources.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "issuance-config-v10-refresh-token-claims",
        kind: "IssuanceConfig",
        from: 9,
        to: 10,
        // v10 only adds the optional `token.refreshTokenClaims` of the
        // built-in, chained and OID4VP authorization servers: a v9 spec is a
        // valid v10 spec whose refresh tokens resolve claims from the session.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "issuance-config-v11-wallet-initiated",
        kind: "IssuanceConfig",
        from: 10,
        to: 11,
        // v11 only adds the optional `walletInitiatedRedirectUris` of the chained and
        // OID4VP authorization servers: a v10 spec is a valid v11 spec whose
        // servers only accept requests that redeem an offer.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "client-v2-read-and-status-roles",
        kind: "Client",
        from: 1,
        to: 2,
        // v2 only adds the roles audit:read, sessions:read, credentials:status
        // and keys:manage: a v1 spec is a valid v2 spec.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "client-v3-role-model",
        kind: "Client",
        from: 2,
        to: 3,
        // 11.0 narrowed clients:manage and the issuance and presentation
        // manage roles; the client gets the roles that now hold their rights.
        // An empty allow-list allowed every configuration and allows none
        // since 11.0, so it is removed: the client keeps its access.
        migrate: (input) => {
            const issues: ConfigMigrationIssue[] = [];
            const { spec, removed } = withoutEmptyAllowLists(input);
            for (const field of removed) {
                issues.push({
                    severity: "warning",
                    code: "CLIENT_EMPTY_ALLOW_LIST_REMOVED",
                    path: `/spec/${field}`,
                    message: `Removed the empty ${field}, which allowed every configuration before 11.0, so the client keeps its access. Since 11.0 an empty list allows no configuration; list the IDs to limit the client.`,
                });
            }
            const result = (migrated: Record<string, unknown>) =>
                issues.length ? { spec: migrated, issues } : { spec: migrated };
            if (!Array.isArray(spec.roles)) return result(spec);
            const before = spec.roles as string[];
            const roles = upgradeRolesToRoleModel11(before);
            const added = roles.slice(before.length);
            if (added.length === 0) return result(spec);
            issues.push({
                severity: "warning",
                code: "CLIENT_ROLES_ADDED",
                path: "/spec/roles",
                message: `Added ${added.join(" and ")} so the client keeps its access: clients:manage no longer reads the audit log, and issuance:manage and presentation:manage no longer change key chains. Remove them if the client does not need them.`,
            });
            return result({ ...spec, roles });
        },
        // Every combination of earlier roles and removed empty allow-lists. A
        // spec with an empty allow-list is no result of this step.
        earlierSpecs: (spec) => {
            if (withoutEmptyAllowLists(spec).removed.length > 0) return [];
            const withEarlierRoles = Array.isArray(spec.roles)
                ? rolesBeforeRoleModel11(spec.roles as string[]).map(
                      (roles) => ({ ...spec, roles }),
                  )
                : [];
            return [spec, ...withEarlierRoles]
                .flatMap((candidate) => [
                    candidate,
                    ...specsWithEmptyAllowLists(candidate),
                ])
                .slice(1);
        },
    },
    {
        id: "client-v4-issuance-approve",
        kind: "Client",
        from: 3,
        to: 4,
        // v4 only accepts two more roles, issuance:approve (approval of
        // deferred issuance) and secrets:manage, and a secret that names a
        // secret of the tenant ({ "secretRef": … }): a v3 spec is a valid v4
        // spec.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "client-v5-kms-manage",
        kind: "Client",
        from: 4,
        to: 5,
        // v5 only accepts one more role, kms:manage (the tenant's KMS
        // provider settings), which keys:export includes: a v4 spec is a
        // valid v5 spec.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "kms-config-v2-algorithms",
        kind: "KmsConfig",
        from: 1,
        to: 2,
        // v2 only adds the optional provider fields algorithms and
        // defaultAlgorithm: a v1 spec is a valid v2 spec, whose providers keep
        // their default algorithms.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "kms-config-v3-tenants",
        kind: "KmsConfig",
        from: 2,
        to: 3,
        // v3 only adds the optional provider field tenants, which assigns a
        // provider of the global kms.json to some tenants, and credentials
        // that name a secret of the tenant ({ "secretRef": … }): a v2 spec
        // is a valid v3 spec, whose providers every tenant keeps using.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "tenant-v2-default-access-key-chain",
        kind: "Tenant",
        from: 1,
        to: 2,
        // v2 only adds the optional defaultAccessKeyChainId: a v1 spec is a
        // valid v2 spec, whose tenant keeps picking its access key chain by
        // rule.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "tenant-v3-default-key-chains",
        kind: "Tenant",
        from: 2,
        to: 3,
        // v3 keeps the tenant's default key chains in a map by usage type:
        // defaultAccessKeyChainId becomes defaultKeyChains.access.
        migrate: (spec) => {
            const { defaultAccessKeyChainId, ...rest } = spec;
            return {
                spec:
                    typeof defaultAccessKeyChainId === "string"
                        ? {
                              ...rest,
                              defaultKeyChains: {
                                  access: defaultAccessKeyChainId,
                              },
                          }
                        : rest,
            };
        },
    },
    tenantConfigV3ToV4,
    {
        id: "tenant-v5-retention",
        kind: "Tenant",
        from: 4,
        to: 5,
        // v5 only adds the optional sessionConfig fields
        // evidenceRetentionSeconds, logRetentionSeconds and
        // keepIssuanceRecords: a v4 spec is a valid v5 spec, whose tenant
        // keeps the deployment defaults for them.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "tenant-v6-status-list-publication",
        kind: "Tenant",
        from: 5,
        to: 6,
        // v6 only adds the optional statusListPublication, whose
        // secretAccessKey may name a secret of the tenant
        // ({ "secretRef": … }): a v5 spec is a valid v6 spec, whose status
        // lists stay served by EUDIPLO alone.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "webhook-endpoint-v2-events",
        kind: "WebhookEndpoint",
        from: 1,
        to: 2,
        // v2 only adds the optional `events`: a v1 spec is a valid v2 spec,
        // whose endpoint keeps receiving the events it received before.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "attribute-provider-v2-secret-ref",
        kind: "AttributeProvider",
        from: 1,
        to: 2,
        // v2 only lets the API key name a secret of the tenant
        // (`{ "secretRef": … }`): a v1 spec is a valid v2 spec.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "webhook-endpoint-v3-deferred-events",
        kind: "WebhookEndpoint",
        from: 2,
        to: 3,
        // v3 only adds the `deferred.*` events to the values `events` may
        // list, and lets the API key name a secret of the tenant
        // (`{ "secretRef": … }`): a v2 spec is a valid v3 spec.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "key-chain-v2-type",
        kind: "KeyChain",
        from: 1,
        to: 2,
        // v2 only adds the optional key chain `type`: a v1 spec is a valid v2
        // spec, imported as before.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "key-chain-v3-federation-usage",
        kind: "KeyChain",
        from: 2,
        to: 3,
        // v3 only adds the usage type `federation`: a v2 spec is a valid v3
        // spec.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "key-chain-v4-authorization-server-usage",
        kind: "KeyChain",
        from: 3,
        to: 4,
        // v4 only adds the usage type `authorizationServer`: a v3 spec is a valid v4
        // spec.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "key-chain-v5-credential-headers",
        kind: "KeyChain",
        from: 4,
        to: 5,
        // v5 only adds the optional `credentialHeaders` (`x5u`, `thumbprint`,
        // `protectedX5chain`): a v4 spec is a valid v5 spec, whose
        // credentials keep the headers they had.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "key-chain-defaults-v2-authorization-server",
        kind: "KeyChainDefaults",
        from: 1,
        to: 2,
        // v2 only adds the optional authorizationServer entry: a v1 spec is a valid
        // v2 spec, whose tenant keeps using its oldest authorization server key
        // chain.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "credential-config-v2-x509-trusted-authority",
        kind: "CredentialConfig",
        from: 1,
        to: 2,
        // v2 only adds the frameworkType `x509` to schemaMeta trusted
        // authorities, which schema metadata publishing already writes: a v1
        // spec is a valid v2 spec.
        migrate: (spec) => ({ spec }),
    },
    credentialConfigV2ToV3,
    credentialConfigV3ToV4,
    {
        id: "credential-config-v5-claim-date-format",
        kind: "CredentialConfig",
        from: 4,
        to: 5,
        // v5 only adds the optional `format` (`date`, `date-time`) on string
        // claim fields: a v4 spec is a valid v5 spec, and fields without it
        // issue as before (mDOC dates as text strings).
        migrate: (spec) => ({ spec }),
    },
    {
        id: "credential-config-v6-issuance-policy",
        kind: "CredentialConfig",
        from: 5,
        to: 6,
        // v6 only adds the optional `policyId`, a reference to an
        // IssuancePolicy: a v5 spec is a valid v6 spec, and a configuration
        // without it is issued as before.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "credential-config-v7-subject-binding",
        kind: "CredentialConfig",
        from: 6,
        to: 7,
        // v7 only adds the optional `subjectBinding` rule: a v6 spec is a
        // valid v7 spec, and configurations without it issue as before.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "credential-config-v8-approval",
        kind: "CredentialConfig",
        from: 7,
        to: 8,
        // v8 only adds the optional `approval` (deferred issuance with
        // approval): a v7 spec is a valid v8 spec whose credentials are
        // issued without approval, as before.
        migrate: (spec) => ({ spec }),
    },
    credentialConfigV8ToV9,
    {
        id: "credential-config-v10-disabled",
        kind: "CredentialConfig",
        from: 9,
        to: 10,
        // v10 only adds the optional `disabled` flag: a v9 spec is a valid v10
        // spec of an enabled configuration, as before.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "credential-config-v11-claim-sources",
        kind: "CredentialConfig",
        from: 10,
        to: 11,
        // v11 only adds the optional `claimSources` (per-claim source rules)
        // and the `authentic_source_authorization` interactive authorization
        // step: a v10 spec is a valid v11 spec whose claims come from the
        // attribute provider or the offer, as before.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "credential-config-v12-type-metadata",
        kind: "CredentialConfig",
        from: 11,
        to: 12,
        // v12 only adds optional members to hosted type metadata (`vct`
        // object): SD-JWT VC `display` and `claims`, and the TS12 `category`
        // and `transaction_data_types`. A v11 spec is a valid v12 spec whose
        // hosted document is the same as before.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "credential-config-v13-wallet-attestation-revocation",
        kind: "CredentialConfig",
        from: 12,
        to: 13,
        // v13 accepts `revokeWithWalletUnit` without
        // `config.keyAttestationsRequired`: the wallet attestation can name
        // the wallet unit too. It also adds the optional `timeGranularity`. A
        // v12 spec is a valid v13 spec with the same meaning.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "issuance-policy-v2-approval-mode",
        kind: "IssuancePolicy",
        from: 1,
        to: 2,
        // v2 lets a credential configuration name a policy with
        // `issuanceMode: deferred-with-approval`, which then needs
        // `approval`. A v1 spec is a valid v2 spec with the same meaning.
        migrate: (spec) => ({ spec }),
    },
    presentationConfigV1ToV2,
    {
        id: "presentation-config-v3-typed-claim-values",
        kind: "PresentationConfig",
        from: 2,
        to: 3,
        // v3 accepts integer and boolean DCQL claim `values` besides strings
        // and requires them to be non-empty. A v2 spec with non-empty string
        // values is a valid v3 spec; an empty `values` array fails v3
        // validation, since it could never match a disclosed claim.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "presentation-config-v4-allowed-origins",
        kind: "PresentationConfig",
        from: 3,
        to: 4,
        // v4 adds the optional allowedOrigins, and `format`,
        // `signingCertificates` and `schemeTerritories` in etsi_tl values for
        // ETSI TS 119 612 Trusted Lists: a v3 spec is a valid v4 spec, and
        // without these fields any expected_origin is accepted and every
        // etsi_tl value is a LoTE, as before.
        migrate: (spec) => ({ spec }),
    },
    presentationConfigV4ToV5,
    presentationConfigV5ToV6,
    trustListV1ToV2,
    trustListV2ToV3,
    ...schemaDomainSteps,
    {
        id: "presentation-config-v8-drop-unrequested-claims",
        kind: "PresentationConfig",
        from: 7,
        to: 8,
        // v8 only adds the optional `dropUnrequestedClaims`: a v7 spec is a
        // valid v8 spec whose results keep every presented claim, as before.
        migrate: (spec) => ({ spec }),
    },
    {
        id: "credential-config-v15-authorization-servers",
        kind: "CredentialConfig",
        from: 14,
        to: 15,
        // v15 only adds the optional `authorizationServers`: a v14 spec is a
        // valid v15 spec whose credential every authorization server of the
        // tenant may authorize, as before.
        migrate: (spec) => ({ spec }),
    },
];
export function schemaUrl(
    kind: ConfigResourceKind,
    version: number = CONFIG_FORMATS[kind].version,
): string {
    if (!Number.isSafeInteger(version) || version < 1)
        throw new Error("Invalid config version");
    const site =
        version <= (LAST_VERSION_ON_FORMER_DOMAIN[kind] ?? 0)
            ? "https://eudiplo.dev"
            : "https://eudiplo.com";
    return `${site}/schemas/v${version}/${CONFIG_FORMATS[kind].file}.schema.json`;
}
function object(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value);
}
/**
 * Why a resource of a retired kind is skipped. `source` names it, such as
 * its file or bundle path.
 */
function registrarConfigRemoved(source: string): ConfigMigrationIssue {
    return {
        severity: "warning",
        code: "REGISTRAR_CONFIG_REMOVED",
        path: "",
        message: `${source} is skipped: EUDIPLO no longer supports the registrar configuration, since its sandbox registrar integration was removed. Request access and registration certificates from the EUDI Hub instead, and delete the file.`,
    };
}

/**
 * Resource kinds EUDIPLO no longer imports, by the file name of their schema
 * URL, with the warning a skipped resource gets. Snapshots that a release
 * shipped stay published and immutable (`RegistrarConfig` v1 of 9.x);
 * versions only development builds had are removed (`RegistrarConfig` v2).
 */
const RETIRED_CONFIG_FILES: Readonly<
    Record<string, (source: string) => ConfigMigrationIssue>
> = {
    RegistrarConfigFile: registrarConfigRemoved,
};

/**
 * Files of a tenant folder that earlier versions imported and this version
 * skips, with the warning each gets.
 */
export const RETIRED_TENANT_FOLDER_FILES: readonly {
    file: string;
    issue: ConfigMigrationIssue;
}[] = [{ file: "registrar.json", issue: registrarConfigRemoved("registrar.json") }];

const RETIRED_ISSUE_CODES = new Set(["REGISTRAR_CONFIG_REMOVED"]);

/**
 * Whether a configuration folder file of this kind may hold only its `spec`
 * (a bare file). Only `kms.json` may: 10.x wrote the tenant's `kms.json` in
 * that form when its KMS settings were changed through the API or a bundle,
 * and the backend reads both forms.
 */
export function acceptsBareConfigFile(kind: ConfigResourceKind): boolean {
    return kind === "KmsConfig";
}

/**
 * The document of a bare file: its spec under the version
 * {@link bareFileVersion} gives it, with generation 1, as the import of 10.x
 * wrapped it. The caller prepares the spec, such as a key chain's `key` as
 * `keySource` or the resource ID.
 */
export function bareDocument(
    kind: ConfigResourceKind,
    spec: Record<string, unknown>,
): ConfigFile {
    return {
        $schema: schemaUrl(kind, bareFileVersion(kind, spec)),
        metadata: { generation: 1 },
        spec,
    };
}

/**
 * The error for a configuration folder file that holds only the `spec` of a
 * resource, without `$schema`. Up to 10.x the importer wrapped such a file
 * and guessed its version ({@link bareFileVersion}); from 11.0 it refuses
 * it, and `eudiplo config upgrade` writes the document instead. The caller
 * names the file.
 */
export function bareConfigFileIssue(
    kind: ConfigResourceKind,
): ConfigMigrationIssue {
    return {
        severity: "error",
        code: "BARE_CONFIG_FILE",
        path: "",
        message: `The file holds only the ${kind} content, without the document envelope ($schema, metadata, spec), which EUDIPLO 11.0 no longer reads. Run \`eudiplo config upgrade <config-folder>\` to turn such files into documents.`,
    };
}

/**
 * The warning for a document or manifest entry whose `$schema` names a
 * retired resource kind; `undefined` for every other input.
 */
export function retiredConfigIssue(
    input: unknown,
    source = "This resource",
): ConfigMigrationIssue | undefined {
    if (!object(input) || typeof input.$schema !== "string") return undefined;
    const match = SCHEMA_URL_PATTERN.exec(input.$schema);
    // The name comes from the input; only own entries count, never
    // Object.prototype members such as `constructor` or `valueOf`.
    const issue =
        match && Object.hasOwn(RETIRED_CONFIG_FILES, match[2])
            ? RETIRED_CONFIG_FILES[match[2]]
            : undefined;
    return issue?.(source);
}

/** Whether an issue reports a skipped resource of a retired kind. */
export function isRetiredConfigIssue(issue: ConfigMigrationIssue): boolean {
    return RETIRED_ISSUE_CODES.has(issue.code);
}

const SCHEMA_URL_PATTERN =
    /^https:\/\/eudiplo\.(?:com|dev)\/schemas\/v([1-9][0-9]*)\/([A-Za-z]+)\.schema\.json$/;

export function isConfigDocument(value: unknown): value is ConfigFile {
    return object(value) && "$schema" in value;
}
export function resolveConfigIdentity(input: { $schema?: unknown }): {
    kind: ConfigResourceKind;
    version: number;
} {
    if (typeof input.$schema !== "string")
        throw new Error("$schema must be a canonical EUDIPLO schema URL");
    const match = SCHEMA_URL_PATTERN.exec(input.$schema);
    const kind = CONFIG_RESOURCE_KINDS.find(
        (candidate) => CONFIG_FORMATS[candidate].file === match?.[2],
    );
    if (!match || !kind || !Number.isSafeInteger(Number(match[1])))
        throw new Error(`Unknown configuration schema: ${input.$schema}`);
    const identity = { kind, version: Number(match[1]) };
    if (identity.version > CONFIG_FORMATS[identity.kind].version)
        throw new Error(
            `${identity.kind} version ${identity.version} is newer than supported version ${CONFIG_FORMATS[identity.kind].version}`,
        );
    const canonical = schemaUrl(identity.kind, identity.version);
    if (input.$schema !== canonical)
        throw new Error(
            `Unknown configuration schema: ${input.$schema}. ${identity.kind} version ${identity.version} is ${canonical}`,
        );
    return identity;
}
export function normalizeDocument(input: unknown): ConfigDocument {
    if (!object(input))
        throw new Error("Invalid configuration document envelope");
    const { kind, version } = resolveConfigIdentity(input);
    if (
        Object.keys(input).some(
            (key) => !["$schema", "kind", "metadata", "spec"].includes(key),
        )
    )
        throw new Error("Unknown configuration envelope property");
    const metadata = input.metadata ?? {};
    if (!object(metadata) || !object(input.spec))
        throw new Error("An object spec and valid metadata are required");
    const unknownMetadataKeys = Object.keys(metadata).filter(
        (key) => !["generation", "ownership"].includes(key),
    );
    if (unknownMetadataKeys.length > 0)
        throw new Error(
            `Invalid configuration metadata: unsupported propert${unknownMetadataKeys.length === 1 ? "y" : "ies"} ${unknownMetadataKeys.join(", ")}`,
        );
    if (
        metadata.generation !== undefined &&
        (typeof metadata.generation !== "number" ||
            !Number.isSafeInteger(metadata.generation) ||
            metadata.generation < 1)
    )
        throw new Error(
            "Invalid configuration metadata: generation must be a positive integer",
        );
    if (
        metadata.ownership !== undefined &&
        !["unmanaged", "file-managed"].includes(String(metadata.ownership))
    )
        throw new Error(
            "Invalid configuration metadata: ownership must be unmanaged or file-managed",
        );
    const spec = structuredClone(input.spec);
    const canonicalMetadata = structuredClone(metadata);
    resourceId({ $schema: schemaUrl(kind, version), spec });
    if (input.kind !== undefined && input.kind !== kind)
        throw new Error("kind conflicts with $schema");
    return {
        $schema: schemaUrl(kind, version),
        kind,
        metadata: canonicalMetadata,
        spec,
    };
}
export function serializeDocument<T>(
    input: ConfigFile<T>,
): SchemaConfigFile<T> {
    const document = normalizeDocument(input);
    return {
        $schema: document.$schema!,
        ...(Object.keys(document.metadata).length
            ? { metadata: document.metadata }
            : {}),
        spec: document.spec as T,
    };
}
/**
 * The specs a document of `kind` may have had under each format version, from
 * the current one down to v1, given its current `spec`: the same spec for steps
 * that keep it, and the specs a rewriting step lists as its earlier specs.
 */
export function earlierSpecs(
    kind: ConfigResourceKind,
    spec: Record<string, unknown>,
): Array<{ version: number; specs: Record<string, unknown>[] }> {
    const result: Array<{ version: number; specs: Record<string, unknown>[] }> =
        [];
    let specs = [spec];
    for (let version = CONFIG_FORMATS[kind].version; version >= 1; version--) {
        result.push({ version, specs });
        const step = CONFIG_MIGRATIONS.find(
            (candidate) => candidate.kind === kind && candidate.to === version,
        );
        if (step?.earlierSpecs) {
            specs = specs.flatMap((current) => [
                current,
                ...step.earlierSpecs!(current),
            ]);
        }
    }
    return result;
}
export type ConfigValidator = (
    document: ConfigDocument,
) => ConfigMigrationIssue[];
export function migrateDocument(
    input: unknown,
    validate: ConfigValidator,
    migrations: readonly ConfigMigration[] = CONFIG_MIGRATIONS,
    targetVersion?: number,
): {
    document: ConfigDocument;
    migrations: string[];
    issues: ConfigMigrationIssue[];
} {
    let document = normalizeDocument(input);
    const { kind, version: sourceVersion } = resolveConfigIdentity(document);
    const target = targetVersion ?? CONFIG_FORMATS[kind].version;
    if (!Number.isSafeInteger(target) || target < sourceVersion)
        throw new Error("Config downgrades are not supported");
    const issues = validate(document);
    const applied: string[] = [];
    if (issues.some((issue) => issue.severity !== "warning"))
        return { document, migrations: applied, issues };
    for (let version = sourceVersion; version < target; version++) {
        const candidates = migrations.filter(
            (step) => step.kind === kind && step.from === version,
        );
        const step = candidates[0];
        if (candidates.length !== 1 || step.to !== version + 1)
            throw new Error(
                `No unique migration registered for ${kind} v${version} to v${version + 1}`,
            );
        const result = step.migrate(
            structuredClone(document.spec),
            structuredClone(document.metadata),
        );
        issues.push(...(result.issues ?? []));
        if (issues.some((issue) => issue.severity !== "warning")) break;
        const candidate = {
            ...document,
            spec: result.spec,
            metadata: result.metadata ?? document.metadata,
            $schema: schemaUrl(kind, step.to),
        };
        issues.push(...validate(candidate));
        if (issues.some((issue) => issue.severity !== "warning")) break;
        document = candidate;
        applied.push(step.id);
    }
    return { document, migrations: applied, issues };
}
