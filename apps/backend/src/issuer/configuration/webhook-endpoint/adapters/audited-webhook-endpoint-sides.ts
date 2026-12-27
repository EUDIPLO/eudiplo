import type { AuditLogService } from "../../../../audit-log/audit-log.service.js";
import type {
    RecordedSide,
    WebhookEndpointSideLog,
} from "../ports/webhook-endpoint-side-log.js";

/**
 * Writes a recorded side to the tenant's audit log, as a change of the
 * endpoint's `sides`: it decides which manage role the endpoint needs from
 * then on, and no request to the endpoint's own routes made it.
 */
export class AuditedWebhookEndpointSides implements WebhookEndpointSideLog {
    constructor(
        private readonly auditLog: Pick<AuditLogService, "recordSafely">,
    ) {}

    async sideRecorded(record: RecordedSide): Promise<void> {
        // The side is recorded already: a failed entry does not fail the
        // offer or the token request.
        await this.auditLog.recordSafely({
            tenantId: record.tenantId,
            actionType: "webhook_endpoint_updated",
            actor: record.actor,
            requestMeta: { requestId: record.requestId },
            changedFields: ["sides"],
            before: { id: record.endpointId, sides: record.before },
            after: { id: record.endpointId, sides: record.after },
        });
    }
}
