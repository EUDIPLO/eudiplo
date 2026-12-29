import type { CredentialClaimsResult } from "../../../configuration/credentials/domain/credential-claims.js";
import type { DeferredTransactionStatus } from "./deferred-transaction-status.js";

/**
 * A change of a deferred transaction (OID4VCI 1.0 Section 9) that EUDIPLO
 * reports to the backend: the transaction was created, its credential was
 * issued, it failed, an approver decided on it, or the wallet fetched the
 * credential. Published after the change was stored. Carries identifiers
 * and outcomes only, never claim values.
 */
export interface DeferredTransactionEvent {
    tenantId: string;
    sessionId: string;
    /** The OID4VCI `transaction_id` the wallet received. */
    transactionId: string;
    credentialConfigurationId: string;
    change: DeferredTransactionChange;
    changedAt: Date;
    /** Why the credential was deferred; set when the transaction was created. */
    cause?: DeferralCause;
    /** Polling interval given to the wallet, for `pending`. */
    interval?: number;
    /** When the transaction expires, for `pending`. */
    expiresAt?: Date;
    /**
     * Why the transaction failed (the wallet receives it as
     * `error_description`, limited to the characters OID4VCI allows), or the
     * rejection reason code.
     */
    reason?: string;
    /** Approvals given and required, for `approved`. */
    approvals?: { given: number; required: number };
    /**
     * The transaction's status after the change, when it is not implied by
     * the change: for `approved`, `pending`, or the status the issuing
     * approval left.
     */
    status?: DeferredTransactionStatus;
}

/** What happened to the transaction. */
export type DeferredTransactionChange =
    "pending" | "completed" | "failed" | "approved" | "rejected" | "delivered";

/**
 * Why issuance was deferred: the claims source (attribute provider or offer
 * webhook) answered `deferred`, the subject-binding check held the claims
 * for review, or the credential configuration requires approval.
 */
export type DeferralCause = "claims_source" | "subject_binding" | "approval";

/** Name of the in-process event that carries a {@link DeferredTransactionEvent}. */
export const DEFERRED_TRANSACTION_CHANGED = "deferred.transaction.changed";

/**
 * Why a deferred credential request is deferred. The subject-binding check
 * wins over the claims source, since it replaced the source's answer. A
 * request the claims source defers is not checked for approval at the
 * credential request: its completion is, so its cause stays
 * `claims_source` even when the configuration also requires approval.
 * Without either, the request is deferred for approval.
 */
export function deferralCause(
    claimsResult:
        | Pick<CredentialClaimsResult, "deferred" | "heldForReview">
        | undefined,
): DeferralCause {
    if (claimsResult?.heldForReview) return "subject_binding";
    if (claimsResult?.deferred) return "claims_source";
    return "approval";
}
