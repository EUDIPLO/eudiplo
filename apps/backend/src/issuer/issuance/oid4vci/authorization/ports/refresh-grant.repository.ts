/**
 * A refresh grant of the built-in authorization server whose refresh token
 * carries the claims (`refreshTokenClaims: "token"`): no claims, no
 * personal data.
 */
export interface RefreshGrant {
    id: string;
    tenantId: string;
    /** SHA-256 of the ID of the current token, see `hashTokenId`. */
    tokenIdHash: string;
    expiresAt: Date;
}

/** Persistence of {@link RefreshGrant}s. */
export interface RefreshGrantRepository {
    create(grant: RefreshGrant): Promise<void>;
    /**
     * The grant of the tenant with this ID whose current token has this ID
     * hash and that has not expired at `now`; `null` otherwise.
     */
    findActive(
        tenantId: string,
        id: string,
        tokenIdHash: string,
        now: Date,
    ): Promise<RefreshGrant | null>;
    /**
     * Delete the tenant's grant with this ID, so that its token can no
     * longer refresh; `true` when there was one.
     */
    delete(tenantId: string, id: string): Promise<boolean>;
    /** Delete grants that expired before `now`; returns the number deleted. */
    deleteExpired(now: Date): Promise<number>;
}

export const REFRESH_GRANT_REPOSITORY = Symbol("REFRESH_GRANT_REPOSITORY");
