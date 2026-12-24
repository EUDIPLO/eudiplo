import {
    type ConfigAllowList,
    configAllowListAllows,
} from "../../../../auth/client/domain/config-allow-list.js";
import { configuredReason } from "../../../../event-register/domain/event-reasons.js";
import {
    type EventRecorder,
    NO_EVENTS,
} from "../../../../event-register/ports/event-recorder.js";
import type { SessionStore } from "../../../../session/application/session-store.js";
import type { CheckSubjectBinding } from "../../../configuration/credentials/application/check-subject-binding.js";
import { sourceValidityOpen } from "../../../configuration/credentials/domain/maintenance-period.js";
import {
    assertSourceSession,
    SubjectBindingRejected,
} from "../../../configuration/credentials/domain/subject-binding.js";
import {
    approvalsRequired,
    DeferredTransactionChanged,
    datasetDigest,
} from "../domain/deferred-approval.js";
import type { DeferredApprovalSettings } from "../ports/deferred-approval.ports.js";
import type {
    DeferredTransactionData,
    DeferredTransactionRepository,
} from "../ports/deferred-transaction.repository.js";
import {
    type DeferredTransactionEvents,
    NO_DEFERRED_TRANSACTION_EVENTS,
} from "../ports/deferred-transaction-events.js";
import type { IssueDeferredCredential } from "./issue-deferred-credential.js";

export interface CompleteDeferredCredentialInput {
    tenantId: string;
    transactionId: string;
    claims: Record<string, unknown>;
    /** When the claims stop being valid; the credential expires then at the latest. */
    validUntil?: Date;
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

/** The `valid_until` of a completion has passed: a mistake of the caller. */
export class CompletedClaimsNoLongerValid extends Error {
    constructor() {
        super("valid_until, rounded down to the hour, must be in the future");
        this.name = "CompletedClaimsNoLongerValid";
    }
}

/**
 * Completes a pending transaction with its claims. The claims are checked
 * against the subject-binding rule first: `reject` fails the transaction,
 * `defer` holds the claims for review. When the credential configuration
 * requires approval, or the claims are held for review, they are stored as
 * the dataset to approve and the transaction stays pending; any approvals
 * given for an earlier dataset are dropped. Otherwise the credential is
 * issued.
 */
export class CompleteDeferredCredential {
    constructor(
        private readonly transactions: Pick<
            DeferredTransactionRepository,
            "findPending" | "storeDataset" | "markFailed"
        >,
        private readonly sessions: Pick<SessionStore, "getForTenant">,
        private readonly approvalSettings: DeferredApprovalSettings,
        private readonly issue: Pick<IssueDeferredCredential, "execute">,
        private readonly subjectBinding: Pick<CheckSubjectBinding, "execute">,
        private readonly events: EventRecorder = NO_EVENTS,
        private readonly transactionEvents: DeferredTransactionEvents = NO_DEFERRED_TRANSACTION_EVENTS,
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
        // Refused before anything is stored; the transaction stays pending.
        if (!sourceValidityOpen(input.validUntil))
            throw new CompletedClaimsNoLongerValid();

        const session = await this.sessions.getForTenant(
            transaction.tenantId,
            transaction.sessionId,
        );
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
                    transaction,
                    session.reference ?? null,
                    `${error.code}: ${error.message}`,
                );
            throw error;
        }

        const rule = await this.approvalSettings.approvalFor(
            transaction.tenantId,
            transaction.credentialConfigurationId,
        );
        // A transaction deferred for approval keeps needing it, even if the
        // configuration dropped the rule in between; claims the
        // subject-binding check held for review need at least one approval.
        // Once claims were held, later claims need approval too.
        const required = Math.max(
            rule ? approvalsRequired(rule) : 0,
            transaction.approvalsRequired ?? 0,
            record?.action === "defer" ? 1 : 0,
        );
        if (required === 0)
            return this.issue.execute(
                transaction,
                input.claims,
                input.validUntil,
            );

        // Checked now rather than at the last approval, so approvers only
        // review data that can be issued.
        await this.approvalSettings.assertClaimsValid(
            transaction.tenantId,
            transaction.credentialConfigurationId,
            input.claims,
        );
        const digest = datasetDigest({
            credentialConfigurationId: transaction.credentialConfigurationId,
            claims: input.claims,
            validUntil: input.validUntil,
            holderCnf: transaction.holderCnf,
        });
        const stored = await this.transactions.storeDataset(
            input.tenantId,
            input.transactionId,
            transaction.revision ?? 0,
            {
                claims: input.claims,
                claimsValidUntil: input.validUntil ?? null,
                datasetDigest: digest,
                approvalsRequired: required,
            },
        );
        if (!stored) throw new DeferredTransactionChanged();
        const updated = await this.transactions.findPending(
            input.tenantId,
            input.transactionId,
        );
        // Decided or expired right after the dataset was stored.
        if (!updated) throw new DeferredTransactionChanged();
        return updated;
    }

    /**
     * Marks the transaction failed and records that, unless it changed in
     * the meantime. The wallet receives `reason` (OID4VCI 1.0 Section 9.3).
     */
    private async fail(
        transaction: DeferredTransactionData,
        reference: string | null,
        reason: string,
    ): Promise<DeferredTransactionData> {
        const failed = await this.transactions.markFailed(
            transaction.tenantId,
            transaction.transactionId,
            reason,
            transaction.revision ?? 0,
        );
        if (!failed) throw new DeferredTransactionChanged();
        await this.events.recordQuietly({
            tenantId: transaction.tenantId,
            sessionId: transaction.sessionId,
            reference,
            type: "deferred.failed",
            outcome: "failure",
            // The code and message of a subject-binding result.
            reason: configuredReason(reason),
            details: {
                transactionId: transaction.transactionId,
                credentialConfigurationId:
                    transaction.credentialConfigurationId,
            },
        });
        await this.transactionEvents.publish({
            tenantId: transaction.tenantId,
            sessionId: transaction.sessionId,
            transactionId: transaction.transactionId,
            credentialConfigurationId: transaction.credentialConfigurationId,
            change: "failed",
            changedAt: new Date(),
            reason,
        });
        return failed;
    }
}
