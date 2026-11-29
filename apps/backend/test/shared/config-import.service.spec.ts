import {
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CreateClientDto } from "../../src/auth/client/dto/create-client.dto.js";
import { CreateClientSchema } from "../../src/auth/client/schemas/client.schema.js";
import { ConfigImportService } from "../../src/platform/config-import/config-import.service.js";
import { ConfigImportModeService } from "../../src/platform/config-import/config-import-mode.service.js";
import { ConfigMigrationService } from "../../src/platform/config-portability/config-migration.service.js";
import { ConfigResourceRegistry } from "../../src/platform/config-portability/config-resource.registry.js";

function createConfigServiceStub(
    configFolder: string,
    importMode = "create",
    strict = "ignore",
) {
    return {
        getOrThrow: (key: string) => {
            if (key === "CONFIG_FOLDER") {
                return configFolder;
            }
            throw new Error(`Unexpected getOrThrow(${key})`);
        },
        get: (key: string) => {
            if (key === "CONFIG_IMPORT_MODE") {
                return importMode;
            }
            if (key === "CONFIG_VARIABLE_STRICT") {
                return strict;
            }
            return undefined;
        },
    } as unknown as ConfigService;
}

describe("ConfigImportService", () => {
    let tmpRoot: string;
    let service: ConfigImportService;

    beforeEach(() => {
        tmpRoot = mkdtempSync(join(tmpdir(), "eudiplo-config-import-"));
        const config = createConfigServiceStub(tmpRoot);
        service = new ConfigImportService(
            config,
            new ConfigImportModeService(config),
        );
    });

    afterEach(() => {
        rmSync(tmpRoot, { recursive: true, force: true });
        vi.restoreAllMocks();
    });

    it("validates a raw Zod schema", async () => {
        const result = await service.validateConfig(
            "/tmp/tenant-a/clients/client.json",
            "client.json",
            {
                clientId: "alpha",
                roles: ["clients:manage"],
                allowedPresentationConfigs: null,
                allowedIssuanceConfigs: null,
            },
            CreateClientSchema,
            { name: "tenant-a" },
            "client config",
        );

        expect(result.isValid).toBe(true);
        expect(result.data).toMatchObject({
            clientId: "alpha",
            roles: ["clients:manage"],
        });
    });

    it("rejects invalid payloads with a raw Zod schema", async () => {
        const result = await service.validateConfig(
            "/tmp/tenant-a/clients/client.json",
            "client.json",
            {
                clientId: "",
                roles: [],
            },
            CreateClientSchema,
            { name: "tenant-a" },
            "client config",
        );

        expect(result.isValid).toBe(false);
    });

    it("rejects client IDs containing whitespace or unsupported characters", async () => {
        const result = await service.validateConfig(
            "/tmp/tenant-a/clients/client.json",
            "client.json",
            {
                clientId: "car entry",
                roles: ["clients:manage"],
            },
            CreateClientSchema,
            { name: "tenant-a" },
            "client config",
        );

        expect(result.isValid).toBe(false);
    });

    it("includes the file path in validation error logs", async () => {
        const errorSpy = vi
            .spyOn(Logger.prototype, "error")
            .mockImplementation(() => undefined as any);

        await service.validateConfig(
            "/tmp/tenant-a/clients/client.json",
            "client.json",
            {
                clientId: "",
                roles: [],
            },
            CreateClientSchema,
            { name: "tenant-a" },
            "client config",
        );

        expect(errorSpy).toHaveBeenCalledWith(
            expect.any(Object),
            expect.stringContaining("/tmp/tenant-a/clients/client.json"),
        );
    });

    it("supports createZodDto classes", async () => {
        const result = await service.validateConfig(
            "/tmp/tenant-a/clients/client.json",
            "client.json",
            {
                clientId: "alpha",
                roles: ["clients:manage"],
                allowedPresentationConfigs: null,
                allowedIssuanceConfigs: null,
            },
            CreateClientDto,
            { name: "tenant-a" },
            "client config",
        );

        expect(result.isValid).toBe(true);
    });

    it("fails closed when validation schema is unsupported", async () => {
        await expect(
            service.validateConfig(
                "/tmp/tenant-a/clients/client.json",
                "client.json",
                { clientId: "alpha" },
                {} as any,
                { name: "tenant-a" },
                "client config",
            ),
        ).rejects.toThrow(/no Zod schema/i);
    });

    it("imports valid configs and skips invalid ones without calling callbacks for them", async () => {
        const tenantFolder = join(tmpRoot, "tenant-a", "clients");
        rmSync(tenantFolder, { recursive: true, force: true });
        mkdirSync(tenantFolder, { recursive: true });
        writeFileSync(
            join(tenantFolder, "bad.json"),
            JSON.stringify({
                clientId: "",
                roles: [],
            }),
            "utf8",
        );
        writeFileSync(
            join(tenantFolder, "good.json"),
            JSON.stringify({
                clientId: "alpha",
                roles: ["clients:manage"],
                allowedPresentationConfigs: null,
                allowedIssuanceConfigs: null,
            }),
            "utf8",
        );

        const processItem = vi.fn();
        const deleteExisting = vi.fn();

        await service.importConfigsForTenant("tenant-a", {
            subfolder: "clients",
            fileExtension: ".json",
            validationSchema: CreateClientSchema,
            resourceType: "client config",
            loadData: (filePath) => JSON.parse(readFileSync(filePath, "utf8")),
            checkExists: vi.fn().mockResolvedValue(false),
            deleteExisting,
            processItem,
        });

        expect(processItem).toHaveBeenCalledTimes(1);
        expect(processItem.mock.calls[0]).toContainEqual(
            expect.objectContaining({ clientId: "alpha" }),
        );
        expect(deleteExisting).not.toHaveBeenCalled();
    });

    it("imports nothing when CONFIG_IMPORT_MODE is disabled", async () => {
        const tenantFolder = join(tmpRoot, "tenant-a", "clients");
        mkdirSync(tenantFolder, { recursive: true });
        writeFileSync(
            join(tenantFolder, "good.json"),
            JSON.stringify({
                clientId: "alpha",
                roles: ["clients:manage"],
                allowedPresentationConfigs: null,
                allowedIssuanceConfigs: null,
            }),
            "utf8",
        );
        const config = createConfigServiceStub(tmpRoot, "disabled");
        const disabled = new ConfigImportService(
            config,
            new ConfigImportModeService(config),
        );
        const checkExists = vi.fn().mockResolvedValue(false);
        const processItem = vi.fn();

        await disabled.importConfigsForTenant("tenant-a", {
            subfolder: "clients",
            fileExtension: ".json",
            validationSchema: CreateClientSchema,
            resourceType: "client config",
            loadData: (filePath) => JSON.parse(readFileSync(filePath, "utf8")),
            checkExists,
            processItem,
        });

        expect(checkExists).not.toHaveBeenCalled();
        expect(processItem).not.toHaveBeenCalled();
    });

    describe("with the migration service", () => {
        const importer = (strict = "ignore") => {
            const config = createConfigServiceStub(tmpRoot, "create", strict);
            const registry = new ConfigResourceRegistry();
            return new ConfigImportService(
                config,
                new ConfigImportModeService(config),
                new ConfigMigrationService(registry),
                undefined,
                registry,
            );
        };
        const writeClients = (withDocument = true) => {
            const folder = join(tmpRoot, "tenant-a", "clients");
            mkdirSync(folder, { recursive: true });
            writeFileSync(
                join(folder, "bare.json"),
                JSON.stringify({ clientId: "bare", roles: ["issuance:offer"] }),
            );
            if (!withDocument) return;
            writeFileSync(
                join(folder, "document.json"),
                JSON.stringify({
                    $schema: schemaUrl("Client"),
                    metadata: { generation: 1 },
                    spec: { clientId: "document", roles: ["issuance:offer"] },
                }),
            );
        };
        const options = (processItem: ReturnType<typeof vi.fn>) => ({
            subfolder: "clients",
            fileExtension: ".json",
            validationSchema: CreateClientSchema,
            resourceType: "client config",
            checkExists: vi.fn().mockResolvedValue(false),
            processItem,
        });

        it("skips a bare client file with a reason naming it and imports the documents", async () => {
            writeClients();
            const error = vi
                .spyOn(Logger.prototype, "error")
                .mockImplementation(() => undefined);
            const processItem = vi.fn();

            await importer().importConfigsForTenant(
                "tenant-a",
                options(processItem),
            );

            expect(processItem).toHaveBeenCalledTimes(1);
            expect(processItem.mock.calls[0]).toContainEqual(
                expect.objectContaining({ clientId: "document" }),
            );
            expect(error).toHaveBeenCalledWith(
                expect.stringMatching(
                    /Failed to import client config bare\.json .*: clients\/bare\.json: The file holds only the Client content, without the document envelope .*eudiplo config upgrade/,
                ),
            );
        });

        it("aborts on a bare client file with CONFIG_VARIABLE_STRICT=abort", async () => {
            // Only the bare file: the order of the files is the file system's.
            writeClients(false);
            vi.spyOn(Logger.prototype, "error").mockImplementation(
                () => undefined,
            );
            const processItem = vi.fn();

            await expect(
                importer("abort").importConfigsForTenant(
                    "tenant-a",
                    options(processItem),
                ),
            ).rejects.toMatchObject({
                file: "clients/bare.json",
                issue: expect.objectContaining({ code: "BARE_CONFIG_FILE" }),
            });
            expect(processItem).not.toHaveBeenCalled();
        });
    });
});
