import { text } from "node:stream/consumers";
import { describe, expect, it, vi } from "vitest";
import type { AuditLogService } from "../audit-log/audit-log.service.js";
import { Role } from "../auth/roles/role.enum.js";
import type { TokenPayload } from "../auth/token.decorator.js";
import { EventRegisterController } from "./event-register.controller.js";
import type { EventRegisterService } from "./event-register.service.js";

const auditor = {
    entity: { id: "tenant-1" },
    roles: [Role.AuditRead],
    client: { clientId: "auditor" },
} as unknown as TokenPayload;

function setup(record: () => Promise<void>) {
    const auditLog = { record: vi.fn(record) };
    const events = {
        exportLines: vi.fn(async function* () {
            yield "manifest\n";
        }),
    };
    const controller = new EventRegisterController(
        events as unknown as EventRegisterService,
        auditLog as unknown as AuditLogService,
    );
    return { auditLog, events, controller };
}

describe("EventRegisterController export", () => {
    it("records the export before the register is read", async () => {
        const { auditLog, events, controller } = setup(async () => {
            expect(events.exportLines).not.toHaveBeenCalled();
        });
        const from = new Date("2026-01-01T00:00:00Z");

        const file = await controller.export(
            auditor,
            { from },
            { requestId: "req-1" },
        );

        expect(auditLog.record).toHaveBeenCalledExactlyOnceWith({
            tenantId: "tenant-1",
            actionType: "event_register_exported",
            actor: { type: "client", id: "auditor", display: "auditor" },
            after: { from: "2026-01-01T00:00:00.000Z", to: null },
            requestMeta: { requestId: "req-1" },
        });
        expect(events.exportLines).toHaveBeenCalledWith("tenant-1", { from });
        expect(await text(file.getStream())).toBe("manifest\n");
    });

    it("refuses an export that cannot be recorded", async () => {
        const { events, controller } = setup(async () => {
            throw new Error("database down");
        });

        await expect(controller.export(auditor, {}, {})).rejects.toThrow(
            "database down",
        );
        expect(events.exportLines).not.toHaveBeenCalled();
    });
});

describe("EventRegisterController list", () => {
    it("filters by the stored spelling of the session ID", async () => {
        const list = vi.fn().mockResolvedValue([]);
        const controller = new EventRegisterController(
            { list } as unknown as EventRegisterService,
            {} as unknown as AuditLogService,
        );

        await controller.list(auditor, {
            sessionId: "0F8B1C2E-5A6D-4E7F-8A9B-0C1D2E3F4A5B",
            limit: 10,
        });

        expect(list).toHaveBeenCalledExactlyOnceWith(
            "tenant-1",
            { sessionId: "0f8b1c2e-5a6d-4e7f-8a9b-0c1d2e3f4a5b" },
            10,
        );
    });
});
