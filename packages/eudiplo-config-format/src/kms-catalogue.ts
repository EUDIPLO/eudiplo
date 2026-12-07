/**
 * Rules for `tenants` of a KMS provider, which only the global `kms.json`
 * (`<CONFIG_FOLDER>/kms.json`, the operator's KMS catalogue) may set. The
 * backend checks them with its schema and when it loads a tenant file, the
 * CLI when it validates a configuration folder.
 */

import { TENANT_ID_PATTERN } from "./config-format.js";
import { kmsSecretRefCredentials } from "./secret-fields.js";

/** Provider ID the backend uses as default when `defaultProvider` is unset. */
export const KMS_IMPLICIT_DEFAULT_PROVIDER = "db";

/** A problem found by {@link kmsCatalogueIssues} or {@link kmsTenantFileTenantsIssues}. */
export interface KmsCatalogueIssue {
    /** Keys and indexes from the root of the spec. */
    path: (string | number)[];
    message: string;
}

interface ProviderLike {
    id?: unknown;
    type?: unknown;
    tenants?: unknown;
}

function providersOf(spec: unknown): ProviderLike[] {
    const providers = (spec as { providers?: unknown } | null)?.providers;
    return Array.isArray(providers)
        ? providers.map((provider) =>
              provider && typeof provider === "object"
                  ? (provider as ProviderLike)
                  : {},
          )
        : [];
}

/**
 * What a global `kms.json` may not do with `tenants`: it must be a non-empty
 * list of tenant IDs (as the backend's schema also requires), a `db` provider,
 * whose keys are stored with their key chain, cannot be limited to tenants,
 * and the default provider (`defaultProvider`, else `db`) must be usable by
 * every tenant, since a tenant without a default of its own gets it.
 */
export function kmsCatalogueIssues(spec: unknown): KmsCatalogueIssue[] {
    const issues: KmsCatalogueIssue[] = [];
    const providers = providersOf(spec);
    for (const [index, provider] of providers.entries()) {
        const { tenants } = provider;
        if (
            tenants !== undefined &&
            (!Array.isArray(tenants) ||
                tenants.length === 0 ||
                tenants.some(
                    (tenantId) =>
                        typeof tenantId !== "string" ||
                        !TENANT_ID_PATTERN.test(tenantId),
                ))
        ) {
            issues.push({
                path: ["providers", index, "tenants"],
                message: `providers[${index}] ('${String(provider.id)}').tenants must be a non-empty list of tenant IDs (lowercase letters, digits, '-' and '_', starting with a letter or digit, at most 63 characters)`,
            });
        }
        if (tenants !== undefined && provider.type === "db") {
            issues.push({
                path: ["providers", index, "tenants"],
                message: `providers[${index}] ('${String(provider.id)}') is a db provider and takes no tenants: its keys are stored with their key chain, so every tenant may use it`,
            });
        }
    }
    const configured = (spec as { defaultProvider?: unknown } | null)
        ?.defaultProvider;
    const defaultId =
        typeof configured === "string" && configured !== ""
            ? configured
            : KMS_IMPLICIT_DEFAULT_PROVIDER;
    const index = providers.findIndex((provider) => provider.id === defaultId);
    const provider = providers[index];
    if (provider?.tenants !== undefined && provider.type !== "db") {
        issues.push({
            path: ["providers", index, "tenants"],
            message: `providers[${index}] ('${defaultId}') is the default provider${configured ? "" : " (defaultProvider is not set)"} and must be usable by every tenant: remove its tenants or set defaultProvider to a provider without tenants`,
        });
    }
    return issues;
}

/**
 * `tenants` in a tenant `kms.json` (or a `KmsConfig` document of a tenant
 * folder or bundle): only the operator's catalogue assigns providers.
 */
export function kmsTenantFileTenantsIssues(spec: unknown): KmsCatalogueIssue[] {
    return providersOf(spec).flatMap((provider, index) =>
        provider.tenants === undefined
            ? []
            : [
                  {
                      path: ["providers", index, "tenants"],
                      message: `providers[${index}] ('${String(provider.id)}').tenants is a setting of the global kms.json, the operator's KMS catalogue: a tenant kms.json cannot assign providers to tenants`,
                  },
              ],
    );
}

/**
 * Whether the tenant may use a provider of the global `kms.json`: it lists
 * no `tenants`, or lists this tenant.
 */
export function kmsProviderAssignedTo(
    provider: { tenants?: readonly string[] },
    tenantId: string,
): boolean {
    return provider.tenants === undefined || provider.tenants.includes(tenantId);
}

