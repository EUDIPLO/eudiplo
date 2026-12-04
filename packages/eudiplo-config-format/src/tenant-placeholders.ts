import type { TenantVariableNamespaces } from "./secret-policy.js";

/*
 * The rules for the `${VAR}` placeholders of the files of a tenant folder,
 * shared by the backend, which applies them, and the CLI, which checks a
 * folder offline. The backend adds what only it knows: the variables that
 * configure EUDIPLO itself.
 */

/**
 * Credentials the AWS SDK and the Azure identity library read from the
 * environment for the identity of the instance, with the provider's name.
 * The global `kms.json` can name them; a file of a tenant folder never,
 * since none starts with a tenant's prefix. An `env` grant of the instance
 * covers one only by its exact name.
 */
export const CLOUD_CREDENTIAL_VARIABLES: ReadonlyMap<string, string> = new Map([
    ["AWS_ACCESS_KEY_ID", "AWS"],
    ["AWS_SECRET_ACCESS_KEY", "AWS"],
    ["AWS_SESSION_TOKEN", "AWS"],
    ["AWS_CONTAINER_AUTHORIZATION_TOKEN", "AWS"],
    ["AZURE_CLIENT_SECRET", "Azure"],
    ["AZURE_CLIENT_CERTIFICATE_PASSWORD", "Azure"],
    ["AZURE_PASSWORD", "Azure"],
]);

/**
 * The variables every file of a tenant folder may use besides the tenant's
 * own ({@link tenantVariablePrefix}). The backend declares them with
 * `placeholder: "any"` in its environment schema, and a backend test keeps
 * the two equal.
 */
export const BUILT_IN_TENANT_VARIABLES: readonly string[] = ["PUBLIC_URL"];

/**
 * The prefix of every environment variable a tenant may name. Nothing but
 * EUDIPLO uses it, so a tenant can never reach a variable that other
 * software in the same environment sets, whatever the tenant is called.
 */
export const TENANT_VARIABLE_PREFIX = "EUDIPLO_";

/**
 * Variable names, or the fixed part of a prefix, that lie inside the
 * namespace of some tenant: `EUDIPLO_`, a mapped tenant ID (letters and
 * digits in runs joined by one `_`) and `__`.
 */
const TENANT_VARIABLE_SPACE = /^EUDIPLO_[A-Z0-9]+(?:_[A-Z0-9]+)*__/;

/** A tenant ID or another part of a variable name, in its letters. */
const variablePart = (text: string) =>
    // Splitting avoids a trailing `_+$` match, which backtracks on long IDs.
    text
        .split(/[^A-Za-z0-9]+/)
        .filter(Boolean)
        .join("_")
        .toUpperCase();

/**
 * The prefix of the environment variables that belong to `tenantId`:
 * `EUDIPLO_<TENANT>__`, the tenant ID in upper case with `_` for every run
 * of other characters, and two underscores. The files of the tenant's folder
 * may name these variables as placeholders, and its secret fields as
 * references, without any grant. No tenant prefix written this way starts
 * with another's: a mapped ID has no `__`. Two IDs that differ only in `-`
 * and `_`, such as `acme-shop` and `acme_shop`, map to the same prefix;
 * EUDIPLO refuses to create the second and gives neither a namespace while
 * both exist. An ID from before the tenant ID pattern of 10.0, such as
 * `Acme`, maps the same way (`EUDIPLO_ACME__`), so it collides with `acme`.
 *
 * Undefined for an ID without a letter or digit, which names no variable.
 */
export function tenantVariablePrefix(tenantId: string): string | undefined {
    const part = variablePart(tenantId);
    return part ? `${TENANT_VARIABLE_PREFIX}${part}__` : undefined;
}

/**
 * Whether `name`, a variable name or the fixed part of a prefix, lies inside
 * the namespace of a tenant. The operator's own grants (`instance`, `bound`)
 * must not: the tenant could name them.
 */
export function inTenantVariableSpace(name: string): boolean {
    return TENANT_VARIABLE_SPACE.test(name);
}

/**
 * Whether a file of the tenant folder of `tenantId` may name `name`: a
 * built-in variable, or one of the tenant's own. `prefix` is the tenant's
 * prefix as the instance grants it, undefined when it grants none (see
 * {@link tenantVariablePrefix}).
 */
export function tenantVariableAllowed(
    name: string,
    prefix: string | undefined,
): boolean {
    return (
        BUILT_IN_TENANT_VARIABLES.includes(name) ||
        (prefix !== undefined &&
            name.startsWith(prefix) &&
            !isTenantKeyVariable(name, prefix))
    );
}

