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
