import { unverifiedJwtIssuer } from "../../../../../event-register/domain/jwt-issuer.js";
import type {
    EventRecorder,
    RecordEventInput,
} from "../../../../../event-register/ports/event-recorder.js";
import type { SessionStore } from "../../../../../session/application/session-store.js";
import {
    clientAttestationDiagnosis,
    verifyClientAttestation,
} from "../domain/client-attestation.js";
import { assertOfferRedeemable } from "../domain/offer-redemption.js";

/** The issuance session an event belongs to. */
interface EventSubject {
    id: string;
    reference?: string | null;
}

/**
 * How the event register records a refused attestation. Its `iss` is whatever
 * the sender wrote, so the register, which is never pruned, does not name the
 * wallet provider; only `diagnosis`, which the register leaves out, does. The
 * `reason` is the check's own message and can quote other parts of the request.
 */
export function refusedAttestation(
    error: unknown,
    attestationJwt: string | undefined,
): Pick<RecordEventInput, "type" | "outcome" | "reason" | "diagnosis"> & {
    details: { walletProvider: null };
} {
    return {
        type: "wallet_attestation.checked",
        outcome: "failure",
        reason:
            error instanceof Error
                ? error.message
                : "Client attestation validation failed",
        diagnosis: clientAttestationDiagnosis(error, attestationJwt),
        details: { walletProvider: null },
    };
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
    /** As for {@link verifyClientAttestation}. */
    replay: Parameters<typeof verifyClientAttestation>[3];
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
    replay,
}: RecordedAttestationCheck<T>): Promise<
    (subject: EventSubject) => Promise<void>
> {
    const details = {
        endpoint,
        ...(authorizationServer && { authorizationServer }),
    };
    const status = await verifyClientAttestation(
        endpoint,
        verify,
        context,
        replay,
        async (error) => {
            const subject = await findSubject().catch(() => undefined);
            if (!subject) return;
            const refusal = refusedAttestation(error, attestationJwt);
            await events.recordQuietly({
                tenantId,
                sessionId: subject.id,
                reference: subject.reference ?? null,
                ...refusal,
                details: { ...details, ...refusal.details },
            });
        },
    );
    return async (subject) => {
        if (!attestationJwt) return;
        await events.recordQuietly({
            tenantId,
            sessionId: subject.id,
            reference: subject.reference ?? null,
            type: "wallet_attestation.checked",
            details: {
                ...details,
                walletProvider: unverifiedJwtIssuer(attestationJwt),
                walletInstanceStatus: Boolean(status),
            },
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
