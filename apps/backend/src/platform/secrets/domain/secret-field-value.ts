/** A field that names a secret of its tenant by ID instead of holding a value. */
export interface SecretRef {
    secretRef: string;
}

/**
 * What a field that takes a secret holds: the value itself (or, in the
 * fields that still read them, a `${env:…}` or `${vault:…}` reference), or
 * the ID of a secret of the tenant.
 */
export type SecretFieldValue = string | SecretRef;

export function isSecretRef(value: unknown): value is SecretRef {
    return (
        typeof value === "object" &&
        value !== null &&
        typeof (value as { secretRef?: unknown }).secretRef === "string"
    );
}
