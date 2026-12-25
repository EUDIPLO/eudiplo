import { ForbiddenException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { rolesAllow } from "../../../test/roles-guard.js";
import { Role } from "../../auth/roles/role.enum.js";
import type { TokenPayload } from "../../auth/token.decorator.js";
import { KeyChainController } from "./key-chain.controller.js";
import type { KeyChainService } from "./key-chain.service.js";

describe("KeyChainController role checks", () => {
    it.each([
        "getProviders",
        "getProvidersHealth",
        "getAll",
        "getById",
    ] as const)("%s accepts keys:manage and the read roles", (handler) => {
        const allows = (roles: Role[]) =>
            rolesAllow(KeyChainController, handler, roles);
        expect(allows([Role.Keys])).toBe(true);
        expect(allows([Role.IssuanceRead])).toBe(true);
        expect(allows([Role.PresentationRead])).toBe(true);
        expect(allows([Role.Issuances])).toBe(true);
        expect(allows([Role.TenantAdmin])).toBe(true);
        expect(allows([Role.Clients])).toBe(false);
        expect(allows([Role.SessionsRead])).toBe(false);
    });

    it.each([
        "getProviders",
        "getProvidersHealth",
        "getAll",
        "getById",
    ] as const)(
        "%s accepts kms:manage, which includes keys:manage",
        (handler) => {
            expect(rolesAllow(KeyChainController, handler, [Role.Kms])).toBe(
                true,
            );
        },
    );

    it.each([
        "create",
        "import",
        "update",
        "delete",
        "rotate",
        "createCsr",
    ] as const)("%s needs keys:manage", (handler) => {
        const allows = (roles: Role[]) =>
            rolesAllow(KeyChainController, handler, roles);
        expect(allows([Role.Keys])).toBe(true);
        expect(allows([Role.KeysExport])).toBe(true);
        expect(allows([Role.TenantAdmin])).toBe(true);
        // Whoever sets the KMS providers decides where keys are held.
        expect(allows([Role.Kms])).toBe(true);
        expect(allows([Role.Issuances])).toBe(false);
        expect(allows([Role.Presentations])).toBe(false);
        expect(allows([Role.IssuanceRead])).toBe(false);
    });

    it("export needs keys:export, not keys:manage or kms:manage", () => {
        const allows = (roles: Role[]) =>
            rolesAllow(KeyChainController, "export", roles);
        expect(allows([Role.Keys])).toBe(false);
        expect(allows([Role.Kms])).toBe(false);
        expect(allows([Role.Issuances, Role.Presentations])).toBe(false);
        expect(allows([Role.KeysExport])).toBe(true);
        expect(allows([Role.TenantAdmin])).toBe(true);
        expect(allows([Role.Tenants])).toBe(true);
    });

    it.each([
        "getTenantKmsConfig",
        "updateTenantKmsConfig",
        "deleteTenantKmsConfig",
    ] as const)("%s needs kms:manage, not keys:manage", (handler) => {
        const allows = (roles: Role[]) =>
            rolesAllow(KeyChainController, handler, roles);
        expect(allows([Role.Keys])).toBe(false);
        expect(allows([Role.Issuances, Role.Presentations])).toBe(false);
        expect(allows([Role.Kms])).toBe(true);
        // keys:export guarded these routes before kms:manage existed.
        expect(allows([Role.KeysExport])).toBe(true);
        expect(allows([Role.TenantAdmin])).toBe(true);
        expect(allows([Role.Tenants])).toBe(true);
    });
});

describe("KeyChainController export audit entry", () => {
    const token = {
        roles: [Role.KeysExport],
        entity: { id: "tenant-a" },
        client: { clientId: "exporter" },
    } as unknown as TokenPayload;
    const requestMeta = { requestId: "req-1" };
    // The export escapes `${` in its values, the ID too; the entry names the
    // key chain as stored.
    const exportedKey = (d?: string) => ({
        id: "chain-as-exported",
        key: { kty: "EC", crv: "P-256", x: "x", y: "y", d },
    });
    const setup = (exportKeyChain: ReturnType<typeof vi.fn>) => {
        const record = vi.fn().mockResolvedValue(undefined);
        const controller = new KeyChainController(
            { export: exportKeyChain } as unknown as KeyChainService,
            {} as never,
            {} as never,
            { record } as never,
        );
        return { controller, record };
    };

    it.each([
        ["a database-held key", "private-d", true],
        ["a key of an external KMS", undefined, false],
    ])("records the export of %s, never the key", async (_, d, privateKey) => {
        const exported = exportedKey(d);
        const { controller, record } = setup(
            vi.fn().mockResolvedValue(exported),
        );

        await expect(
            controller.export(token, "chain", requestMeta),
        ).resolves.toBe(exported);

        expect(record).toHaveBeenCalledTimes(1);
        const entry = record.mock.calls[0][0];
        expect(entry).toEqual({
            tenantId: "tenant-a",
            actionType: "key_chain_exported",
            actor: { type: "client", id: "exporter", display: "exporter" },
            after: { id: "chain", privateKey },
            requestMeta,
        });
        expect(JSON.stringify(entry)).not.toContain("private-d");
    });

    it("hands out no key when the entry cannot be written", async () => {
        const { controller, record } = setup(
            vi.fn().mockResolvedValue(exportedKey("private-d")),
        );
        record.mockRejectedValue(new Error("database down"));

        await expect(
            controller.export(token, "chain", requestMeta),
        ).rejects.toThrow("database down");
    });

    it("records nothing for a refused export", async () => {
        const { controller, record } = setup(
            vi.fn().mockRejectedValue(new ForbiddenException("off")),
        );

        await expect(
            controller.export(token, "chain", requestMeta),
        ).rejects.toThrow(ForbiddenException);
        expect(record).not.toHaveBeenCalled();
    });
});
