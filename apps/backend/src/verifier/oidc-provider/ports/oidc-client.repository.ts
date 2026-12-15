import type { OidcClient } from "../domain/oidc-client.js";
import type { OidcSubjectKey } from "../domain/subject-key.js";

/**
 * Persistence of OpenID Connect clients. Every operation is scoped to a
 * tenant; lookups return `null` when nothing matches.
 */
export interface OidcClientRepository {
    listForTenant(tenantId: string): Promise<OidcClient[]>;
    findForTenant(tenantId: string, id: string): Promise<OidcClient | null>;
    /** Whether the tenant has at least one client. */
    existsForTenant(tenantId: string): Promise<boolean>;
    /**
     * Store the client. Its subject key is only stored when the client has
     * none yet; replacing one is {@link setSubjectKey}.
     */
    save(client: OidcClient): Promise<OidcClient>;
    deleteForTenant(tenantId: string, id: string): Promise<void>;
    /** Replace the subject key, leaving every other column alone. */
    setSubjectKey(
        tenantId: string,
        id: string,
        key: OidcSubjectKey,
    ): Promise<void>;
    /** Clients of every tenant that have a subject but no subject key. */
    listWithSubjectAndNoKey(): Promise<OidcClient[]>;
    /**
     * Store a subject key only if the client has none yet; whether it was
     * stored. Leaves every other column alone.
     */
    setSubjectKeyIfMissing(
        tenantId: string,
        id: string,
        key: OidcSubjectKey,
    ): Promise<boolean>;
    /** Record the use of a secret without touching the rest of the client. */
    recordSecretUse(
        tenantId: string,
        clientId: string,
        secretId: string,
        at: Date,
    ): Promise<void>;
}

export const OIDC_CLIENT_REPOSITORY = Symbol("OIDC_CLIENT_REPOSITORY");
