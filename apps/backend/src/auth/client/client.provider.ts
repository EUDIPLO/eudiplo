import type { SecretFieldValue } from "../../platform/secrets/domain/secret-field-value.js";
import type { ClientData, CreatedClient } from "./domain/client-data.js";
import type { CreateClient, UpdateClient } from "./schemas/client.schema.js";

export const CLIENTS_PROVIDER = "CLIENTS_PROVIDER";

export abstract class ClientsProvider {
    abstract updateClient(
        tenantId: string,
        clientId: string,
        updateClientDto: UpdateClient,
    ): unknown;

    /**
     * Rotate (regenerate) a client's secret.
     * Returns the new plain secret for one-time display.
     * @param tenantId - The tenant ID (optional for tenant managers who can rotate any client's secret)
     * @param clientId - The client ID to rotate the secret for
     * @param options.replaceNamed - Also give a generated secret to a client
     * whose secret is a secret of the tenant, as a `!generate` document
     * does; otherwise such a client is refused (ClientSecretNamed).
     */
    abstract rotateClientSecret(
        tenantId: string | null,
        clientId: string,
        options?: { replaceNamed?: boolean },
    ): Promise<string>;

    /**
     * Gives a client of the tenant the secret, or makes a secret of the
     * tenant (`{ secretRef }`) its secret where the adapter supports it.
     */
    abstract setClientSecret(
        tenantId: string,
        clientId: string,
        secret: SecretFieldValue,
    ): Promise<void>;

    abstract getClients(tenantId: string): Promise<ClientData[]>;
    abstract getClient(tenantId: string, clientId: string): Promise<ClientData>;

    /**
     * Roles a client of the tenant has, for the authorization check before it
     * is changed, deleted or gets a new secret.
     * @param options.forDeletion - The client is about to be deleted: where
     * `removeClient` would delete only EUDIPLO's record, return its roles
     * instead of refusing the client.
     * @returns The roles, or `undefined` when the tenant has no such client
     */
    abstract getClientRoles(
        tenantId: string,
        clientId: string,
        options?: { forDeletion?: boolean },
    ): Promise<string[] | undefined>;

    /**
     * Roles of the existing client of the tenant whose roles `addClient`
     * would replace, for the authorization check before a create.
     * @returns The roles, or `undefined` when `addClient` creates a new client
     */
    abstract getReplacedClientRoles(
        tenantId: string,
        clientId: string,
    ): Promise<string[] | undefined>;

    /**
     * Get a client by its clientId only (without tenant context).
     * Used for JWT validation where we need to fetch the client's restrictions.
     * @param clientId The client ID (may be namespaced with tenant prefix for Keycloak)
     * @returns The client entity or null if not found
     */
    abstract getClientById(clientId: string): Promise<ClientData | null>;

    /**
     * @param options.newSecret - Give a client that already exists a new
     * secret when `dto` has none, before it gets its roles, so that whoever
     * holds the old one gets nothing.
     */
    abstract addClient(
        tenantId: string,
        dto: CreateClient,
        options?: { newSecret?: boolean },
    ): Promise<CreatedClient>;

    /**
     * Deletes a client of the tenant. A client of the identity provider that
     * only shares its ID with the tenant's record stays.
     */
    abstract removeClient(tenantId: string, clientId: string): Promise<void>;

    /**
     * Deletes the accounts of a tenant that the identity provider holds and
     * that would outlive the tenant's rows, so that a tenant created later
     * with the same ID does not admit them. Can be repeated after a failure.
     * @param onProgress Called while accounts are removed; stops the removal
     * by throwing a `ConflictError`, which is passed on
     * @returns How many accounts were removed; 0 where the database holds all
     */
    abstract removeTenantClients(
        tenantId: string,
        onProgress?: () => Promise<void>,
    ): Promise<number>;

    /** How many accounts the identity provider holds for the tenant ID. */
    abstract countTenantClients(tenantId: string): Promise<number>;

    /**
     * Fails when EUDIPLO cannot create clients, so that a caller such as
     * tenant creation fails before it changes anything.
     */
    assertCanCreateClients(): void {
        // EUDIPLO creates clients unless an adapter says otherwise.
    }
    abstract importForTenant(tenantId: string): Promise<void>;

    // Only for internal backend (not used with KC; you’ll validate JWTs instead)
    validateClientCredentials?(
        clientId: string,
        clientSecret: string,
    ): Promise<ClientData | null>;
}
