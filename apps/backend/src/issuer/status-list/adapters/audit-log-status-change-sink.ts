import { Logger } from "@nestjs/common";
import type { EventEmitter2 } from "@nestjs/event-emitter";
import type { AuditLogService } from "../../../audit-log/audit-log.service.js";
import {
    CREDENTIAL_STATUS_CHANGED,
    type CredentialStatusChangedEvent,
} from "../domain/status-change.js";
import type { CredentialStatusChangeSink } from "../ports/credential-status-change-sink.js";

/**
 * Records every status change in the tenant audit log
 * (`credential_status_changed`) and publishes it in-process, where the
 * webhook listener sends `credentials.status_changed`. Changes of a bulk
 * revocation wait until the listener is done with them.
 *
 * The status change is already stored when this runs. An audit entry that
 * cannot be written is logged as an error and does not undo the change: a
 * revocation must never be lost because its record failed.
 */
export class AuditLogStatusChangeSink implements CredentialStatusChangeSink {
    private readonly logger = new Logger(AuditLogStatusChangeSink.name);

    constructor(
        private readonly auditLog: Pick<AuditLogService, "record">,
        private readonly events: Pick<EventEmitter2, "emit" | "emitAsync">,
    ) {}

    async changed(
        events: readonly CredentialStatusChangedEvent[],
    ): Promise<void> {
        for (const event of events) {
            try {
                await this.auditLog.record({
                    tenantId: event.tenantId,
                    actionType: "credential_status_changed",
                    actor: event.context.actor,
                    changedFields: ["status"],
                    before: {
                        statuses: event.entries.map((e) => e.previousStatus),
                    },
                    after: auditDetails(event),
                    requestMeta: { requestId: event.context.requestId },
                });
            } catch (error) {
                this.logger.error(
                    { sessionId: event.sessionId },
                    `[${event.tenantId}] Could not record the status change of session ${event.sessionId} in the audit log: ${error instanceof Error ? error.message : String(error)}`,
                );
            }
            if (event.context.cause === "bulk_revocation") {
                // A bulk job waits for each delivery, so a job over many
                // sessions sends at the pace its receivers answer instead
                // of opening one request per session at once.
                await this.events.emitAsync(CREDENTIAL_STATUS_CHANGED, event);
            } else {
                this.events.emit(CREDENTIAL_STATUS_CHANGED, event);
            }
        }
    }
}

/** The `after` of the audit entry: what changed, why and how it was published. */
function auditDetails(
    event: CredentialStatusChangedEvent,
): Record<string, unknown> {
    const { context } = event;
    return {
        sessionId: event.sessionId,
        ...(event.reference && { reference: event.reference }),
        credentialConfigurationId: event.credentialConfigurationId,
        status: event.status,
        cause: context.cause,
        ...(context.reason && { reason: context.reason }),
        ...(context.comment && { comment: context.comment }),
        ...(context.bulkRevocationId && {
            bulkRevocationId: context.bulkRevocationId,
        }),
        statusEntries: event.entries.map((e) => ({
            statusListId: e.statusListId,
            index: e.index,
        })),
        changedAt: event.changedAt.toISOString(),
        ...(event.publishedAt && {
            publishedAt: event.publishedAt.toISOString(),
        }),
    };
}
