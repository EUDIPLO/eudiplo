import type { Jwk } from "@owf/jose";
import type { SessionData } from "../../../../session/domain/session-data.js";
import type { IssuedStatusEntry } from "../../../status-list/domain/issued-status-entry.js";
import type { WalletUnitReference } from "../../../status-list/domain/wallet-unit-reference.js";
import type {
    DeferredApproval,
    DeferredRejectionReason,
} from "../domain/deferred-approval.js";
import type { DeferredChecks } from "../domain/deferred-checks.js";
import { DeferredTransactionStatus } from "../domain/deferred-transaction-status.js";

export const DEFERRED_TRANSACTION_REPOSITORY = Symbol(
    "DEFERRED_TRANSACTION_REPOSITORY",
);

export interface DeferredTransactionData {
    transactionId: string;
    tenantId: string;
    sessionId: string;
    credentialConfigurationId: string;
    issuanceSetId?: string | null;
    /** The proven holder key; null when the configuration needs no key proof. */
    holderCnf: Record<string, unknown> | null;
    /** Wallet unit attestation that attested `holderCnf`, if any. */
    walletUnit?: WalletUnitReference | null;
    status: DeferredTransactionStatus;
    credential?: string | null;
    errorMessage?: string | null;
    interval: number;
    expiresAt: Date;
    /** Set by the repository. */
    createdAt?: Date;
    /** The dataset waiting for approval; null while claims are missing. */
    claims?: Record<string, unknown> | null;
    /** End of validity the source of the claims gave, if any. */
    claimsValidUntil?: Date | null;
    datasetDigest?: string | null;
    /** 0 = no approval, 1, or 2 with the four-eyes rule. */
    approvalsRequired?: number;
    approvals?: DeferredApproval[] | null;
    /** Optimistic concurrency counter of approvals and dataset changes. */
    revision?: number;
    checks?: DeferredChecks | null;
    rejectionReason?: DeferredRejectionReason | null;
    rejectionText?: string | null;
    decidedBy?: string | null;
}

/** Filters of the deferred transaction list. All given filters must match. */
export interface DeferredTransactionFilter {
    status?: DeferredTransactionStatus;
    /** Only transactions that hold a dataset and still need approvals. */
    awaitingApproval?: boolean;
    credentialConfigurationIds?: readonly string[];
    /** Created at or before this time (for the age filter). */
    createdBefore?: Date;
    /** Created at or after this time. */
    createdAfter?: Date;
    limit: number;
    offset: number;
}

/** A dataset stored on a pending transaction. */
export interface DeferredDatasetUpdate {
    claims: Record<string, unknown>;
    claimsValidUntil: Date | null;
    datasetDigest: string;
    approvalsRequired: number;
}

/** A rejection of a pending transaction. */
export interface DeferredRejection {
    reason: DeferredRejectionReason;
    text?: string;
    decidedBy: string;
    /** Description of the reason sent to the wallet. */
    walletMessage: string;
}

export interface DeferredTransactionRepository {
    create(transaction: DeferredTransactionData): Promise<void>;
    findPending(
        tenantId: string,
        transactionId: string,
    ): Promise<DeferredTransactionData | null>;
    find(
        tenantId: string,
        transactionId: string,
    ): Promise<DeferredTransactionData | null>;
    /**
     * Moves a transaction to `ready`. With `revision`, only a transaction
     * still pending at that revision, so a concurrent rejection or new
     * dataset wins; null when it was not.
     */
    markReady(
        tenantId: string,
        transactionId: string,
        credential: string,
        revision?: number,
    ): Promise<DeferredTransactionData | null>;
    /** Moves a transaction to `failed`; `revision` as for `markReady`. */
    markFailed(
        tenantId: string,
        transactionId: string,
        errorMessage: string,
        revision?: number,
    ): Promise<DeferredTransactionData | null>;
    /**
     * Moves a ready transaction to `retrieved`. Returns false when it was not
     * ready anymore, for example because a concurrent request retrieved it.
     */
    markRetrieved(tenantId: string, transactionId: string): Promise<boolean>;
    /** Pending and other transactions of a tenant, newest first, with the total. */
    list(
        tenantId: string,
        filter: DeferredTransactionFilter,
    ): Promise<{ items: DeferredTransactionData[]; total: number }>;
    /**
     * Stores the dataset to approve on a pending transaction at `revision`
     * and drops the approvals given so far. False when the transaction is
     * no longer pending at that revision.
     */
    storeDataset(
        tenantId: string,
        transactionId: string,
        revision: number,
        dataset: DeferredDatasetUpdate,
    ): Promise<boolean>;
    /**
     * Replaces the approvals of a pending transaction at `revision`. False
     * when the transaction is no longer pending at that revision, for
     * example because another approval came first.
     */
    recordApprovals(
        tenantId: string,
        transactionId: string,
        revision: number,
        approvals: DeferredApproval[],
    ): Promise<boolean>;
    /**
     * Moves a pending transaction to `rejected` and increments its revision,
     * so an approval issuing at the same time cannot mark it ready. False
     * when it was not pending anymore.
     */
    markRejected(
        tenantId: string,
        transactionId: string,
        rejection: DeferredRejection,
    ): Promise<boolean>;
    markExpired(tenantId: string, transactionId: string): Promise<void>;
    deleteExpired(now: Date): Promise<void>;
}

export interface DeferredCredentialIssuer {
    issue(
        credentialConfigurationId: string,
        holderCnf: Jwk | undefined,
        session: SessionData,
        claims: Record<string, unknown>,
        issuanceSetId?: string,
        walletUnit?: WalletUnitReference,
        /** See `CredentialBatchIssuer.issue`. */
        issuedStatusEntries?: IssuedStatusEntry[],
        /** End of validity the source of the claims gave, if any. */
        validUntil?: Date,
    ): Promise<string>;
}
