import { BadRequestException } from "@nestjs/common";
import {
    SecretReferenceInvalidError,
    SecretReferenceRefusedError,
} from "../domain/secret-errors.js";
import {
    isSecretRef,
    type SecretFieldValue,
} from "../domain/secret-field-value.js";
import type { SecretUse } from "../domain/secret-use.js";
import type { SecretFieldValues } from "./application/secret-field-values.js";
import {
    TenantSecretRefused,
    TenantSecretUnknown,
} from "./domain/tenant-secret.js";

/**
 * Checks the value of a field that takes a secret before it is stored, for
 * the services that store it: a secret the field names by ID must be one of
 * the tenant that `use` may have, and a secret reference one the secret
 * policy lets `use` name. A value written into the field passes.
 *
 * @param options.later Secrets that are stored after the field, as in a
 * configuration folder whose secrets are imported after its `info.json`: a
 * field that names one passes while the tenant does not have it yet. Every
 * use checks it again.
 * @throws BadRequestException naming `path` and why the secret or the
 * reference is refused
 */
export async function assertSecretFieldValueAllowed(
    secrets: SecretFieldValues,
    value: SecretFieldValue,
    use: SecretUse,
    path: string,
    options: { later?: (secretId: string) => boolean } = {},
): Promise<void> {
    try {
        await secrets.assertAllowed(value, use);
    } catch (error) {
        if (
            error instanceof TenantSecretUnknown &&
            isSecretRef(value) &&
            options.later?.(value.secretRef)
        )
            return;
        if (
            error instanceof TenantSecretUnknown ||
            error instanceof TenantSecretRefused ||
            error instanceof SecretReferenceRefusedError ||
            error instanceof SecretReferenceInvalidError
        )
            throw new BadRequestException(`${path}: ${error.message}`);
        throw error;
    }
}
