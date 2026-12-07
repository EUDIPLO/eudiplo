import { parseSecretReference } from "@eudiplo/config-format/config-values.js";
import { secretIdentity } from "../../domain/secret-identity.js";
import type { SecretUser, StoredSecretField } from "../domain/secret-user.js";

export const SECRET_USAGE = Symbol("SECRET_USAGE");

/** Finds the resources of a tenant that name a secret. */
export type SecretUsageFinder = (
    tenantId: string,
    secretId: string,
) => Promise<SecretUser[]>;

/** Lists the stored secret fields of a tenant that hold a string. */
export type StoredSecretFieldFinder = (
    tenantId: string,
) => Promise<StoredSecretField[]>;

/**
 * Where the secrets of tenants are used. Each feature whose fields can name
 * a secret registers a finder, so that a secret in use is not deleted.
 *
 * Each feature whose stored fields can hold a secret reference also
 * registers a field finder, so that a secret is not defined over a source
 * one of those fields names directly: the field would stop being read.
 */
export class SecretUsage {
    private readonly finders: SecretUsageFinder[] = [];
    private readonly fieldFinders: StoredSecretFieldFinder[] = [];

    register(finder: SecretUsageFinder): void {
        this.finders.push(finder);
    }

    registerFields(finder: StoredSecretFieldFinder): void {
        this.fieldFinders.push(finder);
    }

    /** Every resource of the tenant that names the secret. */
    async usedBy(tenantId: string, secretId: string): Promise<SecretUser[]> {
        const found = await Promise.all(
            this.finders.map((finder) => finder(tenantId, secretId)),
        );
        return found
            .flat()
            .sort((a, b) => a.description.localeCompare(b.description));
    }

    /**
     * Every stored field of the tenant that names, as a secret reference, a
     * source with the identity `identity` (`secretSourceIdentity`; another
     * Vault version counts).
     */
    async namingSource(
        tenantId: string,
        identity: string,
    ): Promise<StoredSecretField[]> {
        const found = await Promise.all(
            this.fieldFinders.map((finder) => finder(tenantId)),
        );
        return found
            .flat()
            .filter((field) => {
                const parsed = parseSecretReference(field.value);
                return (
                    parsed?.ok === true &&
                    secretIdentity(parsed.reference) === identity
                );
            })
            .sort((a, b) => a.description.localeCompare(b.description));
    }
}
