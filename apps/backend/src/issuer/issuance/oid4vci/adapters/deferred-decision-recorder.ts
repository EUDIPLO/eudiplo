import type { AuditLogService } from "../../../../audit-log/audit-log.service.js";
import {
    type EventRecorder,
    NO_EVENTS,
} from "../../../../event-register/ports/event-recorder.js";
import type {
    DeferredDecision,
    DeferredDecisionLog,
} from "../ports/deferred-approval.ports.js";

/**
 * Records approvals and rejections of deferred transactions in the tenant's
 * audit log (who decided, when, the dataset digest, the reason and its
 * text) and in its event register (`deferred.approved`,
 * `deferred.rejected`: identifiers, the digest and the reason code only).
 * Claim values are never recorded.
 */
export class DeferredDecisionRecorder implements DeferredDecisionLog {
    constructor(
        private readonly auditLog: Pick<AuditLogService, "record">,
        private readonly events: Pick<
            EventRecorder,
            "recordQuietly"
        > = NO_EVENTS,
    ) {}

    async record(decision: DeferredDecision): Promise<void> {
        const digest = decision.datasetDigest
            ? { datasetDigest: decision.datasetDigest }
            : {};
        const approvals = decision.approvals
            ? {
                  approvalsGiven: decision.approvals.given,
                  approvalsRequired: decision.approvals.required,
              }
            : {};
        await this.auditLog.record({
            tenantId: decision.tenantId,
            actionType:
                decision.decision === "approved"
                    ? "deferred_transaction_approved"
                    : "deferred_transaction_rejected",
            actor: decision.actor,
            after: {
                transactionId: decision.transactionId,
                sessionId: decision.sessionId,
                credentialConfigurationId: decision.credentialConfigurationId,
                ...digest,
                ...approvals,
                ...(decision.reason ? { reason: decision.reason } : {}),
                ...(decision.text ? { text: decision.text } : {}),
            },
            requestMeta: decision.requestId
                ? { requestId: decision.requestId }
                : undefined,
        });
        // The decision has taken effect: a register failure is logged
        // instead of failing the request.
        await this.events.recordQuietly({
            tenantId: decision.tenantId,
            sessionId: decision.sessionId,
            reference: decision.reference ?? null,
            ...(decision.decision === "approved"
                ? { type: "deferred.approved" as const }
                : {
                      type: "deferred.rejected" as const,
                      outcome: "failure" as const,
                  }),
            details: {
                transactionId: decision.transactionId,
                credentialConfigurationId: decision.credentialConfigurationId,
                ...digest,
                ...approvals,
                ...(decision.reason ? { reason: decision.reason } : {}),
            },
        });
    }
}
