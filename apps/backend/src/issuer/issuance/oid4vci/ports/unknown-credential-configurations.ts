export const UNKNOWN_CREDENTIAL_CONFIGURATIONS = Symbol(
    "UNKNOWN_CREDENTIAL_CONFIGURATIONS",
);

/**
 * Which credential configuration IDs a wallet cannot name: those the tenant
 * does not have, and disabled ones, which the issuer metadata leaves out.
 */
export interface UnknownCredentialConfigurations {
    /** The IDs among `ids` the tenant has no enabled configuration for. */
    unknownAmong(tenantId: string, ids: readonly string[]): Promise<string[]>;
}
