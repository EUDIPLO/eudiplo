import { createHash } from "node:crypto";

/**
 * Approval of deferred issuance (OID4VCI 1.0 Section 9): a transaction that
 * waits for approval holds the dataset to be issued, and people with
 * `issuance:approve` approve or reject it. The rules here are free of
 * persistence and HTTP.
 */

/** One approval given to a transaction. */
export interface DeferredApproval {
    /** Who approved: `user:<subject>` or `client:<client ID>`. */
    approver: string;
    /** Display name of the approver, if known. */
    approverDisplay?: string;
    /** When the approval was given (ISO 8601). */
    approvedAt: string;
    /** The dataset digest the approver saw. */
    datasetDigest: string;
}

/**
 * Coded reasons for rejecting a transaction. Each one is recorded with the
 * decision; the wallet receives `credential_request_denied` with the
 * reason's description.
 */
export const DEFERRED_REJECTION_REASONS = {
    identity_not_verified: "The identity of the subject could not be verified",
    attributes_not_verified: "The attributes could not be verified",
    subject_mismatch:
        "The attributes do not belong to the subject of the presented identification",
    policy_violation: "The request does not meet the issuance policy",
    suspected_fraud: "The request was rejected",
    other: "The request was rejected",
} as const;

export type DeferredRejectionReason = keyof typeof DEFERRED_REJECTION_REASONS;

export const DEFERRED_REJECTION_REASON_CODES = Object.keys(
    DEFERRED_REJECTION_REASONS,
) as DeferredRejectionReason[];

/**
 * Key of an actor for the four-eyes rule and the record of a decision:
 * `user:<subject>` or `client:<client ID>`; null for an actor without ID.
 */
export function actorKey(actor: { type: string; id?: string }): string | null {
    return actor.id ? `${actor.type}:${actor.id}` : null;
}

/** The approvals a transaction needs: one, or two with the four-eyes rule. */
export function approvalsRequired(approval: {
    fourEyes?: boolean | null;
}): 1 | 2 {
    return approval.fourEyes ? 2 : 1;
}

/** The dataset whose digest an approver confirms. */
export interface DeferredDataset {
    credentialConfigurationId: string;
    claims: Record<string, unknown>;
    /** End of validity the source of the claims gave, if any. */
    validUntil?: Date | null;
    /** The holder key the credential is bound to, if any. */
    holderCnf: Record<string, unknown> | null;
}

/**
 * SHA-256 over the canonical JSON of the dataset (object keys sorted,
 * no whitespace), base64url without padding. Equal datasets have equal
 * digests whatever the order of their keys.
 */
export function datasetDigest(dataset: DeferredDataset): string {
    return createHash("sha256")
        .update(
            canonicalJson({
                credentialConfigurationId: dataset.credentialConfigurationId,
                claims: dataset.claims,
                // Left out when absent: digests of datasets without it stay.
                ...(dataset.validUntil
                    ? { validUntil: dataset.validUntil.toISOString() }
                    : {}),
                holderCnf: dataset.holderCnf,
            }),
        )
        .digest("base64url");
}

/** Orders keys by UTF-16 code units, independent of locale. */
function compareCodeUnits(a: string, b: string): number {
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
}

function canonicalJson(value: unknown): string {
    if (value === null || typeof value !== "object") {
        // undefined in an array becomes null, as in JSON.stringify
        return JSON.stringify(value ?? null);
    }
    if (Array.isArray(value)) {
        return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
    }
    const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([a], [b]) => compareCodeUnits(a, b));
    return `{${entries
        .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
        .join(",")}}`;
}

/** The transaction changed between reading and writing it, for example by another decision. */
export class DeferredTransactionChanged extends Error {
    constructor() {
        super(
            "The transaction changed in the meantime; reload it and try again",
        );
        this.name = "DeferredTransactionChanged";
    }
}

/** Why an approval is refused; the controller maps each to an HTTP status. */
export class DeferredApprovalRefused extends Error {
    constructor(
        readonly code:
            | "not_awaiting_approval"
            | "stale_digest"
            | "already_approved"
            | "creator_cannot_approve"
            | "approver_unknown",
        message: string,
    ) {
        super(message);
        this.name = "DeferredApprovalRefused";
    }
}

/** What the approval rules need to know about a transaction. */
export interface ApprovalState {
    datasetDigest?: string | null;
    approvalsRequired: number;
    approvals: readonly DeferredApproval[];
    /** Who created the offer of the transaction's session, if known. */
    offerCreatedBy?: string | null;
}

/**
 * Checks an approval and returns the approvals after it. Refuses when the
 * transaction holds no dataset that waits for approval, when the digest is
 * not the one of the stored dataset, when the approver approved already,
 * and, for the approval that completes a four-eyes transaction, when the
 * approver created the offer.
 */
export function addApproval(
    state: ApprovalState,
    approval: DeferredApproval,
): DeferredApproval[] {
    if (state.approvalsRequired < 1 || !state.datasetDigest) {
        throw new DeferredApprovalRefused(
            "not_awaiting_approval",
            "The transaction holds no dataset that waits for approval",
        );
    }
    if (approval.datasetDigest !== state.datasetDigest) {
        throw new DeferredApprovalRefused(
            "stale_digest",
            "The dataset changed since it was reviewed; review it again and approve its current digest",
        );
    }
    if (state.approvals.some((given) => given.approver === approval.approver)) {
        throw new DeferredApprovalRefused(
            "already_approved",
            "You approved this transaction already; another person has to give the next approval",
        );
    }
    const approvals = [...state.approvals, approval];
    if (
        state.approvalsRequired > 1 &&
        approvals.length >= state.approvalsRequired &&
        state.offerCreatedBy &&
        approval.approver === state.offerCreatedBy
    ) {
        throw new DeferredApprovalRefused(
            "creator_cannot_approve",
            "The person who created the offer cannot give the second approval",
        );
    }
    return approvals;
}

/** Whether the approvals given suffice to issue. */
export function isApproved(state: ApprovalState): boolean {
    return (
        state.approvalsRequired > 0 &&
        state.approvals.length >= state.approvalsRequired
    );
}
