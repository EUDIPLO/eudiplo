import type { AuditLogService } from "../../../../audit-log/audit-log.service.js";
import type {
    DeferredDecision,
    DeferredDecisionLog,
} from "../ports/deferred-approval.ports.js";

/**
 * Records approvals and rejections of deferred transactions in the tenant's
 * audit log: who decided, when, the dataset digest and the reason. Claim
 * values are never recorded.
 */
export class AuditLogDeferredDecisionLog implements DeferredDecisionLog {
    constructor(private readonly auditLog: Pick<AuditLogService, "record">) {}

    async record(decision: DeferredDecision): Promise<void> {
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
                ...(decision.datasetDigest
                    ? { datasetDigest: decision.datasetDigest }
                    : {}),
                ...(decision.approvals
                    ? {
                          approvalsGiven: decision.approvals.given,
                          approvalsRequired: decision.approvals.required,
                      }
                    : {}),
                ...(decision.reason ? { reason: decision.reason } : {}),
                ...(decision.text ? { text: decision.text } : {}),
            },
            requestMeta: decision.requestId
                ? { requestId: decision.requestId }
                : undefined,
        });
    }
}
