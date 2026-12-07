import { parseSecretReference } from "@eudiplo/config-format/config-values.js";
import { CLIENT_SECRET_FIELD } from "@eudiplo/config-format/secret-fields.js";
import { clientSecretUse } from "../../auth/client/domain/client-secret-use.js";
import type { SecretReferences } from "../secrets/application/secret-references.js";
import {
    SecretFieldReferenceError,
    secretFieldValue,
} from "./secret-field-reference.js";

/** The field of a client secret in grants of the secret policy. */
export { CLIENT_SECRET_FIELD };

/**
 * Why a value of a secret field that is a secret reference cannot be used
 * by `secrets` that read no references, or undefined. The backend's
 * SecretReferences always read them (SecretsModule), so this guards only a
 * SecretReferences built without a resolver, as in tests: its text would
 * otherwise be stored as the secret. The reason names the source and
 * `path`, never the text, which may be a literal secret.
 */
export function referenceWithoutPolicy(
    secrets: SecretReferences,
    value: string,
    path: string,
): string | undefined {
    const parsed = parseSecretReference(value);
    if (!parsed || secrets.enabled) return undefined;
    return `The ${parsed.ok ? parsed.reference.source : parsed.source} secret reference at ${path} is read only under a secret policy (secret-policy.json in CONFIG_FOLDER). Set a secret policy that grants it, or replace it with the value.`;
}

/**
 * The secret a client document gives: the text itself, or, for a secret
 * reference such as `${env:EUDIPLO_ACME__CLIENT_SHOP_SECRET}`, its value read under
 * the secret policy for the tenant. The value is only hashed: the client
 * stores neither it nor the reference.
 *
 * @throws SecretFieldReferenceError naming the client and the reference,
 * never a value, when no policy is set, or the policy refuses the
 * reference, or it is malformed, or its source holds or gives no value
 */
export async function clientSecretValue(
    secrets: SecretReferences,
    tenantId: string,
    clientId: string,
    value: string,
): Promise<string> {
    const withoutPolicy = referenceWithoutPolicy(
        secrets,
        value,
        "/spec/secret",
    );
    if (withoutPolicy)
        throw new SecretFieldReferenceError(
            `Client '${clientId}': ${withoutPolicy}`,
        );
    if (!secrets.isReference(value)) return value;
    return secretFieldValue(
        secrets,
        value,
        clientSecretUse(tenantId),
        `Client '${clientId}'`,
    );
}
