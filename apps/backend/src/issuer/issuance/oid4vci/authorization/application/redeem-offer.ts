import { SessionNotFound } from "../../../../../session/application/session-errors.js";
import type { SessionStore } from "../../../../../session/application/session-store.js";
import type {
    SessionData,
    SessionUpdate,
} from "../../../../../session/domain/session-data.js";
import { OAuthError, type OAuthErrorCode } from "../domain/oauth-error.js";
import { assertOfferRedeemable } from "../domain/offer-redemption.js";

const NO_LONGER_VALID = "The credential offer is no longer valid";

/**
 * The session of an offer (or of a wallet-initiated issuance) that can still
 * be redeemed.
 *
 * @throws OAuthError with `code` when it was redeemed, cancelled, expired,
 * finished or deleted
 */
export async function redeemableIssuance(
    sessions: Pick<SessionStore, "getForTenant">,
    tenantId: string,
    sessionId: string,
    code: OAuthErrorCode,
): Promise<SessionData> {
    const issuance = await sessions
        .getForTenant(tenantId, sessionId)
        .catch((error: unknown) => {
            if (error instanceof SessionNotFound)
                throw new OAuthError(code, NO_LONGER_VALID);
            throw error;
        });
    assertOfferRedeemable(issuance, new Date(), code);
    return issuance;
}

/**
 * Changes the session of an offer only while the offer can still be redeemed,
 * in one conditional update. Pushed requests, interactive authorizations and
 * code exchanges go through it: whoever knows the offer URI can start an
 * authorization, and it must not change what the wallet that redeemed the
 * offer holds.
 *
 * @throws OAuthError with `code` when the offer can no longer be redeemed
 */
export async function updateRedeemableIssuance(
    sessions: Pick<SessionStore, "getForTenant" | "updateIfUnconsumed">,
    tenantId: string,
    sessionId: string,
    update: SessionUpdate,
    code: OAuthErrorCode,
): Promise<void> {
    if (await sessions.updateIfUnconsumed(tenantId, sessionId, update)) return;
    // Says why, unless it changed again since.
    await redeemableIssuance(sessions, tenantId, sessionId, code);
    throw new OAuthError(code, NO_LONGER_VALID);
}

/**
 * Clears what a person presented in another authorization of the offer. An
 * authorization without a presentation writes it, so that it does not redeem
 * the offer with that person's credentials.
 */
export const NOTHING_PRESENTED: SessionUpdate = {
    // The column is nullable, its type is not.
    credentials: null as never,
    completedPresentationConfigIds: null,
};

/**
 * The credentials the person presented in one authorization, from its own
 * verifier session: several people can present for one offer, and the
 * issuance session must hold those of the one who redeems it.
 *
 * @throws OAuthError with `code` when the verifier session was deleted
 */
export async function presentedCredentials(
    sessions: Pick<SessionStore, "getForTenant">,
    tenantId: string,
    verifierSessionId: string,
    code: OAuthErrorCode,
): Promise<NonNullable<SessionData["credentials"]>> {
    const verifier = await sessions
        .getForTenant(tenantId, verifierSessionId)
        .catch((error: unknown) => {
            if (error instanceof SessionNotFound)
                throw new OAuthError(
                    code,
                    "The presentation of this authorization is no longer available",
                );
            throw error;
        });
    return verifier.credentials ?? [];
}
