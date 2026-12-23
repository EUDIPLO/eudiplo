import { randomBytes } from "node:crypto";
import {
    STATUS_REVOKED,
    STATUS_VALID,
} from "../../../../status-list/domain/status-value.js";
import type { WalletUnitReference } from "../../../../status-list/domain/wallet-unit-reference.js";

/**
 * What a sealed refresh token carries (`refreshTokenClaims: "token"`): the
 * claims the token endpoint resolved for every granted credential
 * configuration and the bindings a refresh checks, so that a refresh issues
 * a new batch without the issuance session. The token is encrypted to a key
 * only EUDIPLO holds, so the wallet can neither read nor change it.
 *
 * It holds no access to anything by itself: a refresh also needs the grant
 * record (built-in) or the chained authorization session (chained, OID4VP)
 * the token names, which hold no claims.
 */
export interface SealedRefreshGrant {
    /** Format version. */
    v: 1;
    /** Grant ID: the record (built-in) or chained session (chained, OID4VP) of the grant. */
    gid: string;
    /** Token ID: identifies this token among the rotations of the grant. */
    jti: string;
    /** Tenant ID. */
    tid: string;
    /** `built-in`, `chained`, or the ID of the OID4VP authorization server entry prefixed with `oid4vp:`. */
    srv: string;
    /** Expiry of the grant, in seconds since the epoch; refreshing keeps it. */
    exp: number;
    /** Offer flow of the first issuance; decides the token response's `authorization_details`. */
    flow?: "authorization_code" | "pre_authorized_code";
    /** `client_id` the grant was issued to. */
    cid?: string;
    /** Thumbprint of the DPoP key the grant is bound to. */
    dpop_jkt?: string;
    /** Thumbprint of the wallet instance key of the client attestation. */
    client_key_jkt?: string;
    /** Caller reference of the offer; never personal data. */
    ref?: string;
    /** Credential configurations the grant covers. */
    cfg: string[];
    /** Configurations the wallet named in `authorization_details`. */
    req?: string[];
    /** Claims per credential configuration, as resolved at the first token request. */
    claims: Record<string, Record<string, unknown>>;
    /** `valid_until` (ISO 8601) of the claims per credential configuration, where the source gave one. */
    vu?: Record<string, string>;
    /** Presentation configurations completed before issuance, for issuance policies. */
    cpc?: string[];
    /** Credential lifetime in seconds per credential configuration, as offered. */
    lt?: Record<string, number>;
    /** Webhook endpoint that receives the notifications of the session. */
    wh?: string;
    /**
     * Status entries of the wallet attestation of the first token request,
     * so that renewed credentials are revoked with the wallet unit too.
     */
    wis?: WalletUnitReference;
}

/** Authorization server name of the built-in entry in a sealed grant. */
export const BUILT_IN_SERVER = "built-in";

/** Authorization server name of the chained entry in a sealed grant. */
export const CHAINED_SERVER = "chained";

/** Names an OID4VP-based server in grants and authorization sessions. */
export const oid4vpServer = (id: string): string => `oid4vp:${id}`;

/**
 * Whether a refresh token has the shape of a sealed token, a compact JWE
 * (five dot-separated parts). Opaque refresh tokens are base64url without
 * dots, so the two never mix.
 */
export function looksSealed(refreshToken: string): boolean {
    return refreshToken.split(".").length === 5;
}

/** A new random token ID. */
export function newTokenId(): string {
    return randomBytes(16).toString("base64url");
}

/** Value stored in place of a token ID, as for refresh tokens. */
export { hashRefreshToken as hashTokenId } from "./token-grant-rules.js";

/**
 * Longest sealed refresh token EUDIPLO hands out: the wallet sends it back in
 * a form body, which the token endpoint accepts up to 100 kB. Claims that
 * would make the token longer (large images, many configurations) are not
 * sealed, and the token response has no refresh token.
 */
export const MAX_SEALED_REFRESH_TOKEN_LENGTH = 64 * 1024;

/** Whether a sealed refresh token fits a token request. */
export function fitsTokenRequest(token: string): boolean {
    return token.length <= MAX_SEALED_REFRESH_TOKEN_LENGTH;
}

/**
 * Why a refresh, or a further credential request of the session, is refused,
 * given the current status of the credentials of
 * the sealed grant, or of the issuance session of a refresh token without
 * claims, that a change other than a renewal left
 * revoked or suspended (`StatusMapping.holdsRefreshGrant`): `revoked` once
 * any of them is revoked, `suspended` while any is suspended (or carries
 * another non-zero status), `undefined` when the grant may refresh.
 */
export function refreshGrantStop(
    statuses: readonly number[],
): "revoked" | "suspended" | undefined {
    const stopping = statuses.filter((status) => status !== STATUS_VALID);
    if (stopping.includes(STATUS_REVOKED)) return "revoked";
    return stopping.length > 0 ? "suspended" : undefined;
}

/** Whether a sealed grant has expired at `now`. */
export function sealedGrantExpired(
    grant: Pick<SealedRefreshGrant, "exp">,
    now: Date,
): boolean {
    return grant.exp * 1000 <= now.getTime();
}

/** Shape check of an opened token; anything else is not a sealed grant. */
export function isSealedRefreshGrant(
    value: unknown,
): value is SealedRefreshGrant {
    if (typeof value !== "object" || value === null) return false;
    const grant = value as Partial<SealedRefreshGrant>;
    return (
        grant.v === 1 &&
        typeof grant.gid === "string" &&
        typeof grant.jti === "string" &&
        typeof grant.tid === "string" &&
        typeof grant.srv === "string" &&
        typeof grant.exp === "number" &&
        Array.isArray(grant.cfg) &&
        grant.cfg.every((id) => typeof id === "string") &&
        typeof grant.claims === "object" &&
        grant.claims !== null &&
        !Array.isArray(grant.claims) &&
        Object.values(grant.claims).every(
            (claims) =>
                typeof claims === "object" &&
                claims !== null &&
                !Array.isArray(claims),
        )
    );
}
