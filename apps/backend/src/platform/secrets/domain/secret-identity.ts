import type { SecretReference } from "@eudiplo/config-format/config-values.js";

/**
 * What makes two references name the same secret: the variable of `env`,
 * the mount, path and key of `vault`. The version of a Vault secret is not
 * part of it, since every version is the same secret.
 */
export function secretIdentity(reference: SecretReference): string {
    switch (reference.source) {
        case "env":
            return `env:${reference.variable}`;
        case "vault":
            return `vault:${reference.mount}/${reference.path}#${reference.field}`;
        default:
            return reference.reference;
    }
}
