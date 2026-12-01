import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    AccessAuditService,
    REPEAT_WINDOW_MS,
    type RecordDenialInput,
} from "./access-audit.service.js";
import type { AuditLogService } from "./audit-log.service.js";

function serviceWith(values: { reads?: boolean; denials?: boolean } = {}) {
    const record = vi.fn().mockResolvedValue(undefined);
    const service = new AccessAuditService(
        { recordSafely: record } as unknown as AuditLogService,
        { reads: false, denials: true, ...values },
    );
    return { service, record };
}

const denial: RecordDenialInput = {
    tenantId: "tenant-a",
    actor: { type: "client", id: "reader", display: "reader" },
    status: 403,
    method: "GET",
    route: "/api/session/:id",
    reason: "Forbidden resource",
};

describe("AccessAuditService", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("records reads only with AUDIT_LOG_READS", async () => {
        const read = {
            tenantId: "tenant-a",
            actionType: "session_read" as const,
            actor: { type: "user" as const, id: "alice" },
            sessionId: "session-1",
            outcome: "allowed" as const,
        };
        const off = serviceWith();
        await off.service.recordRead(read);
        expect(off.record).not.toHaveBeenCalled();

        const on = serviceWith({ reads: true });
        await on.service.recordRead(read);
        expect(on.record).toHaveBeenCalledWith({
            tenantId: "tenant-a",
            actionType: "session_read",
            actor: { type: "user", id: "alice" },
            after: { sessionId: "session-1", outcome: "allowed" },
            requestMeta: undefined,
        });
    });

    it("records denials by default and not with AUDIT_LOG_DENIALS=false", async () => {
        const on = serviceWith();
        await on.service.recordDenial(denial);
        expect(on.record).toHaveBeenCalledWith(
            expect.objectContaining({
                actionType: "access_denied",
                after: {
                    status: 403,
                    method: "GET",
                    route: "/api/session/:id",
                    reason: "Forbidden resource",
                },
            }),
        );

        const off = serviceWith({ denials: false });
        await off.service.recordDenial(denial);
        await off.service.recordAuthenticationFailure({
            tenantId: "tenant-a",
            clientId: "reader",
            reason: "Invalid client credentials",
        });
        expect(off.record).not.toHaveBeenCalled();
    });

    it("records identical denials once a minute and counts the others", async () => {
        const { service, record } = serviceWith();
        await service.recordDenial(denial);
        await service.recordDenial(denial);
        await service.recordDenial(denial);
        // Another route is another entry.
        await service.recordDenial({ ...denial, route: "/api/session" });
        expect(record).toHaveBeenCalledTimes(2);

        vi.advanceTimersByTime(REPEAT_WINDOW_MS + 1);
        await service.recordDenial(denial);
        expect(record).toHaveBeenCalledTimes(3);
        expect(record.mock.calls[2][0].after).toMatchObject({ suppressed: 2 });
    });

    it("treats denials that differ only in their reason as identical", async () => {
        const { service, record } = serviceWith();
        await service.recordDenial({ ...denial, reason: "config a" });
        await service.recordDenial({ ...denial, reason: "config b" });
        expect(record).toHaveBeenCalledTimes(1);
    });

    it("records identical reads once a minute", async () => {
        const { service, record } = serviceWith({ reads: true });
        const read = {
            tenantId: "tenant-a",
            actionType: "session_read" as const,
            actor: { type: "user" as const, id: "alice" },
            sessionId: "session-1",
            outcome: "allowed" as const,
        };
        await service.recordRead(read);
        await service.recordRead(read);
        await service.recordRead({ ...read, sessionId: "session-2" });
        expect(record).toHaveBeenCalledTimes(2);

        vi.advanceTimersByTime(REPEAT_WINDOW_MS + 1);
        await service.recordRead(read);
        expect(record.mock.calls[2][0].after).toMatchObject({ suppressed: 1 });
    });

    it("forgets the oldest denials once it tracks too many", async () => {
        const { service, record } = serviceWith();
        for (let i = 0; i <= 10_000; i++) {
            await service.recordDenial({ ...denial, route: `/r/${i}` });
        }
        expect(record).toHaveBeenCalledTimes(10_001);
        // The first was forgotten to make room, so it is recorded again.
        await service.recordDenial({ ...denial, route: "/r/0" });
        expect(record).toHaveBeenCalledTimes(10_002);
        // A recent one is still within its window.
        await service.recordDenial({ ...denial, route: "/r/10000" });
        expect(record).toHaveBeenCalledTimes(10_002);
    });

    it("cuts long reasons", async () => {
        const { service, record } = serviceWith();
        await service.recordDenial({ ...denial, reason: "x".repeat(500) });
        expect(record.mock.calls[0][0].after.reason).toHaveLength(201);
    });

    it("records a failed client authentication without a secret", async () => {
        const { service, record } = serviceWith();
        await service.recordAuthenticationFailure({
            tenantId: "tenant-a",
            clientId: "reader",
            reason: "Invalid client credentials",
        });
        expect(record).toHaveBeenCalledWith({
            tenantId: "tenant-a",
            actionType: "client_authentication_failed",
            actor: { type: "client", id: "reader", display: "reader" },
            after: { reason: "Invalid client credentials" },
        });
    });
});
