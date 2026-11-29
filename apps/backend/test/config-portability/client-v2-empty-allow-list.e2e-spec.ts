import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Kept apart from test/utils.ts: importing it before the environment is set
// turns the startup import off.

const legacyClient = "legacy-shop";
const legacySecret = "legacy-shop-secret";

function restoreEnvironment(name: string, value: string | undefined): void {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
}

/**
 * 10.x read an empty allow-list as "every configuration"; 11.0 reads it as
 * "none". A Client v2 document with an empty list keeps its access: the v3
 * upgrade removes the list before the document is applied.
 */
describe("a Client v2 document with an empty allow-list", () => {
    let app: INestApplication;
    let runtimeFolder: string;
    const originalEnvironment = {
        CONFIG_FOLDER: process.env.CONFIG_FOLDER,
        CONFIG_IMPORT_MODE: process.env.CONFIG_IMPORT_MODE,
        FOLDER: process.env.FOLDER,
    };

    beforeAll(async () => {
        runtimeFolder = mkdtempSync(join(tmpdir(), "eudiplo-v2-allow-list-"));
        const configRoot = join(runtimeFolder, "config");
        mkdirSync(configRoot);
        const demoFolder = join(configRoot, "demo");
        cpSync(
            resolve(__dirname, "../../../../assets/config/demo"),
            demoFolder,
            { recursive: true },
        );
        writeFileSync(
            join(demoFolder, "clients", `${legacyClient}.json`),
            JSON.stringify({
                $schema: schemaUrl("Client", 2),
                metadata: { generation: 1 },
                spec: {
                    clientId: legacyClient,
                    secret: legacySecret,
                    roles: ["issuance:offer"],
                    allowedIssuanceConfigs: [],
                },
            }),
        );
        process.env.CONFIG_FOLDER = configRoot;
        process.env.CONFIG_IMPORT_MODE = "create";
        process.env.FOLDER = runtimeFolder;

        const { AppModule } = await import("../../src/app.module.js");
        const moduleFixture = await Test.createTestingModule({
            imports: [AppModule],
        }).compile();
        app = moduleFixture.createNestApplication();
        await app.init();
    }, 30_000);

    afterAll(async () => {
        await app?.close();
        rmSync(runtimeFolder, { recursive: true, force: true });
        restoreEnvironment("CONFIG_FOLDER", originalEnvironment.CONFIG_FOLDER);
        restoreEnvironment(
            "CONFIG_IMPORT_MODE",
            originalEnvironment.CONFIG_IMPORT_MODE,
        );
        restoreEnvironment("FOLDER", originalEnvironment.FOLDER);
    });

    const token = async (clientId: string, clientSecret: string) => {
        const response = await request(app.getHttpServer())
            .post("/api/oauth2/token")
            .send({
                grant_type: "client_credentials",
                client_id: clientId,
                client_secret: clientSecret,
            })
            .expect(201);
        return `Bearer ${response.body.access_token}`;
    };

    it("is stored without the list and may still create offers", async () => {
        const stored = await request(app.getHttpServer())
            .get(`/client/${legacyClient}`)
            .set(
                "Authorization",
                await token("test-client", "test-client-secret"),
            )
            .expect(200);
        expect(stored.body.allowedIssuanceConfigs ?? null).toBeNull();

        await request(app.getHttpServer())
            .post("/issuer/offer")
            .set("Authorization", await token(legacyClient, legacySecret))
            .send({
                response_type: "uri",
                credentialConfigurationIds: ["citizen"],
                flow: "pre_authorized_code",
            })
            .expect(201);
    });
});
