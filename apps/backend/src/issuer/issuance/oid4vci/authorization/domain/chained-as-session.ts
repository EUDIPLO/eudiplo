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
