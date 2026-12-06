import { parseSecretReference } from "@eudiplo/config-format/config-values.js";
import type { SecretReferences } from "../secrets/application/secret-references.js";
import {
    SecretMissingError,
    SecretReferenceInvalidError,
    SecretReferenceRefusedError,
    SecretUnavailableError,
} from "../secrets/domain/secret-errors.js";
import type { SecretUse } from "../secrets/domain/secret-use.js";

/**
 * A secret field holds what parses as a secret reference, and it cannot be
 * read. Its message names the reference only when it is well-formed, never
 * a value: malformed text in that place may be a literal secret.
 */
export class SecretFieldReferenceError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SecretFieldReferenceError";
    }
}

/**
 * The reference in `value` as a message may name it: the reference itself
 * when it is well-formed, otherwise only its source and what is wrong with
 * it. Undefined when `value` is no reference.
 */
export function shownReference(value: string): string | undefined {
    const parsed = parseSecretReference(value);
    if (!parsed) return undefined;
    return parsed.ok
        ? parsed.reference.reference
        : `a malformed ${parsed.source} reference (${parsed.message})`;
}

/**
 * The value of the secret reference `value` of a secret field, read once for
 * `use`.
 *
 * @throws SecretFieldReferenceError starting with `label` and naming the
 * reference, never a value, when the policy refuses it, it is malformed, or
 * its source holds or gives no value
 */
export async function secretFieldValue(
    secrets: SecretReferences,
    value: string,
    use: SecretUse,
    label: string,
): Promise<string> {
    try {
        const resolved = await secrets.valueOf(value, use);
        return resolved.reveal();
    } catch (error) {
        if (
            error instanceof SecretReferenceRefusedError ||
            error instanceof SecretMissingError ||
            error instanceof SecretUnavailableError
        )
            throw new SecretFieldReferenceError(`${label}: ${error.message}`);
        if (error instanceof SecretReferenceInvalidError)
            throw new SecretFieldReferenceError(
                `${label}: ${shownReference(value)}`,
            );
        throw error;
    }
}
