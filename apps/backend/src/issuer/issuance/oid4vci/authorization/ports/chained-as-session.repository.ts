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
        status?: ChainedAsSessionStatus,
    ): Promise<ChainedAsSession | null>;
    /** Session whose authorization code was issued and not yet redeemed. */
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
    /** Session that authorizes the tenant's issuance session with this ID (stored as `issuerState`). */
    findByIssuerState(
        tenantId: string,
        issuerState: string,
    ): Promise<ChainedAsSession | null>;
    /**
     * Drop the refresh token of the tenant's session with this ID, so that
     * it can no longer refresh; `true` when the session held one.
     */
    revokeRefreshToken(tenantId: string, id: string): Promise<boolean>;
    /**
     * Delete sessions that expired before `now` and hold no refresh token
     * that is still valid; returns the number deleted.
     */
    deleteExpired(now: Date): Promise<number>;
}

export const CHAINED_AS_SESSION_REPOSITORY = Symbol(
    "CHAINED_AS_SESSION_REPOSITORY",
);
