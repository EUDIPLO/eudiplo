import {
    type ConfigAllowList,
    configAllowListAllows,
} from "../../../../auth/client/domain/config-allow-list.js";
import type { DeferredTransactionStatus } from "../domain/deferred-transaction-status.js";
import type {
    DeferredTransactionData,
    DeferredTransactionRepository,
} from "../ports/deferred-transaction.repository.js";

export interface ListDeferredTransactionsInput {
    tenantId: string;
    status?: DeferredTransactionStatus;
    awaitingApproval?: boolean;
    credentialConfigurationId?: string;
    /** Only transactions at least this many seconds old. */
    minAgeSeconds?: number;
    /** Only transactions at most this many seconds old. */
    maxAgeSeconds?: number;
    limit: number;
    offset: number;
    /** See `CompleteDeferredCredentialInput`. */
    allowedCredentialConfigurationIds?: ConfigAllowList;
    now?: Date;
}

/**
 * Lists the deferred transactions of a tenant, newest first. A caller
 * limited to some credential configurations sees only theirs.
 */
export class ListDeferredTransactions {
    constructor(
        private readonly transactions: Pick<
            DeferredTransactionRepository,
            "list"
        >,
    ) {}

    async execute(
        input: ListDeferredTransactionsInput,
    ): Promise<{ items: DeferredTransactionData[]; total: number }> {
        const allowed = input.allowedCredentialConfigurationIds;
        let ids: string[] | undefined;
        if (input.credentialConfigurationId) {
            if (
                !configAllowListAllows(allowed, input.credentialConfigurationId)
            )
                return { items: [], total: 0 };
            ids = [input.credentialConfigurationId];
        } else if (allowed) {
            if (allowed.length === 0) return { items: [], total: 0 };
            ids = [...allowed];
        }
        const now = (input.now ?? new Date()).getTime();
        return this.transactions.list(input.tenantId, {
            status: input.status,
            awaitingApproval: input.awaitingApproval,
            credentialConfigurationIds: ids,
            createdBefore:
                input.minAgeSeconds === undefined
                    ? undefined
                    : new Date(now - input.minAgeSeconds * 1000),
            createdAfter:
                input.maxAgeSeconds === undefined
                    ? undefined
                    : new Date(now - input.maxAgeSeconds * 1000),
            limit: input.limit,
            offset: input.offset,
        });
    }
}

/** One transaction, if the caller may see its configuration. */
export class GetDeferredTransaction {
    constructor(
        private readonly transactions: Pick<
            DeferredTransactionRepository,
            "find"
        >,
    ) {}

    async execute(input: {
        tenantId: string;
        transactionId: string;
        allowedCredentialConfigurationIds?: ConfigAllowList;
    }): Promise<DeferredTransactionData | null> {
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
        return transaction;
    }
}
