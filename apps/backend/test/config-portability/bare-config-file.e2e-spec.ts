import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import { type INestApplication, Logger } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { DataSource } from "typeorm";
import {
    afterAll,
    beforeAll,
    describe,
    expect,
    it,
    type MockInstance,
    vi,
} from "vitest";
import { TenantEntity } from "../../src/auth/tenant/entities/tenant.entity.js";
import { TenantService } from "../../src/auth/tenant/tenant.service.js";
import { WebhookEndpointEntity } from "../../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js";
import { ConfigImportOrchestratorService } from "../../src/platform/config-import/config-import-orchestrator.service.js";

// Kept apart from test/utils.ts: importing it before the environment is set
// turns the startup import off.

function restoreEnvironment(name: string, value: string | undefined): void {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
}

const document = (kind: "Tenant" | "WebhookEndpoint", spec: object) =>
    JSON.stringify({
        $schema: schemaUrl(kind),
        metadata: { generation: 1 },
        spec,
    });

const webhook = (id: string) => ({
    id,
    name: id,
    url: "https://hooks.example.com/eudiplo",
    auth: { type: "none" },
});

describe("bare files in a startup config folder", () => {
    let app: INestApplication;
    let runtimeFolder: string;
    let configRoot: string;
    let error: MockInstance;
    const originalEnvironment = {
        CONFIG_FOLDER: process.env.CONFIG_FOLDER,
        CONFIG_IMPORT_MODE: process.env.CONFIG_IMPORT_MODE,
        FOLDER: process.env.FOLDER,
    };

    const tenant = (id: string) =>
        app.get(DataSource).getRepository(TenantEntity).findOneBy({ id });
    const errors = () =>
        error.mock.calls.map((call) => String(call.at(-1))).join("\n");
    const write = (tenantId: string, file: string, content: string) => {
        const path = join(configRoot, tenantId, file);
        mkdirSync(join(path, ".."), { recursive: true });
        writeFileSync(path, content);
    };

    beforeAll(async () => {
        runtimeFolder = mkdtempSync(join(tmpdir(), "eudiplo-bare-files-"));
        configRoot = join(runtimeFolder, "config");
        // A tenant that does not exist yet, with a bare info.json.
        write("bare-new", "info.json", JSON.stringify({ name: "Bare new" }));
        // An existing tenant whose folder imports, until a file is bare.
        write(
            "bare-existing",
            "info.json",
            document("Tenant", { name: "Stored" }),
        );
        write(
            "bare-existing",
            "webhook-endpoints/first.json",
            document("WebhookEndpoint", webhook("first")),
        );

        process.env.CONFIG_FOLDER = configRoot;
        process.env.CONFIG_IMPORT_MODE = "upsert";
        process.env.FOLDER = runtimeFolder;
        error = vi.spyOn(Logger.prototype, "error");

        const { AppModule } = await import("../../src/app.module.js");
        const moduleFixture = await Test.createTestingModule({
            imports: [AppModule],
        }).compile();
        app = moduleFixture.createNestApplication();
        await app.init();
    }, 30_000);

    afterAll(async () => {
        error.mockRestore();
        await app?.close();
        rmSync(runtimeFolder, { recursive: true, force: true });
        restoreEnvironment("CONFIG_FOLDER", originalEnvironment.CONFIG_FOLDER);
        restoreEnvironment(
            "CONFIG_IMPORT_MODE",
            originalEnvironment.CONFIG_IMPORT_MODE,
        );
        restoreEnvironment("FOLDER", originalEnvironment.FOLDER);
    });

    it("does not create a tenant from a bare info.json and names the file and the upgrade", async () => {
        expect(await tenant("bare-new")).toBeNull();
        // As at the next start.
        error.mockClear();
        await expect(
            app.get(TenantService).setupTenant("bare-new"),
        ).resolves.toBe(false);
        expect(await tenant("bare-new")).toBeNull();
        expect(errors()).toMatch(
            /\[bare-new\] Failed to setup tenant: info\.json: The file holds only the Tenant content, without the document envelope .*eudiplo config upgrade/,
        );
        expect((await tenant("bare-existing"))?.name).toBe("Stored");
    });

    it("keeps the stored settings of an existing tenant and fails its folder import", async () => {
        write("bare-existing", "info.json", JSON.stringify({ name: "Bare" }));
        write(
            "bare-existing",
            "webhook-endpoints/second.json",
            document("WebhookEndpoint", webhook("second")),
        );
        error.mockClear();

        // As at the next start: the orchestrator runs once per process.
        await (
            app.get(ConfigImportOrchestratorService) as unknown as {
                executeImports(): Promise<void>;
            }
        ).executeImports();

        expect((await tenant("bare-existing"))?.name).toBe("Stored");
        expect(errors()).toMatch(
            /\[bare-existing\] Failed to import tenant: info\.json: The file holds only the Tenant content, .*eudiplo config upgrade/,
        );
        // Like any file that does not import, it stops the tenant's folder.
        expect(
            await app
                .get(DataSource)
                .getRepository(WebhookEndpointEntity)
                .countBy({ tenantId: "bare-existing", id: "second" }),
        ).toBe(0);
    });
});
