import {
    type PlaceholderScope,
    settingRefusal,
} from "@eudiplo/config-format/secret-sources.js";
import {
    CLOUD_CREDENTIAL_VARIABLES,
    tenantVariableAllowed,
    tenantVariableRefusal,
} from "@eudiplo/config-format/tenant-placeholders.js";
import type Joi from "joi";
import { VALIDATION_SCHEMA } from "./combined.schema.js";

// Shared with the CLI, which checks tenant folders offline.
export { CLOUD_CREDENTIAL_VARIABLES };

/**
 * Where a configuration file with `${VAR}` placeholders lives:
 *
 * - `global`: written by the operator for the whole instance (the global
 *   `kms.json`).
 * - `tenant`: a file of a tenant's configuration folder.
 * - `tenant-kms`: the tenant's `kms.json`, the one tenant file the API
 *   writes. Its placeholders follow the rule of every tenant file; it only
 *   has no `${VAR:default}` form and no escaped form.
 */
export type ConfigFileScope = "global" | "tenant" | "tenant-kms";

/**
 * Which configuration files may name a variable EUDIPLO declares; shared
 * with the CLI.
 */
export type { PlaceholderScope };

const PLACEHOLDER_SCOPES: readonly PlaceholderScope[] = [
    "none",
    "global",
    "any",
];

/** The placeholder scope of every variable `schema` declares. */
export function declaredPlaceholderScopes(
    schema: Joi.ObjectSchema,
): Map<string, PlaceholderScope> {
    const keys: Record<string, { metas?: Record<string, unknown>[] }> =
        (schema.describe() as any).keys ?? {};
    return new Map(
        Object.entries(keys).map(([name, description]) => {
            const scope = Object.assign(
                {},
                ...(description.metas ?? []),
            ).placeholder;
            if (scope !== undefined && !PLACEHOLDER_SCOPES.includes(scope)) {
                throw new Error(
                    `${name}: unknown placeholder scope '${String(scope)}'`,
                );
            }
            return [name, (scope as PlaceholderScope) ?? "none"];
        }),
    );
}

let declared: Map<string, PlaceholderScope> | undefined;

/** The placeholder scope of every variable EUDIPLO declares. */
export function declaredScopes(): ReadonlyMap<string, PlaceholderScope> {
    declared ??= declaredPlaceholderScopes(VALIDATION_SCHEMA);
    return declared;
}

/**
 * The variables EUDIPLO itself lets every file of a tenant folder use
 * besides the tenant's own, `EUDIPLO_<TENANT>__…`: those its schema declares with
 * `placeholder: "any"` (`PUBLIC_URL`).
 */
export function builtInTenantVariables(): string[] {
    return [...declaredScopes()]
        .filter(([, scope]) => scope === "any")
        .map(([name]) => name)
        .sort((a, b) => a.localeCompare(b));
}

/** The tenant whose folder holds a file, with the prefix of its variables. */
export interface TenantVariables {
    id: string;
    /** `EUDIPLO_<TENANT>__`, or undefined when the tenant has none. */
    prefix: string | undefined;
}

/**
 * Why a file of `scope` may not use the environment variable `name` as a
 * `${NAME}` placeholder, or undefined when it may.
 *
 * Variables EUDIPLO declares follow their {@link PlaceholderScope}. Global
 * files may use every other variable: they are the operator's. A file of a
 * tenant folder, its `kms.json` included, may use only the variables
 * {@link builtInTenantVariables} names and those of its tenant's prefix,
 * `EUDIPLO_<TENANT>__` (`tenant`). Without `tenant` it may use only the
 * built-in ones.
 */
export function refusedConfigVariable(
    name: string,
    scope: ConfigFileScope,
    tenant?: TenantVariables,
): string | undefined {
    const declaredScope = declaredScopes().get(name);
    if (declaredScope === "any") return undefined;
    const setting = settingRefusal(declaredScope, scope === "global");
    if (setting === "never") {
        return `\${${name}} names a setting of EUDIPLO itself, which no configuration file can use`;
    }
    if (setting === "instance-only") {
        return `\${${name}} names a setting of EUDIPLO itself, which only the global kms.json can use`;
    }
    if (declaredScope !== undefined || scope === "global") return undefined;
    if (tenantVariableAllowed(name, tenant?.prefix)) return undefined;
    return tenantVariableRefusal(
        name,
        tenant?.id ?? "(unknown)",
        tenant?.prefix,
    );
}
