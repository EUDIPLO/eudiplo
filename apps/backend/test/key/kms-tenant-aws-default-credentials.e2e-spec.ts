import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INestApplication } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { Test, TestingModule } from "@nestjs/testing";
import request from "supertest";
import {
    afterAll,
    beforeAll,
    beforeEach,
    describe,
    expect,
    test,
} from "vitest";
import { AppModule } from "../../src/app.module.js";
import { KmsTenantConfigService } from "../../src/crypto/key/kms/kms-tenant-config.service.js";
import { KmsTenantProviderStore } from "../../src/crypto/key/kms/kms-tenant-provider.store.js";
import type { KmsConfig } from "../../src/crypto/key/schemas/kms-config.schema.js";
import { createAppValidationPipe } from "../../src/shared/common/zod/zod-schema.util.js";
import { documentBundle } from "../shared/config-bundle.js";
import { getTenantAdminToken } from "../utils.js";

/**
 * With KMS_TENANT_AWS_DEFAULT_CREDENTIALS, a tenant's own KMS providers may
 * include an aws-kms provider that uses the AWS identity of the instance,
 * but only the operator adds it, by a folder kms.json. No test calls the provider, so nothing reaches
 * AWS.
 */
describe("Key Chain — tenant aws-kms providers on the instance's AWS identity (e2e)", () => {
    let app: INestApplication;
    let authToken: string;
    let tmpConfigDir: string;
    const TENANT_ID = "kms-aws-default-credentials";
    const AWS = { id: "aws", type: "aws-kms", region: "eu-central-1" };

    /** The tenant's own providers as stored. */
    const stored = async () =>
        (await app.get(KmsTenantProviderStore).read(TENANT_ID)).config;
    const put = (provider: Record<string, unknown>) =>
        request(app.getHttpServer())
            .put("/key-chain/providers/config")
            .set("Authorization", `Bearer ${authToken}`)
            .send({ providers: [provider] });

    beforeAll(async () => {
        tmpConfigDir = mkdtempSync(join(tmpdir(), "eudiplo-kms-aws-test-"));
        const moduleFixture: TestingModule = await Test.createTestingModule({
            imports: [
                ConfigModule.forRoot({
                    isGlobal: true,
                    load: [
                        () => ({
                            CONFIG_FOLDER: tmpConfigDir,
                            KMS_TENANT_AWS_DEFAULT_CREDENTIALS: true,
                        }),
                    ],
                }),
                AppModule,
            ],
        }).compile();

        app = moduleFixture.createNestApplication();
        app.useGlobalPipes(createAppValidationPipe());
        await app.init();

        const configService = app.get(ConfigService);
        authToken = await getTenantAdminToken(
            app,
            configService.getOrThrow<string>("AUTH_CLIENT_ID"),
            configService.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            TENANT_ID,
        );
    });

    beforeEach(() =>
        app.get(KmsTenantConfigService).deleteTenantConfig(TENANT_ID),
    );

    afterAll(async () => {
        await app.close();
        rmSync(tmpConfigDir, { recursive: true, force: true });
    });

    test("the API does not add such a provider, also with the setting on", async () => {
        const res = await put(AWS).expect(400);

        expect(res.body.message).toContain(
            "KMS_TENANT_AWS_DEFAULT_CREDENTIALS",
        );
        expect(await stored()).toBeNull();
        const plan = await request(app.getHttpServer())
            .post("/config-bundles/plan?mode=upsert")
            .set("Authorization", `Bearer ${authToken}`)
            .send(
                documentBundle(TENANT_ID, "KmsConfig", "kms", "kms.json", {
                    providers: [AWS],
                }),
            )
            .expect(201);
        expect(plan.body.applicable).toBe(false);
        expect(plan.body.items[0].issues).toContainEqual(
            expect.objectContaining({ code: "KMS_SETTING_REFUSED" }),
        );
    });

    test("a provider the operator stored loads and is kept, for its region only", async () => {
        // As the startup import of the tenant's folder kms.json stores it.
        await app
            .get(KmsTenantConfigService)
            .saveTenantConfig(TENANT_ID, { providers: [AWS] } as KmsConfig, {
                operator: true,
            });

        const config = await request(app.getHttpServer())
            .get("/key-chain/providers/config")
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(config.body.effectiveConfig.providers).toContainEqual(
            expect.objectContaining(AWS),
        );
        await put({ ...AWS, description: "kept" }).expect(200);

        await put({ ...AWS, region: "us-east-1" }).expect(400);
        expect((await stored())?.providers[0]).toMatchObject({
            region: "eu-central-1",
            description: "kept",
        });
    });
});
