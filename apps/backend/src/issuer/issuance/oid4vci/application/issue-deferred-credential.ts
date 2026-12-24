import type { Jwk } from "@owf/jose";
import { configuredReason } from "../../../../event-register/domain/event-reasons.js";
import {
    type EventRecorder,
    NO_EVENTS,
} from "../../../../event-register/ports/event-recorder.js";
import type { SessionStore } from "../../../../session/application/session-store.js";
import { CredentialLifetimeExhausted } from "../../../configuration/credentials/domain/maintenance-period.js";
import type { IssuedStatusEntry } from "../../../status-list/domain/issued-status-entry.js";
import type { StatusEntryRelease } from "../../../status-list/ports/status-entry-release.js";
import { DeferredTransactionChanged } from "../domain/deferred-approval.js";
import type {
    DeferredCredentialIssuer,
    DeferredTransactionData,
    DeferredTransactionRepository,
} from "../ports/deferred-transaction.repository.js";
import {
    type DeferredTransactionEvents,
    NO_DEFERRED_TRANSACTION_EVENTS,
} from "../ports/deferred-transaction-events.js";

/**
 * Issues the credential of a pending transaction with `claims` and marks it
 * ready, or failed when the status maintenance period of its attestations
 * or the validity of its claims (`validUntil`) ended while it was pending (OID4VCI 1.0 Section 9.3). Other errors leave
 * the transaction pending, among them a failed signing call
 * (`CredentialSigningFailed`), so that the credential can be issued again;
 * no status entry is left for a credential that was not stored. The
 * outcome is written only while the transaction is still pending at its
 * `revision`; otherwise, for example after a concurrent rejection,
 * `DeferredTransactionChanged` is thrown. A written outcome is recorded in
 * the event register (`deferred.completed`, `deferred.failed`) and reported
 * to the webhooks.
 */
export class IssueDeferredCredential {
    constructor(
        private readonly transactions: Pick<
            DeferredTransactionRepository,
            "markReady" | "markFailed"
        >,
        private readonly sessions: Pick<SessionStore, "getForTenant">,
        private readonly issuer: DeferredCredentialIssuer,
        private readonly statusEntries: StatusEntryRelease,
        private readonly events: EventRecorder = NO_EVENTS,
        private readonly transactionEvents: DeferredTransactionEvents = NO_DEFERRED_TRANSACTION_EVENTS,
    ) {}

    async execute(
        transaction: DeferredTransactionData,
        claims: Record<string, unknown>,
        validUntil?: Date,
    ): Promise<DeferredTransactionData> {
        const session = await this.sessions.getForTenant(
            transaction.tenantId,
            transaction.sessionId,
        );
        const revision = transaction.revision ?? 0;
        const event = {
            tenantId: transaction.tenantId,
            sessionId: transaction.sessionId,
            reference: session.reference ?? null,
            details: {
                transactionId: transaction.transactionId,
                credentialConfigurationId:
                    transaction.credentialConfigurationId,
            },
        };
        const report = {
            tenantId: transaction.tenantId,
            sessionId: transaction.sessionId,
            transactionId: transaction.transactionId,
            credentialConfigurationId: transaction.credentialConfigurationId,
        };
        const written = (result: DeferredTransactionData | null) => {
            if (!result) throw new DeferredTransactionChanged();
            return result;
        };
        let credential: string;
        const issuedStatusEntries: IssuedStatusEntry[] = [];
        try {
            credential = await this.issuer.issue(
                transaction.credentialConfigurationId,
                (transaction.holderCnf as Jwk | null) ?? undefined,
                session,
                claims,
                transaction.issuanceSetId ?? undefined,
                transaction.walletUnit ?? undefined,
                issuedStatusEntries,
                validUntil,
            );
        } catch (error) {
            if (error instanceof CredentialLifetimeExhausted) {
                const failed = written(
                    await this.transactions.markFailed(
                        transaction.tenantId,
                        transaction.transactionId,
                        error.message,
                        revision,
                    ),
                );
                await this.events.recordQuietly({
                    ...event,
                    type: "deferred.failed",
                    outcome: "failure",
                    reason: configuredReason(error.message),
                });
                await this.transactionEvents.publish({
                    ...report,
                    change: "failed",
                    changedAt: new Date(),
                    reason: error.message,
                });
                return failed;
            }
            throw error;
        }
        let ready: DeferredTransactionData;
        try {
            ready = written(
                await this.transactions.markReady(
                    transaction.tenantId,
                    transaction.transactionId,
                    credential,
                    revision,
                ),
            );
        } catch (error) {
            // Not stored, so never delivered: its status entry is released.
            await this.statusEntries.releaseUnissuedEntries(
                session,
                issuedStatusEntries,
            );
            throw error;
        }
        await this.events.recordQuietly({
            ...event,
            type: "deferred.completed",
        });
        await this.transactionEvents.publish({
            ...report,
            change: "completed",
            changedAt: new Date(),
        });
        return ready;
    }
}
