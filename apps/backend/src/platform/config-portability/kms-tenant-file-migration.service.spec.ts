import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryKmsTenantProviderStore } from "../../../test/key/kms-tenant-provider.store.fake.js";
import type { KmsTenantProviderStore } from "../../crypto/key/kms/kms-tenant-provider.store.js";
import { KmsTenantFileMigrationService } from "./kms-tenant-file-migration.service.js";

const vault = {
    id: "vault",
    type: "vault",
    vaultUrl: "https://vault.example",
    // A placeholder outside a credential, which only the operator may write.
    description: "${EUDIPLO_ACME__VAULT_NAME}",
    vaultToken: "${env:EUDIPLO_ACME__VAULT_TOKEN}",
};

describe("KmsTenantFileMigrationService", () => {
    let configFolder: string;

    beforeEach(() => {
        configFolder = mkdtempSync(join(tmpdir(), "kms-migration-"));
        mkdirSync(join(configFolder, "acme"));
        mkdirSync(join(configFolder, "globex"));
    });

    afterEach(() => {
        rmSync(configFolder, { recursive: true, force: true });
        vi.restoreAllMocks();
    });

    function setup() {
        const store = new InMemoryKmsTenantProviderStore();
        const saveTenantConfig = vi.fn(
            async (
                tenantId: string,
                config: unknown,
                writer: { fileImport?: boolean },
            ) =>
                (await store.replace(tenantId, config as never, writer))
                    ? (config as never)
                    : null,
        );
        const reportTenantProviders = vi.fn(async () => {});
        const runImports = vi.fn(async () => {});
        const importGate = { markImported: vi.fn() };
        const service = new KmsTenantFileMigrationService(
            {
                get: (key: string) =>
                    key === "CONFIG_FOLDER" ? configFolder : undefined,
            } as never,
            { runImports } as never,
            { reportTenantProviders } as never,
            { saveTenantConfig } as never,
            store as unknown as KmsTenantProviderStore,
            importGate as never,
            {
                find: async () => [{ id: "acme" }, { id: "globex" }],
            } as never,
        );
        return {
            service,
            store,
            saveTenantConfig,
            reportTenantProviders,
            runImports,
            importGate,
        };
    }

    const writeFile = (tenantId: string, content: string) =>
        writeFileSync(join(configFolder, tenantId, "kms.json"), content);

    it("imports a tenant kms.json once, as the operator's file with its placeholders", async () => {
        writeFile("acme", JSON.stringify({ providers: [vault] }));
        const log = vi
            .spyOn(Logger.prototype, "log")
            .mockImplementation(() => {});
        const { service, store, saveTenantConfig } = setup();

        await service.onApplicationBootstrap();

        expect(saveTenantConfig).toHaveBeenCalledWith(
            "acme",
            { providers: [vault] },
            { operator: true, fileImport: true },
        );
        expect((await store.read("acme")).config).toEqual({
            providers: [vault],
        });
        expect((await store.read("globex")).config).toBeNull();
        expect(log).toHaveBeenCalledWith(
            expect.stringContaining("no longer reads this file"),
        );

        // A later start, also after the tenant removed its providers.
        await store.replace("acme", null);
        await service.onApplicationBootstrap();
        expect(saveTenantConfig).toHaveBeenCalledTimes(1);
        expect((await store.read("acme")).config).toBeNull();
    });

    it("reads a file wrapped in a configuration document", async () => {
        writeFile(
            "acme",
            JSON.stringify({
                $schema: schemaUrl("KmsConfig"),
                metadata: { generation: 2 },
                spec: { providers: [vault] },
            }),
        );
        const { service, store } = setup();

        await service.onApplicationBootstrap();

        expect((await store.read("acme")).config?.providers).toEqual([vault]);
    });

    it("imports after the startup config import only a file whose tenant it left without a configuration", async () => {
        writeFile("acme", JSON.stringify({ providers: [vault] }));
        writeFile("globex", JSON.stringify({ providers: [vault] }));
        const { service, store, saveTenantConfig, runImports } = setup();
        // The folder plan of acme applied its kms.json; that of globex did
        // not, for example because another file blocked it.
        runImports.mockImplementation(async () => {
            await store.replace("acme", { providers: [] } as never);
        });

        await service.onApplicationBootstrap();

        expect(runImports).toHaveBeenCalled();
        expect(saveTenantConfig).toHaveBeenCalledTimes(1);
        expect(saveTenantConfig.mock.calls[0][0]).toBe("globex");
        expect((await store.read("acme")).config).toEqual({ providers: [] });
    });

    it("logs a file it cannot import without quoting it, imports the others and tries again at the next start", async () => {
        writeFile("acme", '{ "providers": [ "vaultToken": "s3cret" ');
        writeFile("globex", JSON.stringify({ providers: [vault] }));
        const error = vi
            .spyOn(Logger.prototype, "error")
            .mockImplementation(() => {});
        const { service, store, saveTenantConfig } = setup();

        await service.onApplicationBootstrap();

        expect(error).toHaveBeenCalledTimes(1);
        expect(error.mock.calls[0][0]).toContain("[acme]");
        expect(error.mock.calls[0][0]).not.toContain("s3cret");
        // The tenant hears the reason, without the file's path or content.
        const recorded = (await store.read("acme")).fileImportError;
        expect(recorded).toContain("not valid JSON");
        expect(recorded).not.toContain("s3cret");
        expect(recorded).not.toContain(configFolder);
        expect((await store.read("globex")).config?.providers).toEqual([vault]);

        writeFile("acme", JSON.stringify({ providers: [vault] }));
        await service.onApplicationBootstrap();
        expect(saveTenantConfig).toHaveBeenLastCalledWith(
            "acme",
            { providers: [vault] },
            { operator: true, fileImport: true },
        );
    });

    it("opens the import gate once the import ran, also when it failed", async () => {
        const { service, importGate, runImports } = setup();
        await service.onApplicationBootstrap();
        expect(importGate.markImported).toHaveBeenCalledTimes(1);

        const failing = setup();
        failing.runImports.mockRejectedValue(new Error("database down"));
        await expect(failing.service.onApplicationBootstrap()).rejects.toThrow(
            "database down",
        );
        expect(failing.importGate.markImported).toHaveBeenCalledTimes(1);
        expect(runImports).toHaveBeenCalled();
    });

    it("reports the tenants' providers after the import", async () => {
        {
            const { service, reportTenantProviders } = setup();

            await service.onApplicationBootstrap();

            expect(reportTenantProviders).toHaveBeenCalledWith([
                "acme",
                "globex",
            ]);
        }
    });
});
