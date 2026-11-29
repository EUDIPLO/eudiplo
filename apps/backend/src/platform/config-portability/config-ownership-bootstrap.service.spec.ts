import { createHash } from "node:crypto";
import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import { Logger } from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs", () => ({
    existsSync: vi.fn(),
    readFileSync: vi.fn(),
}));

import { existsSync, readFileSync } from "node:fs";
import { ConfigMigrationService } from "./config-migration.service.js";
import { ConfigOwnershipBootstrapService } from "./config-ownership-bootstrap.service.js";
import { ConfigResourceRegistry } from "./config-resource.registry.js";

describe("ConfigOwnershipBootstrapService", () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.clearAllMocks();
    });

    it("skips a tenant ID that is no folder name and records the others", async () => {
        vi.mocked(existsSync).mockImplementation(
            (path) => String(path) === "/config/tenant-a/kms.json",
        );
        vi.mocked(readFileSync).mockReturnValue(
            Buffer.from(JSON.stringify({ providers: [] })),
        );
        const ownershipService = {
            findStored: vi.fn().mockResolvedValue(null),
            markApplied: vi.fn().mockResolvedValue(undefined),
        };
        const service = new ConfigOwnershipBootstrapService(
            { get: vi.fn(() => "/config") } as any,
            ownershipService as any,
            {
                isDocument: vi.fn(() => false),
                documentOfFile: vi.fn(() => ({})),
                normalize: vi.fn(() => ({ metadata: {} })),
            } as any,
            { resolve: vi.fn(() => "enabled") } as any,
            {
                find: vi
                    .fn()
                    .mockResolvedValue([
                        { id: "x/../victim" },
                        { id: "tenant-a" },
                    ]),
            } as any,
        );

        const warn = vi
            .spyOn(Logger.prototype, "warn")
            .mockImplementation(() => undefined);

        await service.onApplicationBootstrap();

        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining(
                "[x/../victim] The tenant ID is not a folder name",
            ),
        );
        expect(existsSync).toHaveBeenCalledTimes(1);
        expect(existsSync).toHaveBeenCalledWith("/config/tenant-a/kms.json");
        expect(ownershipService.markApplied).toHaveBeenCalledTimes(1);
        expect(ownershipService.markApplied).toHaveBeenCalledWith(
            expect.objectContaining({ tenantId: "tenant-a" }),
        );
    });

    it("skips a kms.json that is not JSON without quoting it and records the others", async () => {
        vi.mocked(existsSync).mockReturnValue(true);
        vi.mocked(readFileSync).mockImplementation((path) =>
            Buffer.from(
                String(path) === "/config/tenant-a/kms.json"
                    ? "hvs.stored-secret"
                    : JSON.stringify({ providers: [] }),
            ),
        );
        const ownershipService = {
            findStored: vi.fn().mockResolvedValue(null),
            markApplied: vi.fn().mockResolvedValue(undefined),
        };
        const service = new ConfigOwnershipBootstrapService(
            { get: vi.fn(() => "/config") } as any,
            ownershipService as any,
            {
                isDocument: vi.fn(() => false),
                documentOfFile: vi.fn(() => ({})),
                normalize: vi.fn(() => ({ metadata: {} })),
            } as any,
            { resolve: vi.fn(() => "enabled") } as any,
            {
                find: vi
                    .fn()
                    .mockResolvedValue([
                        { id: "tenant-a" },
                        { id: "tenant-b" },
                    ]),
            } as any,
        );
        const warn = vi
            .spyOn(Logger.prototype, "warn")
            .mockImplementation(() => undefined);

        await service.onApplicationBootstrap();

        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining(
                "[tenant-a] /config/tenant-a/kms.json is not JSON or no configuration document",
            ),
        );
        expect(JSON.stringify(warn.mock.calls)).not.toContain("stored-secret");
        expect(ownershipService.markApplied).toHaveBeenCalledTimes(1);
        expect(ownershipService.markApplied).toHaveBeenCalledWith(
            expect.objectContaining({ tenantId: "tenant-b" }),
        );
    });

    it("skips a kms.json that is a document the backend cannot read and records the others", async () => {
        vi.mocked(existsSync).mockReturnValue(true);
        vi.mocked(readFileSync).mockImplementation((path) =>
            Buffer.from(
                JSON.stringify(
                    String(path) === "/config/tenant-a/kms.json"
                        ? { $schema: "other", spec: {} }
                        : { providers: [] },
                ),
            ),
        );
        const ownershipService = {
            findStored: vi.fn().mockResolvedValue(null),
            markApplied: vi.fn().mockResolvedValue(undefined),
        };
        const service = new ConfigOwnershipBootstrapService(
            { get: vi.fn(() => "/config") } as any,
            ownershipService as any,
            {
                isDocument: vi.fn((payload) => "$schema" in payload),
                upgrade: vi.fn(() => {
                    throw new Error("unsupported document");
                }),
                documentOfFile: vi.fn(() => ({})),
                normalize: vi.fn(() => ({ metadata: {} })),
            } as any,
            { resolve: vi.fn(() => "enabled") } as any,
            {
                find: vi
                    .fn()
                    .mockResolvedValue([
                        { id: "tenant-a" },
                        { id: "tenant-b" },
                    ]),
            } as any,
        );
        const warn = vi
            .spyOn(Logger.prototype, "warn")
            .mockImplementation(() => undefined);

        await service.onApplicationBootstrap();

        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining("[tenant-a] /config/tenant-a/kms.json"),
        );
        expect(ownershipService.markApplied).toHaveBeenCalledTimes(1);
        expect(ownershipService.markApplied).toHaveBeenCalledWith(
            expect.objectContaining({ tenantId: "tenant-b" }),
        );
    });

    it.each([
        ["a bare kms.json, as the backend writes it", { providers: [] }, 1],
        [
            "a KmsConfig document",
            {
                $schema: schemaUrl("KmsConfig"),
                metadata: { generation: 4 },
                spec: { providers: [] },
            },
            4,
        ],
    ])("records %s with its generation", async (_, content, generation) => {
        vi.mocked(existsSync).mockReturnValue(true);
        const raw = JSON.stringify(content);
        vi.mocked(readFileSync).mockReturnValue(Buffer.from(raw));
        const ownershipService = {
            findStored: vi.fn().mockResolvedValue(null),
            markApplied: vi.fn().mockResolvedValue(undefined),
        };
        const service = new ConfigOwnershipBootstrapService(
            { get: vi.fn(() => "/config") } as any,
            ownershipService as any,
            new ConfigMigrationService(new ConfigResourceRegistry()),
            { resolve: vi.fn(() => "enabled") } as any,
            { find: vi.fn().mockResolvedValue([{ id: "tenant-a" }]) } as any,
        );
        const warn = vi
            .spyOn(Logger.prototype, "warn")
            .mockImplementation(() => undefined);

        await service.onApplicationBootstrap();

        expect(warn).not.toHaveBeenCalled();
        expect(ownershipService.markApplied).toHaveBeenCalledWith({
            tenantId: "tenant-a",
            kind: "KmsConfig",
            resourceId: "kms",
            ownership: "file-managed",
            generation,
            source: "folder:/config/tenant-a",
            sourceHash: createHash("sha256").update(raw).digest("hex"),
        });
    });
});
