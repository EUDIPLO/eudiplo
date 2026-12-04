import type { TenantVariableNamespaces } from "@eudiplo/config-format/secret-policy.js";
import { parseSecretPolicyFile } from "@eudiplo/config-format/secret-policy-file.js";
import { SecretPolicy } from "../application/secret-policy.js";
import type { SecretSource } from "../ports/secret-source.js";

/**
 * The operator's secret policy file: the bound grants of the tenants, over
 * the instance's sources.
 *
 * @throws SecretPolicyError naming every problem. Messages never quote the
 * file's text.
 */
export function readSecretPolicyFile(input: {
    text: string;
    sources: readonly SecretSource[];
    namespaces?: TenantVariableNamespaces;
}): SecretPolicy<SecretSource> {
    const { grants } = parseSecretPolicyFile(input.text);
    return SecretPolicy.create(grants, input.sources, input.namespaces);
}
