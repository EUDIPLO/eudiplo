import type { Jwk } from "@owf/jose";
import {
    type ConfigAllowList,
    configAllowListAllows,
} from "../../../../auth/client/domain/config-allow-list.js";
import {
    type EventRecorder,
    NO_EVENTS,
    type RecordEventInput,
} from "../../../../event-register/ports/event-recorder.js";
import type { SessionStore } from "../../../../session/application/session-store.js";
import type { CheckSubjectBinding } from "../../../configuration/credentials/application/check-subject-binding.js";
import { CredentialLifetimeExhausted } from "../../../configuration/credentials/domain/maintenance-period.js";
import {
    assertSourceSession,
    SubjectBindingRejected,
    subjectBindingReason,
} from "../../../configuration/credentials/domain/subject-binding.js";
import type {
    DeferredCredentialIssuer,
    DeferredTransactionData,
    DeferredTransactionRepository,
} from "../ports/deferred-transaction.repository.js";

export interface CompleteDeferredCredentialInput {
    tenantId: string;
    transactionId: string;
    claims: Record<string, unknown>;
    /**
     * Session ID the caller names for the claims. Refused when it is not the
     * transaction's session; required when the credential configuration has
     * a subject-binding rule.
     */
    session?: string;
    /**
     * The credential configurations the caller is limited to
     * (`allowedIssuanceConfigs`): a transaction of another one is treated as
     * missing. Null or absent is no limit; an empty list allows none.
     */
    allowedCredentialConfigurationIds?: ConfigAllowList;
}

/**
 * The subject-binding check of the completed claims ended in `defer`: the
 * transaction stays pending for a review.
 */
export class DeferredCompletionHeldForReview extends Error {
    constructor(reason: string) {
        super(`${reason}. The transaction stays pending for review.`);
        this.name = "DeferredCompletionHeldForReview";
    }
}

export class CompleteDeferredCredential {
    constructor(
        private readonly transactions: Pick<
            DeferredTransactionRepository,
            "findPending" | "markReady" | "markFailed"
        >,
        private readonly sessions: Pick<SessionStore, "getForTenant">,
        private readonly issuer: DeferredCredentialIssuer,
        private readonly subjectBinding: Pick<CheckSubjectBinding, "execute">,
        private readonly events: EventRecorder = NO_EVENTS,
    ) {}

    async execute(
        input: CompleteDeferredCredentialInput,
    ): Promise<DeferredTransactionData | null> {
        const transaction = await this.transactions.findPending(
            input.tenantId,
            input.transactionId,
        );
        if (
            !transaction ||
            !configAllowListAllows(
                input.allowedCredentialConfigurationIds,
                transaction.credentialConfigurationId,
            )
        )
            return null;

        const session = await this.sessions.getForTenant(
            transaction.tenantId,
            transaction.sessionId,
        );
        const event = {
            tenantId: transaction.tenantId,
            sessionId: transaction.sessionId,
            reference: session.reference ?? null,
            details: {
                transactionId: input.transactionId,
                credentialConfigurationId:
                    transaction.credentialConfigurationId,
            },
        };
        // Claims for another session are refused before they are compared;
        // the transaction stays pending.
        assertSourceSession(session.id, input.session, false);
        let record: Awaited<ReturnType<CheckSubjectBinding["execute"]>>;
        try {
            record = await this.subjectBinding.execute({
                session,
                credentialConfigurationId:
                    transaction.credentialConfigurationId,
                claims: input.claims,
                stage: "deferred_completion",
                sourceAnswer: { session: input.session },
            });
        } catch (error) {
            // The wallet learns that the credential will not be issued.
            if (error instanceof SubjectBindingRejected)
                return this.fail(
                    input,
                    event,
                    `${error.code}: ${error.message}`,
                );
            throw error;
        }
        if (record?.action === "defer")
            throw new DeferredCompletionHeldForReview(
                subjectBindingReason(record),
            );
        let credential: string;
        try {
            credential = await this.issuer.issue(
                transaction.credentialConfigurationId,
                (transaction.holderCnf as Jwk | null) ?? undefined,
                session,
                input.claims,
                transaction.issuanceSetId ?? undefined,
                transaction.walletUnit ?? undefined,
            );
        } catch (error) {
            // The status maintenance period of the attestations ended while
            // the transaction was pending: the credential can no longer be
            // issued, so the wallet is told (OID4VCI 1.0 Section 9.3).
            if (error instanceof CredentialLifetimeExhausted)
                return this.fail(input, event, error.message);
            throw error;
        }

        const ready = await this.transactions.markReady(
            input.tenantId,
            input.transactionId,
            credential,
        );
        if (ready)
            await this.events.recordQuietly({
                ...event,
                type: "deferred.completed",
            });
        return ready;
    }

    /**
     * Marks the transaction failed and records that, unless it was no longer
     * pending. The wallet receives `reason` (OID4VCI 1.0 Section 9.3).
     */
    private async fail(
        input: CompleteDeferredCredentialInput,
        event: Omit<RecordEventInput, "type">,
        reason: string,
    ): Promise<DeferredTransactionData | null> {
        const failed = await this.transactions.markFailed(
            input.tenantId,
            input.transactionId,
            reason,
        );
        if (failed)
            await this.events.recordQuietly({
                ...event,
                type: "deferred.failed",
                outcome: "failure",
                reason,
            });
        return failed;
    }
}
