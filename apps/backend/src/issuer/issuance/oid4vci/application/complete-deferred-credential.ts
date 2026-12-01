import {
    type ConfigAllowList,
    configAllowListAllows,
} from "../../../../auth/client/domain/config-allow-list.js";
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
import type { IssueDeferredCredential } from "./issue-deferred-credential.js";

export interface CompleteDeferredCredentialInput {
    tenantId: string;
    transactionId: string;
    claims: Record<string, unknown>;
    /**
     * The credential configurations the caller is limited to
     * (`allowedIssuanceConfigs`): a transaction of another one is treated as
     * missing. Null or absent is no limit; an empty list allows none.
     */
    allowedCredentialConfigurationIds?: ConfigAllowList;
}

/**
 * Completes a pending transaction with its claims. When the credential
 * configuration requires approval, the claims are stored as the dataset to
 * approve and the transaction stays pending; any approvals given for an
 * earlier dataset are dropped. Otherwise the credential is issued.
 */
export class CompleteDeferredCredential {
    constructor(
        private readonly transactions: Pick<
            DeferredTransactionRepository,
            "findPending" | "storeDataset"
        >,
        private readonly approvalSettings: DeferredApprovalSettings,
        private readonly issue: Pick<IssueDeferredCredential, "execute">,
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

        const rule = await this.approvalSettings.approvalFor(
            transaction.tenantId,
            transaction.credentialConfigurationId,
        );
        // A transaction deferred for approval keeps needing it, even if the
        // configuration dropped the rule in between.
        const required = Math.max(
            rule ? approvalsRequired(rule) : 0,
            transaction.approvalsRequired ?? 0,
        );
        if (required === 0)
            return this.issue.execute(transaction, input.claims);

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
            holderCnf: transaction.holderCnf,
        });
        const stored = await this.transactions.storeDataset(
            input.tenantId,
            input.transactionId,
            transaction.revision ?? 0,
            {
                claims: input.claims,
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
}
