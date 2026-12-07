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
 * Refuses a caller who may not change a secret that a resource of the tenant
 * names, by throwing; returns when the caller may.
 */
export type SecretChangeGuard = (
    tenantId: string,
    secretId: string,
    callerRoles: readonly string[],
) => Promise<void>;

/**
 * Where the secrets of tenants are used. Each feature whose fields can name
 * a secret registers a finder, so that a secret in use is not deleted, and a
 * feature whose resources a secret gives access to registers a guard, so
 * that only a caller who may manage those resources changes the secret.
 *
 * Each feature whose stored fields can hold a secret reference also
 * registers a field finder, so that a secret is not defined over a source
 * one of those fields names directly: the field would stop being read.
 */
export class SecretUsage {
    private readonly finders: SecretUsageFinder[] = [];
    private readonly fieldFinders: StoredSecretFieldFinder[] = [];
    private readonly guards: SecretChangeGuard[] = [];
    private readonly replacedHooks: ((
        tenantId: string,
        secretId: string,
    ) => Promise<void>)[] = [];

    register(finder: SecretUsageFinder): void {
        this.finders.push(finder);
    }

    registerChangeGuard(guard: SecretChangeGuard): void {
        this.guards.push(guard);
    }

    /** Called after a secret was replaced, such as to end the tokens of a client. */
    onReplaced(hook: (tenantId: string, secretId: string) => Promise<void>) {
        this.replacedHooks.push(hook);
    }

    /** Tells the features that the secret was replaced. */
    async replaced(tenantId: string, secretId: string): Promise<void> {
        await Promise.all(
            this.replacedHooks.map((hook) => hook(tenantId, secretId)),
        );
    }

    /**
     * Refuses a caller who may not change the secret, such as one that may
     * not grant the roles of a client whose secret it is.
     */
    async assertMayChange(
        tenantId: string,
        secretId: string,
        callerRoles: readonly string[],
    ): Promise<void> {
        await Promise.all(
            this.guards.map((guard) => guard(tenantId, secretId, callerRoles)),
        );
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
