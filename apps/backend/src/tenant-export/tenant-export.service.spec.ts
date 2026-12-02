import { describe, expect, it, vi } from "vitest";
import type { AuditLogService } from "../audit-log/audit-log.service.js";
import { Role } from "../auth/roles/role.enum.js";
import {
    TenantExportRefusedError,
    type TenantExportRequest,
    TenantExportService,
} from "./tenant-export.service.js";

function service(record: AuditLogService["record"]) {
    const auditLog = { record } as unknown as AuditLogService;
    const exports = new (
        TenantExportService as unknown as new (
            ...args: unknown[]
        ) => TenantExportService
    )(
        // One repository per exported table, then the four services.
        ...Array.from({ length: TenantExportService.length - 4 }, () => ({})),
        {},
        {},
        auditLog,
        {
            get: () => "11.0.0",
        },
    );
    const archive = vi
        .spyOn(exports, "archive")
        .mockReturnValue((async function* () {})());
    return { exports, archive };
}

const request = (
    overrides: Partial<TenantExportRequest> = {},
): TenantExportRequest => ({
    tenantId: "t1",
    roles: [Role.TenantAdmin, Role.AuditRead],
    limitedToConfigurations: false,
    actor: { type: "client", id: "c1", display: "c1" },
    ...overrides,
});

describe("TenantExportService.start", () => {
    it("gives tenant:admin the full export and records it first", async () => {
        const record = vi.fn(async () => undefined);
        const { exports, archive } = service(record);

        const result = await exports.start(request());

        expect(result.variant).toBe("full");
        expect(record).toHaveBeenCalledWith(
            expect.objectContaining({
                tenantId: "t1",
                actionType: "tenant_exported",
                after: { variant: "full" },
            }),
        );
        expect(archive).toHaveBeenCalledWith("t1", "full");
    });

    it("gives audit:read the audit variant and refuses it the full one", async () => {
        const record = vi.fn(async () => undefined);
        const { exports } = service(record);

        await expect(
            exports.start(request({ roles: [Role.AuditRead] })),
        ).resolves.toMatchObject({ variant: "audit" });
        await expect(
            exports.start(
                request({ roles: [Role.AuditRead], variant: "full" }),
            ),
        ).rejects.toBeInstanceOf(TenantExportRefusedError);
        expect(record).toHaveBeenCalledTimes(1);
    });

    it("refuses the full export to a client limited to some configurations", async () => {
        const record = vi.fn(async () => undefined);
        const { exports, archive } = service(record);

        await expect(
            exports.start(request({ limitedToConfigurations: true })),
        ).rejects.toBeInstanceOf(TenantExportRefusedError);
        await expect(
            exports.start(
                request({ limitedToConfigurations: true, variant: "audit" }),
            ),
        ).resolves.toMatchObject({ variant: "audit" });
        expect(archive).toHaveBeenCalledTimes(1);
    });

    it("sends nothing when the export cannot be recorded", async () => {
        const { exports, archive } = service(
            vi.fn(async () => {
                throw new Error("database down");
            }),
        );

        await expect(exports.start(request())).rejects.toThrow("database down");
        expect(archive).not.toHaveBeenCalled();
    });
});
