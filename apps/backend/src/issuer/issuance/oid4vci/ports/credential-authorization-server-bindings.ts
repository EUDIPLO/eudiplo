import type { BoundCredentialConfiguration } from "../domain/credential-authorization-servers.js";

export const CREDENTIAL_AUTHORIZATION_SERVER_BINDINGS = Symbol(
    "CREDENTIAL_AUTHORIZATION_SERVER_BINDINGS",
);

/** Which credential configurations of a tenant name their authorization servers. */
export interface CredentialAuthorizationServerBindings {
    /**
     * The configurations among `ids` that name authorization servers
     * (`authorizationServers`). Disabled ones count: an offer made before
     * still issues them.
     */
    boundAmong(
        tenantId: string,
        ids: readonly string[],
    ): Promise<BoundCredentialConfiguration[]>;
}
