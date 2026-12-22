import type { ExternalAuthorization, SessionData } from "./session-data.js";
import { SessionStatus } from "./session-state.js";

/**
 * Whether the session is bound to the user of the external token: the same
 * issuer and subject redeemed the offer at the same authorization server.
 */
export function isBoundToExternalUser(
    session: Pick<
        SessionData,
        "authorizationServerId" | "externalIssuer" | "externalSubject"
    >,
    authorization: ExternalAuthorization,
): boolean {
    return (
        session.authorizationServerId === authorization.authorizationServerId &&
        session.externalIssuer === authorization.externalIssuer &&
        session.externalSubject === authorization.externalSubject
    );
}

/**
 * Whether a bound session still accepts credential requests of its user. Like
 * the tokens of EUDIPLO's own servers, external ones outlive the offer's
 * expiry and the wallet's notification. A session bound up to 11.3.0 is not
 * marked consumed, so it can be cancelled or expire; it then stays closed.
 * Releases up to then also bound pre-authorized offers.
 */
export function acceptsBoundUser(
    session: Pick<SessionData, "status" | "credentialPayload">,
): boolean {
    return (
        session.credentialPayload?.flow !== "pre_authorized_code" &&
        session.status !== SessionStatus.Cancelled &&
        session.status !== SessionStatus.Expired
    );
}

/**
 * Whether a token of this external server may redeem the offer: one for this
 * server that nobody redeemed yet and that has not expired. The conditional
 * update that binds the user decides between concurrent requests.
 */
export function mayBindExternalUser(
    session: Pick<
        SessionData,
        | "authorizationServerId"
        | "credentialPayload"
        | "externalIssuer"
        | "externalSubject"
        | "status"
        | "consumed"
        | "expiresAt"
    >,
    authorization: ExternalAuthorization,
    now: Date,
): boolean {
    return (
        session.authorizationServerId === authorization.authorizationServerId &&
        // A pre-authorized offer is redeemed with its code and tx_code only.
        // One created up to 11.3.0 may name an external server. Without the
        // offer request, removed with the claims, it is unknown which it is.
        !!session.credentialPayload &&
        session.credentialPayload.flow !== "pre_authorized_code" &&
        // Retention removes the subject of a bound user, not the issuer.
        !session.externalIssuer &&
        !session.externalSubject &&
        !session.consumed &&
        session.status === SessionStatus.Active &&
        !(session.expiresAt && new Date(session.expiresAt) <= now)
    );
}
