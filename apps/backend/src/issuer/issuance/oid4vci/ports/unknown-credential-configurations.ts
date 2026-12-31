import type { CredentialConfigurationScope } from "../authorization/domain/requested-scope.js";
import type { CredentialAuthorizationServerBindings } from "./credential-authorization-server-bindings.js";

export const UNKNOWN_CREDENTIAL_CONFIGURATIONS = Symbol(
    "UNKNOWN_CREDENTIAL_CONFIGURATIONS",
);

/**
 * Which credential configurations a wallet can name in an authorization
 * request: not those the tenant does not have, nor disabled ones, which the
 * issuer metadata leaves out. Also what the authorization server has to know
 * of them: their scopes, whether they need interactive authorization and
 * which authorization servers they name.
 */
export interface UnknownCredentialConfigurations
    extends CredentialAuthorizationServerBindings {
    /** The IDs among `ids` the tenant has no enabled configuration for. */
    unknownAmong(tenantId: string, ids: readonly string[]): Promise<string[]>;
    /** The tenant's enabled configurations that have a `scope`. */
    scopes(tenantId: string): Promise<CredentialConfigurationScope[]>;
    /**
     * The IDs among `ids` whose configuration has interactive authorization
     * steps (`iaeActions`). Disabled ones count: an offer made before still
     * issues them.
     */
    withInteractiveSteps(
        tenantId: string,
        ids: readonly string[],
    ): Promise<string[]>;
}
