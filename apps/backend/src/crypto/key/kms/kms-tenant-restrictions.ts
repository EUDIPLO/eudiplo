import { isDeepStrictEqual } from "node:util";
import {
    kmsHostBoundSetting,
    kmsTenantFileHostBoundIssues,
    kmsTenantFileTenantsIssues,
} from "@eudiplo/config-format/kms-catalogue.js";
import type { ValidationIssue } from "../../../shared/common/zod/zod-schema.util.js";
import type {
    KmsConfig,
    KmsProviderConfig,
} from "../schemas/kms-config.schema.js";
import {
    kmsPathLeavesBaseUrl,
    kmsRequestPathFields,
} from "./kms-request-path.js";

/** Code of the issue for a host-bound setting in a tenant configuration. */
const KMS_HOST_BOUND_SETTING = "host_bound_setting";

/**
 * The issues for the providers of a tenant configuration that use something
 * of the backend's own host or cloud account: a `pkcs11` provider, mTLS
 * authentication of an `http` provider, an `aws-kms` provider without
 * `accessKeyId` and `secretAccessKey` (kmsHostBoundSetting). Only the global
 * `kms.json`, the operator's catalogue, may hold such a provider, assigned to
 * tenants with `tenants`; no writer of a tenant configuration, also not the
 * operator through a tenant folder, can give one to a tenant.
 *
 * A provider the stored configuration (`stored`) holds unchanged, with the
 * same `id`, is not reported: it was stored before 11.0 or imported from a
 * 10.x `kms.json`, cannot be used (KmsConfigService blocks it), and a request
 * that keeps it, sent back as GET returned it, changes nothing. Removing it
 * is how the operator moves it into the catalogue.
 *
 * @param config the configuration to write, credentials restored
 * @param stored the stored configuration, placeholders unresolved
 */
export function hostBoundProviderIssues(
    config: unknown,
    stored?: Pick<KmsConfig, "providers"> | null,
): ValidationIssue[] {
    const providers = (config as { providers?: unknown[] } | null)?.providers;
    const storedProviders = new Map(
        (stored?.providers ?? []).map((provider) => [provider.id, provider]),
    );
    // The CLI reports the same issues for a tenant kms.json.
    return kmsTenantFileHostBoundIssues(config)
        .filter(({ path }) => {
            const provider = providers?.[path[1] as number];
            const kept = storedProviders.get(
                (provider as { id?: string }).id as string,
            );
            return !(kept && isDeepStrictEqual(kept, provider));
        })
        .map((issue) => ({ ...issue, code: KMS_HOST_BOUND_SETTING }));
}

/**
 * Why the tenant's own provider cannot be used: it holds a host-bound
 * setting (hostBoundProviderIssues), which a tenant provider may hold only
 * as it was stored before 11.0 or imported from a 10.x `kms.json`. The
 * message is for the tenant and the operator, and names what the operator
 * does: it holds no value of the provider.
 */
export function kmsHostBoundProviderMessage(
    provider: KmsProviderConfig,
    tenantId: string,
): string | undefined {
    const setting = kmsHostBoundSetting(provider);
    if (!setting) return undefined;
    return `KMS provider '${provider.id}' of tenant '${tenantId}' ${setting.reason}. Since EUDIPLO 11.0 a tenant's own provider cannot do this, so the keys of the tenant's key chains on it cannot be used. To use them again, the operator adds a provider with the same id '${provider.id}' to the global kms.json, lists only '${tenantId}' in its tenants, and then removes the provider from the tenant's KMS configuration (DELETE or PUT /api/key-chain/providers/config, or the tenant's kms.json); the key chains keep their keys.`;
}

/**
 * Matches a value that holds a `${VAR}` or `${VAR:default}` placeholder.
 * `kms.json` does not resolve the second form, but the import of a tenant
 * folder does.
 */
export const HOLDS_ENV_PLACEHOLDER = /\$\{[A-Z0-9_]+[:}]/;

