import { SecretPolicyError } from "./secret-policy.js";

/** A secret policy file, as `SecretPolicy.create` reads it. */
export interface SecretPolicyFileContent {
    /** The bound grants of the tenants (`tenants`, `$schema`). */
    grants: Record<string, unknown>;
}

/**
 * Reads the text of a secret policy file (`secret-policy.json` in
 * CONFIG_FOLDER). Its content is checked by `SecretPolicy.create`, which
 * names keys of earlier 11.0 previews with what replaced them.
 *
 * @throws SecretPolicyError when the text is no JSON object. Messages never
 * quote the file's text.
 */
export function parseSecretPolicyFile(text: string): SecretPolicyFileContent {
    let json: unknown;
    try {
        json = JSON.parse(text);
    } catch {
        throw new SecretPolicyError(["the file is no valid JSON"]);
    }
    if (!json || typeof json !== "object" || Array.isArray(json))
        throw new SecretPolicyError(["the file is no JSON object"]);
    return { grants: json as Record<string, unknown> };
}
