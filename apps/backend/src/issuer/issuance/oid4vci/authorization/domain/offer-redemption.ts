import type { SessionData } from "../../../../../session/domain/session-data.js";
import { SessionStatus } from "../../../../../session/domain/session-state.js";
import {
    assertSessionUsable,
    SessionNotUsable,
} from "../../../../../session/domain/session-usability.js";
import { OAuthError, type OAuthErrorCode } from "./oauth-error.js";

/**
 * Whether an authorization request at the EUDIPLO authorization server entry
 * `serverId` may redeem the offer. Every endpoint that accepts an
 * `issuer_state` checks it: the value is part of the offer URI, so whoever
 * sees the URI can send it to any server of the tenant.
 *
 * - A pre-authorized offer is redeemed only with its code and `tx_code`,
 *   whatever server its session names (up to 11.3.0 that could be another than
 *   the built-in one).
 * - Any other offer is redeemed at its own server, whose login or
 *   presentation it asks for. Entry IDs are compared, not issuer URLs, which
 *   all chained entries share. An entry that was renamed or removed since
 *   matches none.
 * - An offer whose request was removed with the session's claims no longer
 *   says which of the two it is.
 *
 * A session that names no server is not bound to one: it is older than the
 * binding.
 */
export function mayAuthorizeOffer(
    session: Pick<SessionData, "authorizationServerId" | "credentialPayload">,
    serverId: string | undefined,
): boolean {
    const { authorizationServerId, credentialPayload: offer } = session;
    if (offer?.flow === "pre_authorized_code") return false;
    if (!authorizationServerId) return true;
    if (!offer) return false;
    // Up to 11.3.0, the session of an offer that names its server stored the
    // issuer URL instead of the entry ID.
    return (offer.authorization_server || authorizationServerId) === serverId;
}

/**
 * Rejects redeeming a credential offer (PAR with `issuer_state`, the
 * authorization endpoint, the code exchange) once a wallet redeemed it, the
 * offer lifetime passed or the session is finished. Tokens already issued are
 * not affected.
 * @throws OAuthError with the given error code
 */
export function assertOfferRedeemable(
    session: Pick<
        SessionData,
        "status" | "expiresAt" | "consumed" | "requestedConfigurationIds"
    >,
    now: Date,
    code: OAuthErrorCode,
): void {
    // A wallet that started without an offer never had one.
    const subject = session.requestedConfigurationIds
        ? "authorization request"
        : "credential offer";
    if (session.consumed)
        throw new OAuthError(code, `The ${subject} has already been used`);
    try {
        assertSessionUsable(session, now);
    } catch (error) {
        if (!(error instanceof SessionNotUsable)) throw error;
        throw new OAuthError(
            code,
            error.reason === SessionStatus.Expired
                ? `The ${subject} has expired`
                : `The ${subject} is no longer valid`,
        );
    }
}
