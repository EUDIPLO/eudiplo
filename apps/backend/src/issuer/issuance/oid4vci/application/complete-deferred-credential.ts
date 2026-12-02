import type { Jwk } from "@owf/jose";
import {
    type ConfigAllowList,
    configAllowListAllows,
} from "../../../../auth/client/domain/config-allow-list.js";
import {
    type EventRecorder,
    NO_EVENTS,
} from "../../../../event-register/ports/event-recorder.js";
import type { SessionStore } from "../../../../session/application/session-store.js";
import { CredentialLifetimeExhausted } from "../../../configuration/credentials/domain/maintenance-period.js";
import type {
    DeferredCredentialIssuer,
    DeferredTransactionData,
    DeferredTransactionRepository,
} from "../ports/deferred-transaction.repository.js";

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

export class CompleteDeferredCredential {
    constructor(
        private readonly transactions: Pick<
            DeferredTransactionRepository,
            "findPending" | "markReady" | "markFailed"
        >,
        private readonly sessions: Pick<SessionStore, "getForTenant">,
        private readonly issuer: DeferredCredentialIssuer,
        private readonly events: EventRecorder = NO_EVENTS,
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

        const session = await this.sessions.getForTenant(
            transaction.tenantId,
            transaction.sessionId,
        );
        const event = {
            tenantId: transaction.tenantId,
            sessionId: transaction.sessionId,
            reference: session.reference ?? null,
            details: {
                transactionId: input.transactionId,
                credentialConfigurationId:
                    transaction.credentialConfigurationId,
            },
        };
        let credential: string;
        try {
            credential = await this.issuer.issue(
                transaction.credentialConfigurationId,
                (transaction.holderCnf as Jwk | null) ?? undefined,
                session,
                input.claims,
                transaction.issuanceSetId ?? undefined,
                transaction.walletUnit ?? undefined,
            );
        } catch (error) {
            // The status maintenance period of the attestations ended while
            // the transaction was pending: the credential can no longer be
            // issued, so the wallet is told (OID4VCI 1.0 Section 9.3).
            if (error instanceof CredentialLifetimeExhausted) {
                const failed = await this.transactions.markFailed(
                    input.tenantId,
                    input.transactionId,
                    error.message,
                );
                if (failed)
                    await this.events.recordQuietly({
                        ...event,
                        type: "deferred.failed",
                        outcome: "failure",
                        reason: error.message,
                    });
                return failed;
            }
            throw error;
        }

        const ready = await this.transactions.markReady(
            input.tenantId,
            input.transactionId,
            credential,
        );
        if (ready)
            await this.events.recordQuietly({
                ...event,
                type: "deferred.completed",
            });
        return ready;
    }
}