/** Why a provider uses something of the backend's own host or cloud account. */
export interface KmsHostBoundSetting {
    /** Keys from the provider to the setting. */
    path: string[];
    /** Why, without the provider's position; ends with what to do. */
    reason: string;
}

const CATALOGUE_ONLY =
    "which only a provider of the global kms.json, the operator's KMS catalogue, may do. The operator adds such a provider there and lists the tenants that may use it in its tenants";

/**
 * The setting that makes `provider` use something of the backend's own host
 * or cloud account, or undefined: a `pkcs11` provider (its `library` is
 * loaded as native code), an `http` provider with mTLS authentication (its
 * `certFile`, `keyFile` and `caFile` are read from the host), or an `aws-kms`
 * provider without both `accessKeyId` and `secretAccessKey` (the AWS SDK then
 * signs with the identity of the backend's environment). Only the global
 * `kms.json` may hold such a provider; the backend refuses it in a tenant's
 * configuration and the CLI reports it in a tenant `kms.json`.
 */
export function kmsHostBoundSetting(
    provider: unknown,
): KmsHostBoundSetting | undefined {
    if (!provider || typeof provider !== "object") return undefined;
    const p = provider as {
        type?: unknown;
        auth?: { type?: unknown } | null;
        accessKeyId?: unknown;
        secretAccessKey?: unknown;
    };
    if (p.type === "pkcs11") {
        return {
            path: ["type"],
            reason: `is a pkcs11 provider: the backend loads its library from its own host as native code, ${CATALOGUE_ONLY}`,
        };
    }
    if (p.type === "http" && p.auth?.type === "mtls") {
        return {
            path: ["auth", "type"],
            reason: `uses mTLS authentication: the backend reads its certFile, keyFile and caFile from its own host, ${CATALOGUE_ONLY}. A provider of a tenant can use bearer or oauth2-client-credentials authentication instead`,
        };
    }
    if (p.type === "aws-kms" && !(p.accessKeyId && p.secretAccessKey)) {
        const partial = Boolean(p.accessKeyId || p.secretAccessKey);
        return {
            path: [p.accessKeyId ? "secretAccessKey" : "accessKeyId"],
            reason: `needs accessKeyId and secretAccessKey${partial ? " (only one of them is set)" : ""}: without them the backend calls AWS KMS with the AWS identity of its own environment, ${CATALOGUE_ONLY}`,
        };
    }
    return undefined;
}

/**
 * The message for a provider of a tenant configuration that holds a
 * host-bound setting ({@link kmsHostBoundSetting}).
 */
export function kmsHostBoundMessage(
    index: number,
    providerId: unknown,
    setting: KmsHostBoundSetting,
): string {
    return `providers[${index}] ('${String(providerId)}') ${setting.reason}`;
}

/**
 * The providers of a tenant `kms.json` (or a `KmsConfig` document of a
 * tenant folder or bundle) that use something of the backend's own host or
 * cloud account ({@link kmsHostBoundSetting}).
 */
export function kmsTenantFileHostBoundIssues(
    spec: unknown,
): KmsCatalogueIssue[] {
    const providers = (spec as { providers?: unknown } | null)?.providers;
    if (!Array.isArray(providers)) return [];
    return providers.flatMap((provider: unknown, index) => {
        const setting = kmsHostBoundSetting(provider);
        if (!setting) return [];
        const id = (provider as { id?: unknown }).id;
        return [
            {
                path: ["providers", index, ...setting.path],
                message: kmsHostBoundMessage(index, id, setting),
            },
        ];
    });
}

/**
 * Credentials of the global `kms.json` that name a secret of a tenant
 * (`{ "secretRef": … }`): the instance's providers have no tenant whose
 * secrets they could name. Not part of {@link kmsCatalogueIssues}, which the
 * backend's schema applies to every KMS configuration.
 */
export function kmsInstanceSecretRefIssues(spec: unknown): KmsCatalogueIssue[] {
    return providersOf(spec).flatMap((provider, index) =>
        kmsSecretRefCredentials(provider).map(({ path, secretRef }) => ({
            path: ["providers", index, ...path],
            message: `providers[${index}] ('${String(provider.id)}').${path.join(".")} names the secret '${secretRef}' of a tenant, which only a tenant's own KMS provider can do: the global kms.json belongs to the instance. Write the value, or a secret reference such as \${env:NAME}`,
        })),
    );
}
