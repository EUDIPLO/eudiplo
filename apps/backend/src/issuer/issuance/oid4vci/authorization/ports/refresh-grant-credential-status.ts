/**
 * The status of the credentials a refresh token would renew, which a refresh
 * checks: those of a sealed refresh grant (`refreshTokenClaims: "token"`) or
 * those of the issuance session (`refreshTokenClaims: "session"`).
 */
export interface RefreshGrantCredentialStatuses {
    /**
     * The current status of every credential of the grant that a change
     * other than a renewal left revoked or suspended (0 valid, 1 revoked,
     * 2 suspended, …); empty if there is none.
     */
    statuses(tenantId: string, refreshGrantId: string): Promise<number[]>;

    /** The same for the credentials issued in one issuance session. */
    sessionStatuses(tenantId: string, sessionId: string): Promise<number[]>;
}

export const REFRESH_GRANT_CREDENTIAL_STATUSES = Symbol(
    "REFRESH_GRANT_CREDENTIAL_STATUSES",
);
