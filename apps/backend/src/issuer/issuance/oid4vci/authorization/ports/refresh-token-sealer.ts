import type { SealedRefreshGrant } from "../domain/sealed-refresh-grant.js";

/**
 * Seals refresh tokens that carry their grant (`refreshTokenClaims:
 * "token"`): encrypted and integrity-protected under a key only EUDIPLO
 * holds, bound to the tenant.
 */
export interface RefreshTokenSealer {
    seal(grant: SealedRefreshGrant): Promise<string>;
    /**
     * The grant of a sealed token of the tenant; `undefined` when the token
     * is not one, was sealed for another tenant or under another key, or was
     * changed.
     */
    open(
        tenantId: string,
        refreshToken: string,
    ): Promise<SealedRefreshGrant | undefined>;
}

export const REFRESH_TOKEN_SEALER = Symbol("REFRESH_TOKEN_SEALER");
