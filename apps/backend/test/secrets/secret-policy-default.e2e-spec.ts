import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * EUDIPLO reads secret-policy.json in CONFIG_FOLDER as the secret policy, so
 * its bound grants decide which operator secrets the startup import accepts.
 */
describe("Secret policy in CONFIG_FOLDER", () => {
    let app: INestApplication;
    let runtimeFolder: string;
    const tenant = "policy-default";
    const keys = ["CONFIG_FOLDER", "CONFIG_IMPORT_MODE", "FOLDER", "E2E_X"];
    const before = Object.fromEntries(
        keys.map((key) => [key, process.env[key]]),
    );

    const write = (path: string, document: unknown) => {
        mkdirSync(join(path, ".."), { recursive: true });
        writeFileSync(path, JSON.stringify(document));
    };

    beforeAll(async () => {
        runtimeFolder = mkdtempSync(join(tmpdir(), "eudiplo-policy-default-"));
        const configFolder = join(runtimeFolder, "config");
        write(join(configFolder, "secret-policy.json"), {
            tenants: {
                [tenant]: {
                    bound: [
                        {
                            ref: "${env:E2E_X}",
                            fields: ["WebhookEndpoint:auth.config.value"],
                            destinations: ["https://hooks.example.com"],
                        },
                    ],
                },
            },
        });
        const folder = join(configFolder, tenant);
        write(join(folder, "info.json"), {
            $schema: schemaUrl("Tenant"),
            metadata: { generation: 1 },
            spec: { name: tenant, description: "Default secret policy" },
        });
        write(join(folder, "clients", "admin.json"), {
            $schema: schemaUrl("Client"),
            metadata: { generation: 1 },
            spec: {
                clientId: `${tenant}-admin`,
                secret: "policy-default-admin-secret",
                roles: ["issuance:manage", "tenant:admin"],
            },
        });
        write(join(folder, "webhook-endpoints", "hook.json"), {
            $schema: schemaUrl("WebhookEndpoint"),
            metadata: { generation: 1 },
            spec: {
                id: "hook",
                name: "hook",
                url: "https://hooks.example.com/operator",
                auth: {
                    type: "apiKey",
                    config: { headerName: "x-api-key", value: "${env:E2E_X}" },
                },
            },
        });

        process.env.E2E_X = "operator-api-key";
        Object.assign(process.env, {
            CONFIG_FOLDER: configFolder,
            CONFIG_IMPORT_MODE: "create",
            FOLDER: runtimeFolder,
        });
        // Imported after the environment is set, so the startup import runs.
        const { AppModule } = await import("../../src/app.module.js");
        const moduleFixture = await Test.createTestingModule({
            imports: [AppModule],
        }).compile();
        app = moduleFixture.createNestApplication();
        await app.init();
    }, 60_000);

    afterAll(async () => {
        await app?.close();
        rmSync(runtimeFolder, { recursive: true, force: true });
        for (const key of keys) {
            if (before[key] === undefined) delete process.env[key];
            else process.env[key] = before[key];
        }
    });

    it("accepts an operator secret that a bound grant of the policy names", async () => {
        const issued = await request(app.getHttpServer())
            .post("/api/oauth2/token")
            .send({
                grant_type: "client_credentials",
                client_id: `${tenant}-admin`,
                client_secret: "policy-default-admin-secret",
            })
            .expect(201);
        const response = await request(app.getHttpServer())
            .get("/issuer/webhook-endpoints/hook")
            .set("Authorization", `Bearer ${issued.body.access_token}`)
            .expect(200);
        // A reference is shown as written, never its value.
        expect(response.body.auth.config.value).toBe("${env:E2E_X}");
    });
});
