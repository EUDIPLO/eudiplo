// From the package, not from config-variable-scope.ts: that reads the combined
// schema, which uses this file. A test keeps the list equal to the schema's.
import { BUILT_IN_TENANT_VARIABLES } from "@eudiplo/config-format/tenant-placeholders.js";

/**
 * Settings that were removed, with what replaces them. A deployment that
 * still sets one to a value refuses to start, so that what it granted does
 * not silently stop working, or come back unnoticed. An empty value is
 * accepted: it granted nothing.
 *
 * Removed `SKIP_*` flags have their own list in skip-validation.schema.ts,
 * as only their value `true` matters.
 */
const REMOVED_SETTINGS: Record<string, string> = {
    KMS_TENANT_VARIABLES: `KMS_TENANT_VARIABLES is no setting of EUDIPLO 11.0; it existed only in development builds before the release. A tenant kms.json follows the rule of every file of a tenant folder: its \${VAR} placeholders may name only ${BUILT_IN_TENANT_VARIABLES.join(", ")} and the variables templates.tenant of the secret policy (SECRET_POLICY_FILE) lists. Write a credential as a secret reference such as \${env:NAME} or \${vault:…} instead, or list the variable in templates.tenant, and unset KMS_TENANT_VARIABLES.`,
};

/**
 * Why the environment cannot be used because it sets a removed setting, or
 * undefined. Unset or empty values are accepted.
 */
export function removedSettingError(
    env: Record<string, unknown>,
): string | undefined {
    const set = Object.keys(REMOVED_SETTINGS).filter(
        (key) => env[key] !== undefined && String(env[key]).trim() !== "",
    );
    return set.length > 0
        ? set.map((key) => REMOVED_SETTINGS[key]).join(" ")
        : undefined;
}
