import type { AuthenticSourceConfig } from "../../configuration/issuance/schemas/authentic-source.schema.js";
import type { AuthenticSourceToken } from "../domain/authentic-source-authorization.js";
import type {
    RetrieveResponse,
    VerifyResponse,
} from "../domain/etsi-119478.js";

export interface AuthorizationRequestParameters {
    redirectUri: string;
    state: string;
    /** S256 PKCE challenge. */
    codeChallenge: string;
    nonce: string;
}

export interface AsipAnswer<T> {
    body: T;
    /** The parsed answer as received, for the evidence digest. */
    raw: unknown;
    /** The token with the DPoP nonce the server sent last. */
    token: AuthenticSourceToken;
}

/**
 * The OAuth client and the I2 Verify and I3 Retrieve calls of an ETSI TS
 * 119 478 authentic source interface provider: authorization code flow with
 * PKCE, optional PAR, private_key_jwt signed by the tenant's key chain, and
 * DPoP-bound tokens.
 */
export interface AuthenticSourceClient {
    /** Where to send the person: the authorization endpoint, via PAR when configured. */
    authorizationUrl(
        tenantId: string,
        source: AuthenticSourceConfig,
        parameters: AuthorizationRequestParameters,
    ): Promise<string>;
    /**
     * Exchanges the code for a DPoP-bound token and, for a holder binding,
     * reads the claims about the person: from the verified ID token (with
     * its nonce) or the access token.
     */
    exchangeCode(
        tenantId: string,
        source: AuthenticSourceConfig,
        parameters: {
            code: string;
            codeVerifier: string;
            redirectUri: string;
            nonce: string;
        },
    ): Promise<{ token: AuthenticSourceToken; expiresInSeconds: number }>;
    retrieve(
        source: AuthenticSourceConfig,
        token: AuthenticSourceToken,
        attributeIdentifiers: string[],
    ): Promise<AsipAnswer<RetrieveResponse>>;
    verify(
        source: AuthenticSourceConfig,
        token: AuthenticSourceToken,
        attributes: {
            attributeIdentifier: string;
            attributeValue: Record<string, unknown>;
        }[],
    ): Promise<AsipAnswer<VerifyResponse>>;
}

export const AUTHENTIC_SOURCE_CLIENT = Symbol("AUTHENTIC_SOURCE_CLIENT");
