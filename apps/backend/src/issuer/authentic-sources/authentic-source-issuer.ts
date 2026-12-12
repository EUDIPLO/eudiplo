/**
 * Issuer identifier of the tenant's built-in authorization server, sent as
 * `iss` (RFC 9207) when the person's browser returns to the wallet.
 */
export type AuthenticSourceIssuer = (tenantId: string) => string;

export const AUTHENTIC_SOURCE_ISSUER = Symbol("AUTHENTIC_SOURCE_ISSUER");
