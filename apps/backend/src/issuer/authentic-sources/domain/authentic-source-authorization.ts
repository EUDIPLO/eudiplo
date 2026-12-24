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

/** The OAuth error codes a wallet can get from the step. */
export type WalletError = "access_denied" | "server_error";

/** Where the person's browser returns to the wallet after the step. */
export interface WalletReturn {
    redirectUri?: string;
    state?: string;
    /** The interactive authorization session the wallet continues. */
    authSession?: string;
}

/**
 * The authorization step failed: the state is unknown or used, the browser
 * is not the one that started it, the authorization server refused, or its
 * answer could not be verified. The message reaches the person's browser
 * and names no secret.
 */
export class AuthenticSourceAuthorizationFailed extends Error {
    /**
     * Where the browser returns to the wallet with the error, once the
     * authorization is known; undefined before that.
     */
    readonly walletReturn?: WalletReturn;
    /**
     * The OAuth error the wallet gets (RFC 6749 Section 4.1.2.1):
     * `access_denied` for a refusal, `server_error` when the issuer or the
     * authentic source failed.
     */
    readonly walletError: WalletError;
    /** The authorization that failed, for the log; undefined while unknown. */
    readonly authorization?: { sessionId: string; sourceId: string };

    constructor(
        message: string,
        options?: {
            cause?: unknown;
            walletReturn?: WalletReturn;
            walletError?: WalletError;
            authorization?: { sessionId: string; sourceId: string };
        },
    ) {
        super(message, options);
        this.name = "AuthenticSourceAuthorizationFailed";
        this.walletReturn = options?.walletReturn;
        this.walletError = options?.walletError ?? "access_denied";
        this.authorization = options?.authorization;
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
 * step, with the wallet's `state`, its `auth_session` and the issuer
 * identifier `iss` of the authorization server (RFC 9207), plus `params`
 * (an error; then without `auth_session`, which tells the wallet to
 * continue), or undefined when the wallet sent no `redirect_uri` or one a
 * browser must not follow: not an absolute URL, a scheme that runs code or
 * reads local data, or `http:` to a host other than a loopback address.
 */
export function walletReturnUrl(
    walletReturn: WalletReturn,
    iss: string,
    params: Record<string, string> = {},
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
    for (const [key, value] of Object.entries(params)) {
        url.searchParams.set(key, value);
    }
    if (walletReturn.state !== undefined) {
        url.searchParams.set("state", walletReturn.state);
    }
    if (walletReturn.authSession !== undefined && !("error" in params)) {
        url.searchParams.set("auth_session", walletReturn.authSession);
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
