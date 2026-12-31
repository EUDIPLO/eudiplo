/** Lifecycle of a chained authorization server session. */
export enum ChainedAsSessionStatus {
    /** PAR received, waiting for the authorization request. */
    PENDING_AUTHORIZE = "pending_authorize",
    /** Redirected to the upstream OIDC provider. */
    PENDING_UPSTREAM_CALLBACK = "pending_upstream_callback",
    /** Waiting for the OID4VP presentation. */
    PENDING_VP_CALLBACK = "pending_vp_callback",
    /** Authorization code issued to the wallet. */
    AUTHORIZED = "authorized",
    /** Access token issued. */
    TOKEN_ISSUED = "token_issued",
    EXPIRED = "expired",
}

/**
 * Wallet session of an authorization server hosted by EUDIPLO in front of an
 * upstream OIDC provider or an OID4VP presentation (chained AS, chained-AS-VP
 * and managed OID4VP authorization servers).
 */
export interface ChainedAsSession {
    id: string;
    tenantId: string;
    status: ChainedAsSessionStatus;
    /**
     * ID of the issuance session this session authorizes (not the
     * `issuer_state` the wallet sent). A wallet-initiated request gets one
     * of its own.
     */
    issuerState: string;
    /**
     * The server that accepted the pushed authorization request: `chained`
     * or `oid4vp:<id>`. Unset on sessions stored before it was recorded.
     */
    authorizationServer?: string | null;
    /**
     * ID of the `chained` entry whose upstream login the session comes from,
     * set once that login is verified. Chained entries share an issuer, so
     * only this tells which one a token comes from. Unset on sessions of
     * other servers and on sessions stored before it was recorded.
     */
    authorizationServerId?: string | null;
    /**
     * `upstream.issuer` of that entry at the login. Kept when the upstream
     * claims are removed: it names the identity provider, not the person.
     */
    authorizationServerUpstream?: string | null;
    /** `upstream.clientId` of that entry at the login. */
    authorizationServerUpstreamClient?: string | null;
    clientId: string;
    redirectUri: string;
    codeChallenge?: string;
    codeChallengeMethod?: string;
    walletState?: string;
    scope?: string;
    authorizationDetails?: Record<string, unknown>[];
    dpopJkt?: string;
    upstreamState?: string;
    upstreamNonce?: string;
    upstreamCodeVerifier?: string;
    vpPresentationConfigId?: string;
    vpResponseCode?: string;
    upstreamIdTokenClaims?: Record<string, unknown> | null;
    upstreamAccessTokenClaims?: Record<string, unknown> | null;
    authorizationCode?: string;
    authorizationCodeExpiresAt?: Date;
    accessTokenJti?: string;
    refreshToken?: string;
    refreshTokenExpiresAt?: Date;
    createdAt: Date;
    updatedAt: Date;
    expiresAt: Date;
}

/**
 * Claim of a chained access token that names the `chained` entry whose
 * upstream login the token comes from.
 */
export const AUTHORIZATION_SERVER_ID_CLAIM = "authorization_server_id";

/**
 * Claim of a chained access token with the `upstream.issuer` that entry had
 * at the login, so that the login does not count for another identity
 * provider configured under the same entry ID later.
 */
export const AUTHORIZATION_SERVER_UPSTREAM_CLAIM =
    "authorization_server_upstream";

/**
 * Claim of a chained access token with the `upstream.clientId` that entry
 * had at the login: clients of one identity provider may admit different
 * users.
 */
export const AUTHORIZATION_SERVER_UPSTREAM_CLIENT_CLAIM =
    "authorization_server_upstream_client";

/** Claims of a chained access token that tell which login it comes from. */
export interface AccessTokenOrigin {
    jti?: unknown;
    upstream_iss?: unknown;
    upstream_sub?: unknown;
}

/**
 * The session an access token was issued for, among the `sessions` that name
 * the same issuance session. An offer redeemed before the token endpoint
 * redeemed it only once can have several, each of another person.
 *
 * A session keeps the ID of its latest token only. A token that a refresh
 * replaced is valid until it expires, so it is matched by the person it names.
 */
export function sessionOfAccessToken(
    sessions: readonly ChainedAsSession[],
    token: AccessTokenOrigin,
): ChainedAsSession | undefined {
    return (
        sessions.find(
            ({ accessTokenJti }) =>
                accessTokenJti !== undefined && accessTokenJti === token.jti,
        ) ??
        sessions.find(
            ({ upstreamIdTokenClaims: person }) =>
                typeof token.upstream_sub === "string" &&
                person?.sub === token.upstream_sub &&
                person.iss === token.upstream_iss,
        )
    );
}

/**
 * Whether `server` accepted the pushed authorization request of `session`.
 * The hosted servers of a tenant share one store, but each applies its own
 * login or presentation, DPoP, wallet attestation and redirect URI rules, so
 * no other server may continue the session. Sessions stored before the server
 * was recorded pass; without an offer, none of them led to a credential.
 */
export function heldByAuthorizationServer(
    session: Pick<ChainedAsSession, "authorizationServer">,
    server: string,
): boolean {
    return (
        !session.authorizationServer || session.authorizationServer === server
    );
}
