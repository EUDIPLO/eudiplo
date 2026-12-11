/**
 * `SKIP_*` environment variables that were removed, with what replaces them.
 * Each turned off a check of the normal flow for the whole instance; the
 * check is now lifted per resource, by an opt-in of the configuration that
 * needs it. A deployment that still enables one refuses to start, so the
 * check it turned off does not come back unnoticed and the operator learns
 * what to set instead.
 */
const REMOVED_SKIP_FLAGS: Record<string, string> = {
    SKIP_TRUST_AUTHORITY:
        "SKIP_TRUST_AUTHORITY was removed in EUDIPLO 11.0. Set allowUntrustedIssuers to true in each presentation configuration whose credential queries have no trusted_authorities instead (development and interoperability tests only), and unset SKIP_TRUST_AUTHORITY.",
    SKIP_OVERASKING_CHECK:
        "SKIP_OVERASKING_CHECK was removed in EUDIPLO 11.0. Set allowOverasking to true in each presentation configuration whose registration certificate does not authorize every credential and claim of its DCQL query instead (development and interoperability tests only), and unset SKIP_OVERASKING_CHECK.",
};

/**
 * Why the environment cannot be used because it enables a removed `SKIP_*`
 * flag, or undefined. Unset or `false` values are accepted.
 */
export function removedSkipFlagError(
    env: Record<string, unknown>,
): string | undefined {
    const enabled = Object.keys(REMOVED_SKIP_FLAGS).filter((key) => {
        const value = env[key];
        return value === true || String(value).toLowerCase() === "true";
    });
    return enabled.length > 0
        ? enabled.map((key) => REMOVED_SKIP_FLAGS[key]).join(" ")
        : undefined;
}
