/**
 * The status of the credentials issued under a sealed refresh grant
 * (`refreshTokenClaims: "token"`), which a refresh checks.
 */
export interface RefreshGrantCredentialStatuses {
    /**
     * The current status of every credential of the grant that a change
     * other than a renewal left revoked or suspended (0 valid, 1 revoked,
     * 2 suspended, …); empty if there is none.
     */
    statuses(tenantId: string, refreshGrantId: string): Promise<number[]>;
}

export const REFRESH_GRANT_CREDENTIAL_STATUSES = Symbol(
    "REFRESH_GRANT_CREDENTIAL_STATUSES",
);
