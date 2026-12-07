import type { DeferredRejectionReason } from "../domain/deferred-approval.js";
import type { DeferredTransactionStatus } from "../domain/deferred-transaction-status.js";

export const DEFERRED_APPROVAL_SETTINGS = Symbol("DEFERRED_APPROVAL_SETTINGS");
export const DEFERRED_DECISION_LOG = Symbol("DEFERRED_DECISION_LOG");

/** The approval rule of a credential configuration. */
interface ApprovalRule {
    /** Two distinct approvers instead of one. */
    fourEyes?: boolean;
}

export interface DeferredApprovalSettings {
    /** The approval rule of a configuration; null when it needs no approval. */
    approvalFor(
        tenantId: string,
        credentialConfigurationId: string,
    ): Promise<ApprovalRule | null>;
    /**
     * Refuses claims that do not match the configuration's fields, before
     * they wait as a dataset an approver reviews.
     */
    assertClaimsValid(
        tenantId: string,
        credentialConfigurationId: string,
        claims: Record<string, unknown>,
    ): Promise<void>;
}

/** Who made a decision, as the audit log records it. */
export interface DecisionActor {
    type: "user" | "client" | "system";
    id?: string;
    display?: string;
}

/** A decision on a deferred transaction. */
export interface DeferredDecision {
    tenantId: string;
    transactionId: string;
    sessionId: string;
    /** The session's caller reference (`Session.reference`). */
    reference?: string | null;
    credentialConfigurationId: string;
    decision: "approved" | "rejected";
    actor: DecisionActor;
    datasetDigest?: string | null;
    /** Approvals given, including this one, and approvals required. */
    approvals?: { given: number; required: number };
    /** The transaction's status after an approval: `pending`, or the status the issuing approval left. */
    status?: DeferredTransactionStatus;
    reason?: DeferredRejectionReason;
    text?: string;
    requestId?: string;
}

/** Records every decision (approver, time, digest, reason). */
export interface DeferredDecisionLog {
    record(decision: DeferredDecision): Promise<void>;
}
