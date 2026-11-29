import {
    type ConfigAllowList,
    configAllowListAllows,
} from "../../../../auth/client/domain/config-allow-list.js";
import type {
    DeferredTransactionData,
    DeferredTransactionRepository,
} from "../ports/deferred-transaction.repository.js";

export interface FailDeferredCredentialInput {
    tenantId: string;
    transactionId: string;
    errorMessage?: string;
    /**
     * The credential configurations the caller is limited to
     * (`allowedIssuanceConfigs`): a transaction of another one is treated as
     * missing. Null or absent is no limit; an empty list allows none.
     */
    allowedCredentialConfigurationIds?: ConfigAllowList;
}

export class FailDeferredCredential {
    constructor(
        private readonly transactions: Pick<
            DeferredTransactionRepository,
            "find" | "markFailed"
        >,
    ) {}

    async execute(
        input: FailDeferredCredentialInput,
    ): Promise<DeferredTransactionData | null> {
        const transaction = await this.transactions.find(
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

        return this.transactions.markFailed(
            input.tenantId,
            input.transactionId,
            input.errorMessage ?? "Transaction marked as failed",
        );
    }
}
