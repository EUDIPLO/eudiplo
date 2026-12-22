import type { CredentialConfigurationScope } from "../authorization/domain/requested-scope.js";

export const UNKNOWN_CREDENTIAL_CONFIGURATIONS = Symbol(
    "UNKNOWN_CREDENTIAL_CONFIGURATIONS",
);

/**
 * Which credential configurations a wallet can name in an authorization
 * request: not those the tenant does not have, nor disabled ones, which the
 * issuer metadata leaves out.
 */
export interface UnknownCredentialConfigurations {
    /** The IDs among `ids` the tenant has no enabled configuration for. */
    unknownAmong(tenantId: string, ids: readonly string[]): Promise<string[]>;
    /** The tenant's enabled configurations that have a `scope`. */
    scopes(tenantId: string): Promise<CredentialConfigurationScope[]>;
}
