import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { KeyChainType } from "../../src/crypto/key/dto/key-chain-create.dto.js";
import { createAppValidationPipe } from "../../src/shared/common/zod/zod-schema.util.js";
import { mockKms, startKmsServer } from "../shared/http-kms-mock.js";
import { getToken } from "../utils.js";

const PROVIDER_ID = "operator-kms";
const VARIABLE = "E2E_OPERATOR_KMS_TOKEN";
const TOKEN = "operator-kms-bearer-from-env";

/**
 * A whole ${NAME} in a credential of the global kms.json is the secret
 * reference ${env:NAME} of the instance: read when the provider is used, and
 * sent to the provider as the variable's value, never as its text.
 */
describe("Key Chain — reference in a credential of the global kms.json (e2e)", () => {
    let kmsServer: Server;
    let app: INestApplication;
    let configFolder: string;
    let authToken: string;
    const before = process.env[VARIABLE];

    beforeAll(async () => {
        const { server, baseUrl } = await startKmsServer();
        kmsServer = server;
        process.env[VARIABLE] = TOKEN;

        configFolder = mkdtempSync(join(tmpdir(), "eudiplo-global-kms-ref-"));
        writeFileSync(
            join(configFolder, "kms.json"),
            JSON.stringify({
                defaultProvider: "db",
                providers: [
                    { id: "db", type: "db" },
                    {
                        id: PROVIDER_ID,
                        type: "http",
                        baseUrl,
                        auth: { type: "bearer", token: `\${${VARIABLE}}` },
                        algorithms: ["ES256"],
                    },
                ],
            }),
        );

        const moduleFixture = await Test.createTestingModule({
            imports: [
                ConfigModule.forRoot({
                    isGlobal: true,
                    load: [() => ({ CONFIG_FOLDER: configFolder })],
                }),
                AppModule,
            ],
        }).compile();
        app = moduleFixture.createNestApplication();
        app.useGlobalPipes(createAppValidationPipe());
        await app.init();

        const config = app.get(ConfigService);
        authToken = await getToken(
            app,
            config.getOrThrow<string>("AUTH_CLIENT_ID"),
            config.getOrThrow<string>("AUTH_CLIENT_SECRET"),
        );
    });

    afterAll(async () => {
        await app?.close();
        await new Promise<void>((resolve) => kmsServer?.close(() => resolve()));
        rmSync(configFolder, { recursive: true, force: true });
        if (before === undefined) delete process.env[VARIABLE];
        else process.env[VARIABLE] = before;
    });

    test("sends the variable's value to the provider", async () => {
        mockKms.lastAuthorization = undefined;
        await request(app.getHttpServer())
            .post("/key-chain")
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                type: KeyChainType.Standalone,
                usageType: "attestation",
                kmsProvider: PROVIDER_ID,
                description: "Key in the operator's KMS",
            })
            .expect(201);
        expect(mockKms.lastAuthorization).toBe(`Bearer ${TOKEN}`);
    });
});
