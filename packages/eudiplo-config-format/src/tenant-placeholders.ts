/*
 * The rules for the `${VAR}` placeholders of the files of a tenant folder,
 * shared by the backend, which applies them, and the CLI, which checks a
 * folder offline. The backend adds what only it knows: the variables that
 * configure EUDIPLO itself.
 */

/**
 * Credentials the AWS SDK and the Azure identity library read from the
 * environment for the identity of the instance, with the provider's name.
 * The global `kms.json` can name them; a file of a tenant folder only when
 * the secret policy's `templates.tenant` lists one by its exact name, as a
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
 * The variables every file of a tenant folder may use without an entry in
 * `templates.tenant`. The backend declares them with `placeholder: "any"`
 * in its environment schema, and a backend test keeps the two equal.
 */
export const BUILT_IN_TENANT_VARIABLES: readonly string[] = ["PUBLIC_URL"];

/** An entry of `templates.tenant`: a variable name, or a prefix ending in `*`. */
export const TEMPLATE_PATTERN = /^[A-Z0-9_]+\*?$|^\*$/;

/**
 * Whether the secret policy's `templates.tenant` (`patterns`) lets a file
 * of a tenant folder use `name`. A prefix never covers a cloud credential
 * of the instance, which only its exact name grants.
 */
export function templateAllowed(
    name: string,
    patterns: readonly string[],
): boolean {
    return patterns.some((pattern) =>
        pattern.endsWith("*")
            ? name.startsWith(pattern.slice(0, -1)) &&
              !CLOUD_CREDENTIAL_VARIABLES.has(name)
            : name === pattern,
    );
}

/**
 * Why a file of a tenant folder may not use `${name}`, for a variable that
 * is no setting of EUDIPLO, neither built in nor listed. It names the two
 * ways out: a typed secret reference for a secret, `templates.tenant` for a
 * value the operator approves.
 */
export function tenantVariableRefusal(name: string): string {
    const provider = CLOUD_CREDENTIAL_VARIABLES.get(name);
    const what = provider
        ? `holds the ${provider} credentials of the instance`
        : "is not available to tenants";
    const listed = provider ? `${name} by its exact name` : name;
    return `\${${name}} ${what}, so a file of a tenant folder cannot use it as a placeholder. For a secret, write a secret reference such as \${env:${name}} or \${vault:…} in a secret field, which the secret policy grants; for a value the operator approves, list ${listed} in templates.tenant of the secret policy`;
}

/** A tenant ID or another part of a variable name, in its letters. */
const variablePart = (text: string) =>
    // Splitting avoids a trailing `_+$` match, which backtracks on long IDs.
    text
        .split(/[^A-Za-z0-9]+/)
        .filter(Boolean)
        .join("_")
        .toUpperCase();

/**
 * The prefix of the environment variables that exports of `tenantId` name
 * for their secrets, `<TENANT>__`: the tenant ID in upper case, with `_` for
 * every other character, and two underscores. An `env` grant of
 * `<TENANT>__*` to that tenant in the secret policy covers them, and no
 * other tenant's: no tenant prefix written this way starts with another's,
 * unless the IDs differ only in case or in `-` and `_`, which the policy
 * then refuses as overlapping namespaces.
 */
export function exportedSecretPrefix(tenantId: string): string {
    return `${variablePart(tenantId)}__`;
}

/**
 * The environment variable an export of `tenantId` names for the secret at
 * `path` of a resource: `<TENANT>__<KIND>_<ID>_<PATH>`, for example
 * `ACME__WEBHOOKENDPOINT_CRM_AUTH_CONFIG_VALUE`. The export writes it as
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
