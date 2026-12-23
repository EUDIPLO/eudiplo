import { unverifiedJwtIssuer } from "../../../../../event-register/domain/jwt-issuer.js";
import type { EventRecorder } from "../../../../../event-register/ports/event-recorder.js";
import type { SessionStore } from "../../../../../session/application/session-store.js";
import {
    clientAttestationFailureReason,
    verifyClientAttestation,
} from "../domain/client-attestation.js";
import { assertOfferRedeemable } from "../domain/offer-redemption.js";

/** The issuance session an event belongs to. */
interface EventSubject {
    id: string;
    reference?: string | null;
}

interface RecordedAttestationCheck<T> {
    events: EventRecorder;
    tenantId: string;
    endpoint: "par" | "token";
    /** As in `token.issued`; unset for the built-in server. */
    authorizationServer?: "chained" | "presentation";
    attestationJwt: string | undefined;
    verify: () => Promise<T>;
    /**
     * Finds the issuance session of a refused request, which is refused
     * before its session is resolved. Errors count as no session.
     */
    findSubject: () => Promise<EventSubject | undefined>;
    /** Names the tenant and server in the log entry. */
    context: string;
}

/**
 * {@link verifyClientAttestation} with the outcome in the event register, as
 * at the built-in token endpoint. A refusal is recorded when the request
 * names a known issuance session.
 *
 * @returns Records the accepted attestation; call it once the request
 * succeeded and its issuance session is known, but only where a wallet cannot
 * repeat the request without limit: successes are not capped per session
 */
export async function verifyRecordedClientAttestation<T>({
    events,
    tenantId,
    endpoint,
    authorizationServer,
    attestationJwt,
    verify,
    findSubject,
    context,
}: RecordedAttestationCheck<T>): Promise<
    (subject: EventSubject) => Promise<void>
> {
    const details = {
        endpoint,
        walletProvider: unverifiedJwtIssuer(attestationJwt),
        ...(authorizationServer && { authorizationServer }),
    };
    const status = await verifyClientAttestation(
        endpoint,
        async () => {
            try {
                return await verify();
            } catch (error) {
                const subject = await findSubject().catch(() => undefined);
                if (subject)
                    await events.recordQuietly({
                        tenantId,
                        sessionId: subject.id,
                        reference: subject.reference ?? null,
                        type: "wallet_attestation.checked",
                        outcome: "failure",
                        reason:
                            error instanceof Error
                                ? error.message
                                : "Client attestation validation failed",
                        diagnosis: clientAttestationFailureReason(error),
                        details,
                    });
                throw error;
            }
        },
        context,
    );
    return async (subject) => {
        if (!attestationJwt) return;
        await events.recordQuietly({
            tenantId,
            sessionId: subject.id,
            reference: subject.reference ?? null,
            type: "wallet_attestation.checked",
            details: { ...details, walletInstanceStatus: Boolean(status) },
        });
    };
}

/**
 * The issuance session a pushed authorization request names with its
 * `issuer_state`, while its offer can be redeemed: a spent offer has nothing
 * left to record.
 */
export async function offerOfPushedRequest(
    sessions: Pick<SessionStore, "getIssuanceForWalletReference">,
    tenantId: string,
    issuerState: string | undefined,
): Promise<EventSubject | undefined> {
    if (!issuerState) return undefined;
    const session = await sessions.getIssuanceForWalletReference(
        tenantId,
        issuerState,
    );
    assertOfferRedeemable(session, new Date(), "invalid_request");
    return session;
}
