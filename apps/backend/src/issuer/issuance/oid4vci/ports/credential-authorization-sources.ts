import type { AuthorizationIdentity } from "../../../configuration/credentials/domain/authorization-identity.js";
import type { AccessTokenOrigin } from "../authorization/domain/chained-as-session.js";

interface CredentialTokenIssuers {
    localIssuer: string;
    chainedIssuer: string;
    hasChainedAuthorizationServer: boolean;
    managedAuthorizationServerIssuers: ReadonlySet<string>;
}
interface ExternalCredentialAuthorizationServer {
    id: string;
    bindingClaim?: string;
}
export interface CredentialAuthorizationSources {
    tokenIssuers(tenantId: string): Promise<CredentialTokenIssuers>;
    externalServer(
        tenantId: string,
        issuer: string,
    ): Promise<{
        advertised: boolean;
        configuration?: ExternalCredentialAuthorizationServer;
    }>;
    /**
     * ID of the enabled authorization server entry whose access tokens carry
     * `issuer`; `undefined` when the issuance configuration has none.
     * Chained entries share an issuer, which therefore resolves to none: use
     * {@link chainedAuthorizationServerId} for their tokens.
     */
    authorizationServerId(
        tenantId: string,
        issuer: string,
    ): Promise<string | undefined>;
    /**
     * `entryId` when the issuance configuration has an enabled `chained`
     * entry with this ID, else `undefined`: a token of a removed or disabled
     * entry, or one that names no entry, counts for none. Neither does a
     * token of a login at another `upstreamIssuer` or with another
     * `upstreamClientId` than the entry has now, or one that names neither.
     */
    chainedAuthorizationServerId(
        tenantId: string,
        entryId: string | undefined,
        upstreamIssuer: string | undefined,
        upstreamClientId: string | undefined,
    ): Promise<string | undefined>;
    /** Upstream identity of the login the verified access token comes from. */
    upstreamIdentity(
        tenantId: string,
        issuerState: string,
        token: AccessTokenOrigin,
    ): Promise<AuthorizationIdentity | undefined>;
}
export const CREDENTIAL_AUTHORIZATION_SOURCES = Symbol(
    "CREDENTIAL_AUTHORIZATION_SOURCES",
);
