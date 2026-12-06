import { parseSecretReference } from "@eudiplo/config-format/config-values.js";
import type { SecretReferences } from "../../application/secret-references.js";
import { SecretMissingError } from "../../domain/secret-errors.js";
import {
    isSecretRef,
    type SecretFieldValue,
} from "../../domain/secret-field-value.js";
import { secretIdentity } from "../../domain/secret-identity.js";
import type { SecretUse } from "../../domain/secret-use.js";
import { SecretValue } from "../../domain/secret-value.js";
import {
    sourceReference,
    type TenantSecret,
    TenantSecretRefused,
    TenantSecretUnknown,
    useRefusal,
} from "../domain/tenant-secret.js";
import type { TenantSecretRepository } from "../ports/tenant-secret.repository.js";

export const SECRET_FIELD_VALUES = Symbol("SECRET_FIELD_VALUES");

/**
 * The values of fields that take a secret: a value written into the field,
 * or a secret of the tenant that the field names by ID
 * (`{ "secretRef": "<id>" }`).
 *
 * A named secret is checked when the field is stored and again when its
 * value is used: the field must be one of the secret's `uses`, the address
 * one of its `destinations`, and a secret read from a source must still be
 * one of the tenant's own that no kind keeps from that field.
 *
 * A secret reference written into the field (`${env:…}`, `${vault:…}`) is
 * refused when it reads the source of one of the tenant's secrets: the
 * secret's `uses` and `destinations` then decide where the value goes, and
 * a field cannot go around them by naming the source itself.
 */
export class SecretFieldValues {
    constructor(
        private readonly repo: TenantSecretRepository,
        private readonly references: SecretReferences,
    ) {}

    /**
     * Checks a value before it is stored, without reading a secret.
     *
     * @throws TenantSecretUnknown, TenantSecretRefused for a named secret
     * @throws what `SecretReferences.assertAllowed` throws for a string
     */
    async assertAllowed(
        value: SecretFieldValue,
        use: SecretUse,
    ): Promise<void> {
        if (!isSecretRef(value)) {
            await this.assertNoSecretSource(value, use);
            this.references.assertAllowed(value, use);
            return;
        }
        const tenantId = tenantOf(use, value.secretRef);
        const secret = await this.repo.findForTenant(tenantId, value.secretRef);
        if (!secret) throw new TenantSecretUnknown(value.secretRef);
        this.assertUse(secret, use);
    }

    /**
     * The value to send.
     *
     * @throws TenantSecretUnknown, TenantSecretRefused for a named secret
     * @throws SecretMissingError when a stored secret has no value
     * @throws what `SecretReferences` throws for a secret read from a
     * source, and for a string
     */
    async valueOf(
        value: SecretFieldValue,
        use: SecretUse,
    ): Promise<SecretValue> {
        if (!isSecretRef(value)) {
            await this.assertNoSecretSource(value, use);
            return this.references.valueOf(value, use);
        }
        const tenantId = tenantOf(use, value.secretRef);
        const read = await this.repo.readValue(tenantId, value.secretRef);
        if (!read) throw new TenantSecretUnknown(value.secretRef);
        this.assertUse(read.secret, use);
        const reference = sourceReference(read.secret.source);
        if (reference !== undefined)
            return this.references.valueOfOwn(reference, use);
        if (read.value === null)
            throw new SecretMissingError(`secret '${value.secretRef}'`);
        return new SecretValue(read.value);
    }

    /**
     * @throws TenantSecretRefused when `value` is a secret reference that
     * reads the source of one of the tenant's secrets
     */
    private async assertNoSecretSource(
        value: string,
        use: SecretUse,
    ): Promise<void> {
        if (use.scope.type !== "tenant" || !this.references.isReference(value))
            return;
        const parsed = parseSecretReference(value);
        // A malformed reference is refused by the caller's next check.
        if (!parsed?.ok) return;
        const identity = secretIdentity(parsed.reference);
        const secrets = await this.repo.listForTenant(use.scope.tenantId);
        const owner = secrets.find((secret) => {
            const source = sourceReference(secret.source);
            const read = source ? parseSecretReference(source) : undefined;
            return read?.ok && secretIdentity(read.reference) === identity;
        });
        if (owner)
            throw new TenantSecretRefused(
                owner.id,
                `it reads ${value}, which a field can use only by naming the secret: { "secretRef": "${owner.id}" }`,
            );
    }

    private assertUse(secret: TenantSecret, use: SecretUse): void {
        const reason = useRefusal(secret, use.field, use.destination);
        if (reason) throw new TenantSecretRefused(secret.id, reason);
    }
}

/** The tenant whose secrets `use` may name. */
function tenantOf(use: SecretUse, id: string): string {
    if (use.scope.type !== "tenant")
        throw new TenantSecretRefused(
            id,
            "only a resource of a tenant can name a secret of a tenant",
        );
    return use.scope.tenantId;
}
