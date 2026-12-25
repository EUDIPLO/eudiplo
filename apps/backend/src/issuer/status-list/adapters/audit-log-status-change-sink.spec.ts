import { Logger } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import {
    CREDENTIAL_STATUS_CHANGED,
    type CredentialStatusChangedEvent,
} from "../domain/status-change.js";
import { AuditLogStatusChangeSink } from "./audit-log-status-change-sink.js";

const event: CredentialStatusChangedEvent = {
    tenantId: "tenant-1",
    sessionId: "session-1",
    credentialConfigurationId: "pid",
    status: 1,
    entries: [
        { statusListId: "list-1", index: 3, uri: "u", previousStatus: 2 },
    ],
    context: {
        cause: "wallet_unit_revoked",
        actor: { type: "system" },
        reason: "wallet_revoked",
    },
    changedAt: new Date("2026-12-01T10:00:00Z"),
};

describe("AuditLogStatusChangeSink", () => {
    it("records the change in the audit log and publishes it", async () => {
        const auditLog = { record: vi.fn().mockResolvedValue(undefined) };
        const events = { emit: vi.fn(), emitAsync: vi.fn() };

        await new AuditLogStatusChangeSink(auditLog, events).changed([event]);

        expect(auditLog.record).toHaveBeenCalledWith({
            tenantId: "tenant-1",
            actionType: "credential_status_changed",
            actor: { type: "system" },
            changedFields: ["status"],
            before: { statuses: [2] },
            after: {
                sessionId: "session-1",
                credentialConfigurationId: "pid",
                status: 1,
                cause: "wallet_unit_revoked",
                reason: "wallet_revoked",
                statusEntries: [{ statusListId: "list-1", index: 3 }],
                changedAt: "2026-12-01T10:00:00.000Z",
            },
            requestMeta: { requestId: undefined },
        });
        expect(events.emit).toHaveBeenCalledWith(
            CREDENTIAL_STATUS_CHANGED,
            event,
        );
    });

    it("still publishes the change when the audit log fails", async () => {
        const auditLog = { record: vi.fn().mockRejectedValue(new Error("x")) };
        const events = { emit: vi.fn(), emitAsync: vi.fn() };
        const logged = vi.spyOn(Logger.prototype, "error").mockReturnValue();

        await new AuditLogStatusChangeSink(auditLog, events).changed([event]);

        expect(events.emit).toHaveBeenCalledTimes(1);
        expect(logged).toHaveBeenCalledExactlyOnceWith(
            { sessionId: event.sessionId },
            expect.any(String),
        );
        logged.mockRestore();
    });

    it("waits for the delivery of a bulk revocation's changes", async () => {
        const auditLog = { record: vi.fn().mockResolvedValue(undefined) };
        const events = {
            emit: vi.fn(),
            emitAsync: vi.fn().mockResolvedValue([]),
        };
        const bulk = {
            ...event,
            context: { ...event.context, cause: "bulk_revocation" as const },
        };

        await new AuditLogStatusChangeSink(auditLog, events).changed([bulk]);

        expect(events.emitAsync).toHaveBeenCalledWith(
            CREDENTIAL_STATUS_CHANGED,
            bulk,
        );
        expect(events.emit).not.toHaveBeenCalled();
    });
});
