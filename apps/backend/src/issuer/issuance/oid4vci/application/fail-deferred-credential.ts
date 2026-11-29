import {
    type ConfigAllowList,
    configAllowListAllows,
} from "../../../../auth/client/domain/config-allow-list.js";
import type {
    DeferredTransactionData,
    DeferredTransactionRepository,
} from "../ports/deferred-transaction.repository.js";

export class FailDeferredCredential {
    constructor(
        private readonly transactions: Pick<
            DeferredTransactionRepository,
            "find" | "markFailed"
        >,
    ) {}

    /**
     * @param allowedCredentialConfigurationIds The credential configurations
     * the caller is limited to (`allowedIssuanceConfigs`): a transaction of
     * another one is treated as missing. Null or absent is no limit; an empty
     * list allows none.
     */
    async execute(
        tenantId: string,
        transactionId: string,
        errorMessage?: string,
        allowedCredentialConfigurationIds?: ConfigAllowList,
    ): Promise<DeferredTransactionData | null> {
        const transaction = await this.transactions.find(
            tenantId,
            transactionId,
        );
        if (
            !transaction ||
            !configAllowListAllows(
                allowedCredentialConfigurationIds,
                transaction.credentialConfigurationId,
            )
        )
            return null;

        return this.transactions.markFailed(
            tenantId,
            transactionId,
            errorMessage ?? "Transaction marked as failed",
        );
    }
}
