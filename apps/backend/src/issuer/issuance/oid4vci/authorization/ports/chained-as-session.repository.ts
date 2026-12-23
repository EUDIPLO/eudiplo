import type {
    ChainedAsSession,
    ChainedAsSessionStatus,
} from "../domain/chained-as-session.js";

export type NewChainedAsSession = Omit<
    ChainedAsSession,
    "createdAt" | "updatedAt"
>;

/**
 * Persistence of chained authorization server sessions. Lookups return
 * `null` when nothing matches; `save` inserts or updates the whole session.
 */
export interface ChainedAsSessionRepository {
    /** Instantiate a session that is persisted by the next `save`. */
    create(session: NewChainedAsSession): ChainedAsSession;
    save(session: ChainedAsSession): Promise<ChainedAsSession>;
    findForTenant(
        tenantId: string,
        id: string,
        status: ChainedAsSessionStatus,
    ): Promise<ChainedAsSession | null>;
    findByUpstreamState(
        tenantId: string,
        upstreamState: string,
        status: ChainedAsSessionStatus,
    ): Promise<ChainedAsSession | null>;
    /**
     * Ends the tenant's session with this ID, in one conditional update and
     * only while it still has `status`: a step that failed must not end a
     * session that a concurrent request moved on meanwhile. `true` when it
     * was ended.
     */
    expireIfStatus(
        tenantId: string,
        id: string,
        status: ChainedAsSessionStatus,
    ): Promise<boolean>;
    /** Authorized session holding this code hash, see `hashAuthorizationCode`. */
    findAuthorizedByCode(
        tenantId: string,
        authorizationCodeHash: string,
    ): Promise<ChainedAsSession | null>;
    /** Session holding this refresh token hash, see `hashRefreshToken`. */
    findByRefreshToken(
        tenantId: string,
        refreshTokenHash: string,
    ): Promise<ChainedAsSession | null>;
    /**
     * Sessions with an issued access token for the tenant's issuance session
     * with this ID (stored as `issuerState`).
     */
    findTokenIssued(
        tenantId: string,
        issuerState: string,
    ): Promise<ChainedAsSession[]>;
    /**
     * Drop the refresh token of the tenant's session with this ID, so that
     * it can no longer refresh; `true` when the session held one.
     */
    revokeRefreshToken(tenantId: string, id: string): Promise<boolean>;
    /**
     * Store what a refresh_token grant changed on the session (its new
     * refresh token among them), only while the session still holds the
     * redeemed refresh token. `false` when it no longer does: the token was
     * revoked or redeemed by a concurrent request, and nothing was stored.
     *
     * Only what a refresh changes is written: `status`, `issuerState`,
     * `accessTokenJti`, `dpopJkt`, `refreshToken`, `refreshTokenExpiresAt`,
     * `expiresAt`, and the upstream identity claims when they were cleared
     * (`null`). A refresh that changes another field must add it here.
     */
    rotateRefreshToken(
        session: ChainedAsSession,
        redeemedRefreshTokenHash: string,
    ): Promise<boolean>;
    /**
     * Delete sessions that expired before `now` and hold no refresh token
     * that is still valid; returns the number deleted.
     */
    deleteExpired(now: Date): Promise<number>;
}

export const CHAINED_AS_SESSION_REPOSITORY = Symbol(
    "CHAINED_AS_SESSION_REPOSITORY",
);
