import { parseSecretReference } from "@eudiplo/config-format/config-values.js";
import { BadRequestException } from "@nestjs/common";
import type { SecretReferences } from "../secrets/application/secret-references.js";
import {
    SecretMissingError,
    SecretReferenceInvalidError,
    SecretReferenceRefusedError,
    SecretUnavailableError,
} from "../secrets/domain/secret-errors.js";

/** The field of a client secret in grants of the secret policy. */
export const CLIENT_SECRET_FIELD = "Client:secret";

/**
 * The secret a client document gives: the text itself, or, for a secret
 * reference such as `${env:ACME__CLIENT_SHOP_SECRET}`, its value read under
 * the secret policy for the tenant. The value is only hashed: the client
 * stores neither it nor the reference.
 *
 * Unlike other secret fields, a reference here is never kept as a literal
 * without a policy: a client would then sign in with the text of the
 * reference, which an export names openly.
 *
 * @throws BadRequestException naming the client and the reference, never a
 * value, when no policy is set, or the policy refuses the reference, or its
 * source holds no value
 */
export async function clientSecretValue(
    secrets: SecretReferences,
    tenantId: string,
    clientId: string,
    value: string,
): Promise<string> {
    if (parseSecretReference(value) === undefined) return value;
    if (!secrets.enabled)
        throw new BadRequestException(
            `Client '${clientId}' names ${value} as its secret, a secret reference, which is read only while SECRET_POLICY_FILE is set. Set a secret policy that grants it, or give the secret itself.`,
        );
    try {
        const resolved = await secrets.valueOf(value, {
            scope: { type: "tenant", tenantId },
            field: CLIENT_SECRET_FIELD,
        });
        return resolved.reveal();
    } catch (error) {
        if (
            error instanceof SecretReferenceRefusedError ||
            error instanceof SecretReferenceInvalidError ||
            error instanceof SecretMissingError ||
            error instanceof SecretUnavailableError
        )
            throw new BadRequestException(
                `Client '${clientId}': ${error.message}`,
            );
        throw error;
    }
}
