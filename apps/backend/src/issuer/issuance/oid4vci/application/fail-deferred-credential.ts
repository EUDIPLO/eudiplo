import {
    type ConfigAllowList,
    configAllowListAllows,
} from "../../../../auth/client/domain/config-allow-list.js";
import {
    EVENT_REASONS,
    type EventReason,
} from "../../../../event-register/domain/event-reasons.js";
import {
    type EventRecorder,
    NO_EVENTS,
} from "../../../../event-register/ports/event-recorder.js";
import type {
    DeferredTransactionData,
    DeferredTransactionRepository,
} from "../ports/deferred-transaction.repository.js";
import {
    type DeferredTransactionEvents,
    NO_DEFERRED_TRANSACTION_EVENTS,
} from "../ports/deferred-transaction-events.js";

export interface FailDeferredCredentialInput {
    tenantId: string;
    transactionId: string;
    errorMessage?: string;
    /** Why EUDIPLO itself fails the transaction; takes the place of `errorMessage`. */
    reason?: EventReason;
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
        private readonly events: EventRecorder = NO_EVENTS,
        private readonly transactionEvents: DeferredTransactionEvents = NO_DEFERRED_TRANSACTION_EVENTS,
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

        const reason =
            input.reason ??
            input.errorMessage ??
            "Transaction marked as failed";
        const failed = await this.transactions.markFailed(
            input.tenantId,
            input.transactionId,
            reason,
        );
        if (!failed) return failed;
        await this.events.recordQuietly({
            tenantId: transaction.tenantId,
            sessionId: transaction.sessionId,
            type: "deferred.failed",
            outcome: "failure",
            // The caller's text stays with the transaction, which is deleted.
            reason: input.reason ?? EVENT_REASONS.deferredMarkedFailed,
            diagnosis: input.reason ? undefined : reason,
            details: {
                transactionId: input.transactionId,
                credentialConfigurationId:
                    transaction.credentialConfigurationId,
            },
        });
        await this.transactionEvents.publish({
            tenantId: transaction.tenantId,
            sessionId: transaction.sessionId,
            transactionId: input.transactionId,
            credentialConfigurationId: transaction.credentialConfigurationId,
            change: "failed",
            changedAt: new Date(),
            reason,
        });
        return failed;
    }
}
