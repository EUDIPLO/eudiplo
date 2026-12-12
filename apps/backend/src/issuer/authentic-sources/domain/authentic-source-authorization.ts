import type { JWK } from "jose";

/** What the authorization request needs again at the callback. */
export interface AuthorizationRequestSecrets {
    /** PKCE code verifier (RFC 7636). */
    codeVerifier: string;
    /** OpenID Connect nonce, expected in the ID token. */
    nonce: string;
}

/** A DPoP-bound access token of an authentic source (RFC 9449). */
export interface AuthenticSourceToken {
    accessToken: string;
    /** The per-authorization DPoP key pair. */
    dpopPrivateJwk: JWK;
    dpopPublicJwk: JWK;
    /** The last DPoP nonce the resource server sent. */
    dpopNonce?: string;
    /** Verified claims about the person who signed in (holder binding). */
    holder?: Record<string, unknown>;
}

/** The person's authorization at an authentic source for one session. */
export interface AuthenticSourceAuthorization {
    id: string;
    tenantId: string;
    sessionId: string;
    sourceId: string;
    token: AuthenticSourceToken;
    expiresAt: Date;
}

/**
 * The session has no usable authorization at the authentic source: the
 * person did not sign in there, or the token expired.
 */
export class AuthenticSourceNotAuthorized extends Error {
    constructor(
        sourceId: string,
        detail = "no authorization for this session",
    ) {
        super(`authentic source "${sourceId}": ${detail}`);
        this.name = "AuthenticSourceNotAuthorized";
    }
}

/**
 * The authorization step failed: the state is unknown or used, the browser
 * is not the one that started it, the authorization server refused, or its
 * answer could not be verified. The message reaches the person's browser
 * and names no secret.
 */
export class AuthenticSourceAuthorizationFailed extends Error {
    constructor(message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = "AuthenticSourceAuthorizationFailed";
    }
}
