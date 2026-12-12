import { createHash } from "node:crypto";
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

/** Schemes a browser must never be sent to: they run code or read local data. */
const UNSAFE_SCHEMES = new Set([
    "javascript:",
    "data:",
    "vbscript:",
    "file:",
    "blob:",
    "about:",
]);

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The URL that sends the person's browser back to the wallet after the
 * step, with the wallet's `state` and the issuer identifier `iss` of the
 * authorization server (RFC 9207), or undefined when the wallet sent no
 * `redirect_uri` or one a browser must not follow: a scheme that runs code
 * or reads local data, or `http:` to a host other than a loopback address.
 */
export function walletReturnUrl(
    walletReturn: { redirectUri?: string; state?: string },
    iss: string,
): string | undefined {
    if (!walletReturn.redirectUri) return undefined;
    let url: URL;
    try {
        url = new URL(walletReturn.redirectUri);
    } catch {
        return undefined;
    }
    if (UNSAFE_SCHEMES.has(url.protocol)) return undefined;
    if (url.protocol === "http:" && !LOOPBACK_HOSTS.has(url.hostname)) {
        return undefined;
    }
    if (walletReturn.state !== undefined) {
        url.searchParams.set("state", walletReturn.state);
    }
    url.searchParams.set("iss", iss);
    return url.toString();
}

/** SHA-256, base64url: how state and browser secrets are stored. */
export function sha256(value: string): string {
    return createHash("sha256").update(value).digest("base64url");
}

/**
 * Name of the cookie that binds an authorization to the browser, derived
 * from its state, so that parallel authorizations in one browser do not
 * replace each other's cookie.
 */
export function authenticSourceCookieName(state: string): string {
    return `eudiplo_as_${sha256(state)
        .slice(0, 22)
        .replace(/[^A-Za-z0-9]/g, "")}`;
}
