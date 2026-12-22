import {
    type ConfigAllowList,
    configAllowListAllows,
} from "../../../../auth/client/domain/config-allow-list.js";
import { SessionNotFound } from "../../../../session/application/session-errors.js";
import type { SessionStore } from "../../../../session/application/session-store.js";
import {
    actorKey,
    addApproval,
    DEFERRED_REJECTION_REASONS,
    DeferredApprovalRefused,
    type DeferredRejectionReason,
    DeferredTransactionChanged,
    isApproved,
} from "../domain/deferred-approval.js";
import type { DeferredTransactionStatus } from "../domain/deferred-transaction-status.js";
import type {
    DecisionActor,
    DeferredDecisionLog,
} from "../ports/deferred-approval.ports.js";
import type {
    DeferredTransactionData,
    DeferredTransactionRepository,
} from "../ports/deferred-transaction.repository.js";
import type { IssueDeferredCredential } from "./issue-deferred-credential.js";

interface DecisionInput {
    tenantId: string;
    transactionId: string;
    actor: DecisionActor;
    /** See `CompleteDeferredCredentialInput`. */
    allowedCredentialConfigurationIds?: ConfigAllowList;
    requestId?: string;
}

export interface ApproveDeferredCredentialInput extends DecisionInput {
    /** The dataset digest the approver reviewed. */
    datasetDigest: string;
}

export interface RejectDeferredCredentialInput extends DecisionInput {
    reason: DeferredRejectionReason;
    text?: string;
}

/**
 * Approves a pending transaction for the dataset the approver reviewed.
 * The approval that completes the required number issues the credential;
 * an earlier one only counts. Every approval is recorded.
 */
export class ApproveDeferredCredential {
    constructor(
        private readonly transactions: Pick<
            DeferredTransactionRepository,
            "findPending" | "recordApprovals"
        >,
        private readonly sessions: Pick<SessionStore, "getForTenant">,
        private readonly issue: Pick<IssueDeferredCredential, "execute">,
        private readonly decisions: DeferredDecisionLog,
        private readonly now: () => Date = () => new Date(),
    ) {}

    async execute(
        input: ApproveDeferredCredentialInput,
    ): Promise<DeferredTransactionData | null> {
        const transaction = await findAllowedPending(this.transactions, input);
        if (!transaction) return null;

        const approver = requireActorKey(input.actor);
        const session = await this.sessions.getForTenant(
            transaction.tenantId,
            transaction.sessionId,
        );
        const state = {
            datasetDigest: transaction.datasetDigest,
            approvalsRequired: transaction.approvalsRequired ?? 0,
            approvals: transaction.approvals ?? [],
            offerCreatedBy: session.createdBy,
        };
        const approvals = addApproval(state, {
            approver,
            approverDisplay: input.actor.display,
            approvedAt: this.now().toISOString(),
            datasetDigest: input.datasetDigest,
        });
        const recorded = await this.transactions.recordApprovals(
            input.tenantId,
            input.transactionId,
            transaction.revision ?? 0,
            approvals,
        );
        if (!recorded) throw new DeferredTransactionChanged();

        const revision = (transaction.revision ?? 0) + 1;
        const updated = { ...transaction, approvals, revision };
        const record = (status: DeferredTransactionStatus) =>
            this.decisions.record({
                tenantId: transaction.tenantId,
                transactionId: transaction.transactionId,
                sessionId: transaction.sessionId,
                reference: session.reference ?? null,
                credentialConfigurationId:
                    transaction.credentialConfigurationId,
                decision: "approved",
                actor: input.actor,
                datasetDigest: input.datasetDigest,
                approvals: {
                    given: approvals.length,
                    required: state.approvalsRequired,
                },
                requestId: input.requestId,
                status,
            });
        if (!isApproved({ ...state, approvals })) {
            await record(updated.status);
            return updated;
        }
        let issued: DeferredTransactionData;
        try {
            // Written only while the transaction is pending at `revision`, so
            // a concurrent rejection or new dataset wins.
            issued = await this.issue.execute(
                updated,
                transaction.claims ?? {},
                transaction.claimsValidUntil ?? undefined,
            );
        } catch (error) {
            // Not issued, for example because the signing certificate ends
            // too early: the last approval is withdrawn, so the transaction
            // can be approved again once the cause is fixed. Nothing is
            // recorded for an approval that did not take effect. When the
            // revision moved meanwhile (a rejection or a new dataset), that
            // newer state already dropped the approval, so the result is
            // not checked.
            await this.transactions.recordApprovals(
                input.tenantId,
                input.transactionId,
                revision,
                transaction.approvals ?? [],
            );
            throw error;
        }
        await record(issued.status);
        return issued;
    }
}

/**
 * Rejects a pending transaction with a coded reason. The wallet receives
 * `credential_request_denied` with the reason's description; the free text
 * is only recorded.
 */
export class RejectDeferredCredential {
    constructor(
        private readonly transactions: Pick<
            DeferredTransactionRepository,
            "findPending" | "markRejected" | "find"
        >,
        private readonly sessions: Pick<SessionStore, "getForTenant">,
        private readonly decisions: DeferredDecisionLog,
    ) {}

    async execute(
        input: RejectDeferredCredentialInput,
    ): Promise<DeferredTransactionData | null> {
        const transaction = await findAllowedPending(this.transactions, input);
        if (!transaction) return null;
        const decidedBy = requireActorKey(input.actor);

        const rejected = await this.transactions.markRejected(
            input.tenantId,
            input.transactionId,
            {
                reason: input.reason,
                text: input.text,
                decidedBy,
                walletMessage: DEFERRED_REJECTION_REASONS[input.reason],
            },
        );
        if (!rejected) throw new DeferredTransactionChanged();

        // The rejection has taken effect: a session removed by retention
        // only leaves the record without its reference.
        const session = await this.sessions
            .getForTenant(transaction.tenantId, transaction.sessionId)
            .catch((error: unknown) => {
                if (error instanceof SessionNotFound) return null;
                throw error;
            });
        await this.decisions.record({
            tenantId: transaction.tenantId,
            transactionId: transaction.transactionId,
            sessionId: transaction.sessionId,
            reference: session?.reference ?? null,
            credentialConfigurationId: transaction.credentialConfigurationId,
            decision: "rejected",
            actor: input.actor,
            datasetDigest: transaction.datasetDigest,
            reason: input.reason,
            text: input.text,
            requestId: input.requestId,
        });

        return this.transactions.find(input.tenantId, input.transactionId);
    }
}

/** Decisions are recorded with who made them; an actor without ID cannot decide. */
function requireActorKey(actor: DecisionActor): string {
    const key = actorKey(actor);
    if (!key) {
        throw new DeferredApprovalRefused(
            "approver_unknown",
            "The decision cannot be recorded: the token names neither a user nor a client",
        );
    }
    return key;
}

async function findAllowedPending(
    transactions: Pick<DeferredTransactionRepository, "findPending">,
    input: DecisionInput,
): Promise<DeferredTransactionData | null> {
    const transaction = await transactions.findPending(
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
    return transaction;
}
