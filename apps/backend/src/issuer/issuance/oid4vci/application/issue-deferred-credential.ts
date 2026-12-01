import type { Jwk } from "@owf/jose";
import type { SessionStore } from "../../../../session/application/session-store.js";
import { CredentialLifetimeExhausted } from "../../../configuration/credentials/domain/maintenance-period.js";
import { DeferredTransactionChanged } from "../domain/deferred-approval.js";
import type {
    DeferredCredentialIssuer,
    DeferredTransactionData,
    DeferredTransactionRepository,
} from "../ports/deferred-transaction.repository.js";

/**
 * Issues the credential of a pending transaction with `claims` and marks it
 * ready, or failed when the status maintenance period of its attestations
 * ended while it was pending (OID4VCI 1.0 Section 9.3). Other errors leave
 * the transaction pending. The outcome is written only while the transaction
 * is still pending at its `revision`; otherwise, for example after a
 * concurrent rejection, `DeferredTransactionChanged` is thrown.
 */
export class IssueDeferredCredential {
    constructor(
        private readonly transactions: Pick<
            DeferredTransactionRepository,
            "markReady" | "markFailed"
        >,
        private readonly sessions: Pick<SessionStore, "getForTenant">,
        private readonly issuer: DeferredCredentialIssuer,
    ) {}

    async execute(
        transaction: DeferredTransactionData,
        claims: Record<string, unknown>,
    ): Promise<DeferredTransactionData> {
        const session = await this.sessions.getForTenant(
            transaction.tenantId,
            transaction.sessionId,
        );
        const revision = transaction.revision ?? 0;
        const written = (result: DeferredTransactionData | null) => {
            if (!result) throw new DeferredTransactionChanged();
            return result;
        };
        let credential: string;
        try {
            credential = await this.issuer.issue(
                transaction.credentialConfigurationId,
                (transaction.holderCnf as Jwk | null) ?? undefined,
                session,
                claims,
                transaction.issuanceSetId ?? undefined,
                transaction.walletUnit ?? undefined,
            );
        } catch (error) {
            if (error instanceof CredentialLifetimeExhausted) {
                return written(
                    await this.transactions.markFailed(
                        transaction.tenantId,
                        transaction.transactionId,
                        error.message,
                        revision,
                    ),
                );
            }
            throw error;
        }
        return written(
            await this.transactions.markReady(
                transaction.tenantId,
                transaction.transactionId,
                credential,
                revision,
            ),
        );
    }
}