/** Matches a value that holds a secret reference such as `${vault:…}`. */
const HOLDS_SECRET_REFERENCE = /\$\{[a-z][a-z0-9-]*:/;

/**
 * Whether the tenant's own `kms.json` (`config`) gives the tenant a provider
 * with this ID that only it can act as: the file defines the provider and
 * holds its credentials. A provider of the global file is shared by the
 * tenants it is assigned to. So is a provider of a tenant file that acts
 * with something of the instance: a value of a `${VAR}` placeholder, or a
 * secret reference, which may name an operator secret that other tenants
 * are granted too. A provider with a host-bound setting (kmsHostBoundSetting)
 * is not the tenant's own either: a tenant configuration can hold one only
 * as stored before 11.0, where it cannot be used, and the tenant's key
 * chains on it are meant to move to a catalogue provider of the same `id`.
 *
 * What a tenant does with its own provider concerns its own keys only. On a
 * shared provider, a key name or key ID chosen by the tenant can be a key of
 * another tenant.
 *
 * @param config the tenant file as stored, placeholders unresolved
 */
export function tenantOwnsKmsProvider(
    config: Pick<KmsConfig, "providers"> | null | undefined,
    providerId: string,
): boolean {
    const provider = (config?.providers ?? []).find(
        (candidate) => candidate.id === providerId,
    );
    if (!provider) return false;
    if (kmsHostBoundSetting(provider)) return false;
    const text = JSON.stringify(provider);
    return (
        !HOLDS_ENV_PLACEHOLDER.test(text) && !HOLDS_SECRET_REFERENCE.test(text)
    );
}

/**
 * Whether a provider of the global `kms.json` is assigned to `tenantId`
 * alone. Only such a provider can take over key chains of a provider of the
 * tenant's own: on one that other tenants use too, a key name the tenant
 * chose could be another tenant's key.
 */
export function kmsProviderAssignedOnlyTo(
    provider: { tenants?: readonly string[] } | undefined,
    tenantId: string,
): boolean {
    return provider?.tenants?.length === 1 && provider.tenants[0] === tenantId;
}

/**
 * Whether providers of this type have one key for all their key chains. A
 * `csc` provider creates no key: every key chain gets its credential, the
 * configured one or the first the service lists, whatever key name was asked
 * for. Providers of the other types create a key per key chain.
 *
 * By type and not an adapter capability: the startup report reads it from
 * the configuration, without building an adapter and its credentials.
 */
export function kmsProviderHoldsOneKey(type: string): boolean {
    return type === "csc";
}

/** Codes of the issues {@link findTenantKmsRestrictionIssues} reports. */
export const KMS_TENANT_RESTRICTION_CODES: readonly string[] = [
    KMS_HOST_BOUND_SETTING,
    "refused_request_path",
    "refused_outbound_url",
    "refused_catalogue_setting",
];

/**
 * The settings of a provider that name a server the backend sends requests
 * and the provider's credentials to, as paths relative to the provider.
 */
export function kmsServerUrlFields(provider: KmsProviderConfig): string[] {
    if (provider.type === "vault") return ["vaultUrl"];
    if (provider.type === "http") {
        return provider.auth?.type === "oauth2-client-credentials"
            ? ["baseUrl", "auth.tokenUrl"]
            : ["baseUrl"];
    }
    if (provider.type === "csc") return ["baseUrl", "tokenUrl"];
    return [];
}

/** The value at `path` (keys and indexes) of `node`, or undefined. */
function valueAtPath(
    node: unknown,
    path: ReadonlyArray<string | number>,
): unknown {
    return path.reduce<unknown>(
        (current, key) =>
            current && typeof current === "object"
                ? (current as Record<string | number, unknown>)[key]
                : undefined,
        node,
    );
}

function valueAt(node: unknown, path: string): unknown {
    return valueAtPath(node, path.split("."));
}

/**
 * What a tenant `kms.json` may not hold although the global file may, apart
 * from host-bound settings (hostBoundProviderIssues), which KmsConfigService
 * blocks per provider. The tenant's administrators can write the
 * configuration through the API:
 *
 * - A server ({@link kmsServerUrlFields}) must pass the outbound URL policy
 *   of the instance, like every other address a tenant chooses. Otherwise a
 *   tenant could name a KMS service of the operator's network that does not
 *   authenticate the backend, as a provider of its own, and use every key it
 *   holds.
 * - `tenants` assigns a provider of the global file, the operator's KMS
 *   catalogue, to tenants; a tenant file cannot assign providers.
 *
 * It also reports a path setting that leaves the provider's `baseUrl`
 * ({@link kmsPathLeavesBaseUrl}). The adapters refuse that for every file;
 * reported here, the API answers 400 before anything is stored.
 *
 * @param config the configuration with its placeholders resolved
 * @param refusedUrl why the outbound URL policy of the instance refuses a
 * URL, or undefined (OutboundUrlPolicyService.refusedUrl)
 */
export function findTenantKmsRestrictionIssues(
    config: KmsConfig,
    refusedUrl: (url: string) => string | undefined,
): ValidationIssue[] {
    const issues: ValidationIssue[] = kmsTenantFileTenantsIssues(config).map(
        (issue) => ({ ...issue, code: "refused_catalogue_setting" }),
    );
    for (const [index, provider] of config.providers.entries()) {
        for (const field of kmsServerUrlFields(provider)) {
            const url = valueAt(provider, field);
            if (typeof url !== "string") continue;
            const reason = refusedUrl(url);
            if (reason !== undefined) {
                issues.push({
                    path: ["providers", index, ...field.split(".")],
                    message: `providers[${index}] ('${provider.id}').${field} is refused by the outbound URL policy (${reason}), which applies to the providers of a tenant kms.json`,
                    code: "refused_outbound_url",
                });
            }
        }
        for (const field of kmsRequestPathFields(provider)) {
            const path = valueAt(provider, field);
            const baseUrl = valueAt(provider, "baseUrl");
            if (
                typeof path === "string" &&
                typeof baseUrl === "string" &&
                kmsPathLeavesBaseUrl(baseUrl, path)
            ) {
                issues.push({
                    path: ["providers", index, field],
                    message: `providers[${index}] ('${provider.id}').${field} must be a path on the server of baseUrl`,
                    code: "refused_request_path",
                });
            }
        }
    }
    return issues;
}

/**
 * Why the keys of a key chain on a provider of the global `kms.json` that is
 * not assigned to its tenant cannot be used.
 */
export function kmsProviderNotAssignedMessage(
    providerId: string,
    tenantId: string,
): string {
    return `KMS provider '${providerId}' of the global kms.json is not assigned to tenant '${tenantId}': its tenants do not list the tenant, so the keys of the tenant's key chains on it cannot be used. The operator adds the tenant to the provider's tenants to use them again.`;
}
