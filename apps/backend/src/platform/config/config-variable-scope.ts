import type Joi from "joi";
import { VALIDATION_SCHEMA } from "./combined.schema.js";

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
 * Which configuration files may name a variable EUDIPLO declares, set as
 * `.meta({ placeholder })` in its validation schema:
 *
 * - `none` (default): no file. The variable configures EUDIPLO itself.
 * - `global`: global files only.
 * - `any`: every file, also those of tenant folders.
 */
export type PlaceholderScope = "none" | "global" | "any";

const PLACEHOLDER_SCOPES: readonly PlaceholderScope[] = [
    "none",
    "global",
    "any",
];

/**
 * Credentials the AWS SDK and the Azure identity library read from the
 * environment for the identity of the instance, with the provider's name.
 * EUDIPLO declares none of them, so the schema does not refuse them. The
 * global `kms.json` can name them; a file of a tenant folder only when the
 * secret policy's `templates.tenant` lists one by its exact name, as a
 * prefix never covers them.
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
 * Whether the secret policy's `templates.tenant` lets a file of a tenant
 * folder use `name`. A prefix never covers a cloud credential of the
 * instance, which only its exact name grants.
 */
function templateAllowed(name: string, patterns: readonly string[]): boolean {
    return patterns.some((pattern) =>
        pattern.endsWith("*")
            ? name.startsWith(pattern.slice(0, -1)) &&
              !CLOUD_CREDENTIAL_VARIABLES.has(name)
            : name === pattern,
    );
}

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
 * without an entry in `templates.tenant`: those its schema declares with
 * `placeholder: "any"` (`PUBLIC_URL`).
 */
export function builtInTenantVariables(): string[] {
    return [...declaredScopes()]
        .filter(([, scope]) => scope === "any")
        .map(([name]) => name)
        .sort();
}

/**
 * Who may not name a setting of EUDIPLO declared with `scope`: everyone
 * (`never`), everyone but the operator's instance-wide files
 * (`instance-only`), or nobody (undefined, also for a variable EUDIPLO does
 * not declare). `${VAR}` placeholders and `${env:…}` references both follow
 * it.
 */
export function settingRefusal(
    scope: PlaceholderScope | undefined,
    forInstance: boolean,
): "never" | "instance-only" | undefined {
    if (scope === "none") return "never";
    if (scope === "global" && !forInstance) return "instance-only";
    return undefined;
}

/**
 * Why a file of `scope` may not use the environment variable `name` as a
 * `${NAME}` placeholder, or undefined when it may.
 *
 * Variables EUDIPLO declares follow their {@link PlaceholderScope}. Global
 * files may use every other variable: they are the operator's. A file of a
 * tenant folder, its `kms.json` included, may use only the variables
 * {@link builtInTenantVariables} names and those the operator lists in
 * `templates.tenant` of the secret policy (`tenantTemplates`). A secret
 * belongs in a typed secret reference (`${env:…}`, `${vault:…}`), which the
 * secret policy grants instead.
 */
export function refusedConfigVariable(
    name: string,
    scope: ConfigFileScope,
    tenantTemplates: readonly string[] = [],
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
    if (templateAllowed(name, tenantTemplates)) return undefined;
    return tenantVariableRefusal(name);
}

/**
 * The refusal of `${name}` in a file of a tenant folder, with the two ways
 * out: a typed secret reference for a secret, `templates.tenant` for a value
 * the operator approves.
 */
function tenantVariableRefusal(name: string): string {
    const provider = CLOUD_CREDENTIAL_VARIABLES.get(name);
    const what = provider
        ? `holds the ${provider} credentials of the instance`
        : "is not available to tenants";
    const listed = provider ? `${name} by its exact name` : name;
    return `\${${name}} ${what}, so a file of a tenant folder cannot use it as a placeholder. For a secret, write a secret reference such as \${env:${name}} or \${vault:…} in a secret field, which the secret policy grants; for a value the operator approves, list ${listed} in templates.tenant of the secret policy`;
}
