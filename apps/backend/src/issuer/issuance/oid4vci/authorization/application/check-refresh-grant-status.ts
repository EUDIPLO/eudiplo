import { OAuthError } from "../domain/oauth-error.js";
import { refreshGrantStop } from "../domain/sealed-refresh-grant.js";
import type { RefreshGrantCredentialStatuses } from "../ports/refresh-grant-credential-status.js";

/** No status check: every grant may refresh. */
export const NO_REFRESH_GRANT_STATUSES: RefreshGrantCredentialStatuses = {
    statuses: () => Promise.resolve([]),
    sessionStatuses: () => Promise.resolve([]),
};

/**
 * Refuses the refresh of a sealed grant (`refreshTokenClaims: "token"`)
 * once a credential issued under it is revoked, and while one is suspended,
 * so that a refresh cannot hand out fresh credentials in their place.
 *
 * @throws OAuthError `invalid_grant`
 */
export async function assertRefreshGrantNotStopped(
    statuses: RefreshGrantCredentialStatuses,
    tenantId: string,
    refreshGrantId: string,
): Promise<void> {
    assertNotStopped(await statuses.statuses(tenantId, refreshGrantId));
}

/**
 * The same for a refresh token that renews the credentials of its issuance
 * session (`refreshTokenClaims: "session"`): without it, revoking the
 * credentials of a session would not keep its wallet from fetching valid
 * ones again, from inline claims without any source that could refuse.
 *
 * @throws OAuthError `invalid_grant`
 */
export async function assertSessionRefreshNotStopped(
    statuses: RefreshGrantCredentialStatuses,
    tenantId: string,
    sessionId: string,
): Promise<void> {
    assertNotStopped(await statuses.sessionStatuses(tenantId, sessionId));
}

function assertNotStopped(statuses: readonly number[]): void {
    const stop = refreshGrantStop(statuses);
    if (stop) {
        throw new OAuthError(
            "invalid_grant",
            stop === "revoked"
                ? "The credentials of this refresh_token were revoked"
                : "The credentials of this refresh_token are suspended",
        );
    }
}

/**
 * The refusal of a sealed grant one of whose credential configurations
 * requires approval by now: every renewed batch would wait for an approver
 * again, so the wallet goes through issuance again instead, where the
 * token response then has no refresh token.
 */
export function approvalRequiredForRefresh(): OAuthError {
    return new OAuthError(
        "invalid_grant",
        "A credential configuration of this refresh_token requires approval",
    );
}