/**
 * The part of a tenant's variables kept to the private keys of its key
 * chains, `EUDIPLO_<TENANT>__KEY_…`: only a key chain's `d` may name them, as
 * a secret reference, never a `${VAR}` placeholder that would copy the key
 * into another value.
 */
export const TENANT_KEY_VARIABLE = "KEY_";

/**
 * Whether `name` is one of the tenant's variables kept to private keys
 * ({@link TENANT_KEY_VARIABLE}). `prefix` is the tenant's prefix as the
 * instance grants it, undefined when it grants none.
 */
export function isTenantKeyVariable(
    name: string,
    prefix: string | undefined,
): boolean {
    return (
        prefix !== undefined && name.startsWith(`${prefix}${TENANT_KEY_VARIABLE}`)
    );
}

/**
 * Why a file of the tenant folder of `tenantId` may not name `${name}`.
 */
export function tenantVariableRefusal(
    name: string,
    tenantId: string,
    prefix: string | undefined,
): string {
    const builtIn = BUILT_IN_TENANT_VARIABLES.join(", ");
    if (isTenantKeyVariable(name, prefix))
        return `\${${name}} is a private key of tenant '${tenantId}': only a key chain's keySource.jwk.d or keySource.activeJwk.d may name it, as a secret reference, since a placeholder in another field would copy the key into its value`;
    if (prefix === undefined)
        return `\${${name}} is not available to tenant '${tenantId}', which has no variables of its own (another tenant's ID maps to the same prefix, or its ID has no letter or digit); its files may name only ${builtIn}`;
    return `\${${name}} is not available to tenant '${tenantId}': its files may name only ${builtIn} and the variables starting with ${prefix}. Rename the variable, for example to ${prefix}${name}`;
}

/**
 * The prefix of the environment variables that exports of `tenantId` name
 * for their secrets: {@link tenantVariablePrefix}.
 */
export function exportedSecretPrefix(tenantId: string): string {
    return `${TENANT_VARIABLE_PREFIX}${variablePart(tenantId)}__`;
}

/**
 * The environment variable an export of `tenantId` names for the secret at
 * `path` of a resource: `EUDIPLO_<TENANT>__<KIND>_<ID>_<PATH>`, for example
 * `EUDIPLO_ACME__WEBHOOKENDPOINT_CRM_AUTH_CONFIG_VALUE`. The export writes it as
 * the secret reference `${env:<variable>}`.
 */
export function exportedSecretVariable(
    tenantId: string,
    kind: string,
    id: string,
    path: string,
): string {
    return `${exportedSecretPrefix(tenantId)}${variablePart(`${kind}_${id}_${path}`)}`;
}

/**
 * The variables of each known tenant: those starting with its prefix
 * ({@link tenantVariablePrefix}). Two tenant IDs that map to the same
 * prefix, such as `acme-shop` and `acme_shop`, get none while both are
 * known, so that neither can name the other's variables. The backend keeps
 * one of the tenants it stores; the CLI one of the tenant folders it checks.
 */
export class TenantVariableNamespaceRegistry
    implements TenantVariableNamespaces
{
    /** Tenant IDs by prefix. */
    private readonly byPrefix = new Map<string, Set<string>>();

    /** Replaces the known tenants. */
    load(tenantIds: Iterable<string>): this {
        this.byPrefix.clear();
        for (const id of tenantIds) this.add(id);
        return this;
    }

    add(tenantId: string): void {
        const prefix = tenantVariablePrefix(tenantId);
        if (prefix === undefined) return;
        const ids = this.byPrefix.get(prefix) ?? new Set<string>();
        ids.add(tenantId);
        this.byPrefix.set(prefix, ids);
    }

    remove(tenantId: string): void {
        const prefix = tenantVariablePrefix(tenantId);
        if (prefix === undefined) return;
        const ids = this.byPrefix.get(prefix);
        ids?.delete(tenantId);
        if (ids?.size === 0) this.byPrefix.delete(prefix);
    }

    /** Another known tenant whose ID maps to the same prefix as `tenantId`. */
    sharingPrefix(tenantId: string): string | undefined {
        const prefix = tenantVariablePrefix(tenantId);
        if (prefix === undefined) return undefined;
        return [...(this.byPrefix.get(prefix) ?? [])].find(
            (id) => id !== tenantId,
        );
    }

    prefix(tenantId: string): string | undefined {
        if (this.sharingPrefix(tenantId) !== undefined) return undefined;
        return tenantVariablePrefix(tenantId);
    }
}
