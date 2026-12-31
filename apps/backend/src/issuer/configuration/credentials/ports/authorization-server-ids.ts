export const AUTHORIZATION_SERVER_IDS = Symbol("AUTHORIZATION_SERVER_IDS");

/** The authorization server entries a credential configuration can name. */
export interface AuthorizationServerIds {
    /**
     * IDs of the authorization server entries of the tenant's issuance
     * configuration, enabled or not; of the default configuration when the
     * tenant has none stored.
     */
    forTenant(tenantId: string): Promise<string[]>;
}
