import type { TenantSecret } from "../domain/tenant-secret.js";

export const TENANT_SECRET_REPOSITORY = Symbol("TENANT_SECRET_REPOSITORY");

/**
 * Stores the secrets of tenants. A stored value goes in and is not part of
 * anything this port returns.
 */
export interface TenantSecretRepository {
    listForTenant(tenantId: string): Promise<TenantSecret[]>;
    findForTenant(tenantId: string, id: string): Promise<TenantSecret | null>;
    /**
     * The ID of a secret of the tenant whose source has the identity
     * `identity` (`secretSourceIdentity`), or undefined when none has.
     */
    findIdBySourceIdentity(
        tenantId: string,
        identity: string,
    ): Promise<string | undefined>;
    /**
     * Stores a new secret, with `value` for a stored one; never replaces a
     * stored secret, also not under concurrent creates of the same ID.
     * @throws ResourceIdTaken when the tenant already has one with this ID.
     */
    create(secret: TenantSecret, value?: string): Promise<TenantSecret>;
    /**
     * Replaces the secret with the same ID, if it still has the revision
     * before `secret.revision`. `value` replaces the stored value, `null`
     * removes it and `undefined` keeps it.
     * @throws TenantSecretChanged when another request changed or deleted
     * the secret since it was read.
     */
    replace(
        secret: TenantSecret,
        value: string | null | undefined,
    ): Promise<TenantSecret>;
    deleteForTenant(tenantId: string, id: string): Promise<void>;
    /**
     * The secret with its stored value (null when it has none), for the one
     * place that sends it; null when the tenant has no such secret.
     */
    readValue(
        tenantId: string,
        id: string,
    ): Promise<{ secret: TenantSecret; value: string | null } | null>;
}
