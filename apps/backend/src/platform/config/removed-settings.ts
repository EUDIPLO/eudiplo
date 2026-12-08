// From the package, not from config-variable-scope.ts: that reads the combined
// schema, which uses this file. A test keeps the list equal to the schema's.
import { BUILT_IN_TENANT_VARIABLES } from "@eudiplo/config-format/tenant-placeholders.js";
import { removedSkipFlagError } from "./removed-skip-flags.js";

/**
 * Settings that were removed, with what replaces them. A deployment that
 * still sets one to a value refuses to start, so that what it granted does
 * not silently stop working, or come back unnoticed. An empty value is
 * accepted: it granted nothing.
 *
 * Removed `SKIP_*` flags have their own list in removed-skip-flags.ts, as
 * only their value `true` matters; {@link removedEnvironmentError} asks both.
 */
const REMOVED_SETTINGS: Record<string, string> = {
    KMS_TENANT_VARIABLES: `KMS_TENANT_VARIABLES is no setting of EUDIPLO 11.0; it existed only in development builds before the release. A tenant kms.json follows the rule of every file of a tenant folder: its \${VAR} placeholders may name only ${BUILT_IN_TENANT_VARIABLES.join(", ")} and the tenant's own variables, EUDIPLO_<TENANT>__…. Rename the variables into the tenant's prefix, and unset KMS_TENANT_VARIABLES.`,
    KMS_TENANT_FILES:
        "KMS_TENANT_FILES is no setting of EUDIPLO 11.0; it existed only in development builds before the release. A tenant's own KMS providers can no longer name files of the backend's host: a pkcs11 provider or an http provider with mTLS authentication exists only in the global kms.json, the operator's KMS catalogue. Move each such provider into the global kms.json with the same id, list the tenants that may use it in its tenants, remove it from the tenant's KMS configuration, and unset KMS_TENANT_FILES.",
    KMS_TENANT_AWS_DEFAULT_CREDENTIALS:
        "KMS_TENANT_AWS_DEFAULT_CREDENTIALS is no setting of EUDIPLO 11.0; it existed only in development builds before the release. A tenant's own aws-kms provider needs accessKeyId and secretAccessKey; one that uses the AWS identity of the backend's environment exists only in the global kms.json, the operator's KMS catalogue. Move each such provider into the global kms.json with the same id, list the tenants that may use it in its tenants, remove it from the tenant's KMS configuration, and unset KMS_TENANT_AWS_DEFAULT_CREDENTIALS.",
    CONFIG_VARIABLE_STRICT:
        "CONFIG_VARIABLE_STRICT was removed in EUDIPLO 11.0. A ${VAR} placeholder without a default whose variable is unset now always fails its file, as with the former default skip: the import of that tenant fails and the log names every such placeholder, while other tenants continue. ignore (or false), which only logged a warning and kept the placeholder as text, and abort no longer exist. Set the variables the files name, or give the placeholders a default (${VAR:default}), and unset CONFIG_VARIABLE_STRICT.",
    SECRET_POLICY_FILE:
        "SECRET_POLICY_FILE is no setting of EUDIPLO 11.0; it existed only in development builds before the release. EUDIPLO reads the secret policy from secret-policy.json in CONFIG_FOLDER, next to the global kms.json, if that file exists. Move the policy file there and unset SECRET_POLICY_FILE; to run without a policy, remove secret-policy.json from CONFIG_FOLDER.",
};

/**
 * Values of a removed setting that granted nothing either, besides an empty
 * one: a removed switch set to off, or a mode that is now the only one.
 */
const GRANTED_NOTHING: Record<string, readonly string[]> = {
    KMS_TENANT_AWS_DEFAULT_CREDENTIALS: ["false"],
    // The former default and its boolean form: what every file does now.
    CONFIG_VARIABLE_STRICT: ["skip", "true"],
};

/**
 * Why the environment cannot be used because it sets a removed setting, or
 * undefined. Unset or empty values are accepted, and so are the values of
 * GRANTED_NOTHING.
 */
export function removedSettingError(
    env: Record<string, unknown>,
): string | undefined {
    const set = Object.keys(REMOVED_SETTINGS).filter((key) => {
        const raw = env[key];
        if (raw === undefined || raw === null) return false;
        const value = (
            typeof raw === "string" ? raw : JSON.stringify(raw)
        ).trim();
        return (
            value !== "" && !GRANTED_NOTHING[key]?.includes(value.toLowerCase())
        );
    });
    return set.length > 0
        ? set.map((key) => REMOVED_SETTINGS[key]).join(" ")
        : undefined;
}

/**
 * Why the environment cannot be used because it still sets something that
 * EUDIPLO 11.0 removed, a `SKIP_*` flag or another setting, or undefined.
 * The one check the combined schema runs.
 */
export function removedEnvironmentError(
    env: Record<string, unknown>,
): string | undefined {
    const reasons = [
        removedSkipFlagError(env),
        removedSettingError(env),
    ].filter((reason): reason is string => reason !== undefined);
    return reasons.length > 0 ? reasons.join(" ") : undefined;
}
