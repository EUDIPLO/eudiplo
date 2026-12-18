import { rmSync } from "node:fs";
import { ConfigService } from "@nestjs/config";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test, TestingModule } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AllExceptionsFilter } from "../../src/all-exceptions.filter.js";
import { AppModule } from "../../src/app.module.js";
import {
    configureBodyParsers,
    GLOBAL_PREFIX_EXCLUSIONS,
} from "../../src/main.helpers.js";
import { createAppValidationPipe } from "../../src/shared/common/zod/zod-schema.util.js";

/**
 * Issue #1951: an `application/json` body that does not parse is answered at
 * the wallet-facing OID4VCI endpoints with the endpoint's error code
 * (OID4VCI 1.0 Sections 8.3.1.2, 9.3 and 11.3), not with the generic
 * `Bad Request` body. The body parser refuses the body before routing, so
 * neither the tenant nor the access token is looked at.
 */
describe("OID4VCI request with malformed JSON (e2e)", () => {
    const tenant = "malformed-json-tenant";
    // A credential request cut off inside the string of the `jwt` proof.
    const truncated =
        '{"credential_configuration_id":"pid","proofs":{"jwt":["eyJhbGciOiJFUzI1NiIs';
    let app: NestExpressApplication;

    beforeAll(async () => {
        rmSync("../../tmp/service.db", { force: true });
        const moduleFixture: TestingModule = await Test.createTestingModule({
            imports: [AppModule],
        }).compile();
        app = moduleFixture.createNestApplication<NestExpressApplication>();
        // As in bootstrap.ts: wallet-facing routes stay outside `/api`.
        configureBodyParsers(app);
        app.setGlobalPrefix("api", { exclude: GLOBAL_PREFIX_EXCLUSIONS });
        app.useGlobalPipes(createAppValidationPipe());
        app.useGlobalFilters(new AllExceptionsFilter());
        await app.init();

        const config = app.get(ConfigService);
        const token = await request(app.getHttpServer())
            .post("/api/oauth2/token")
            .send({
                grant_type: "client_credentials",
                client_id: config.getOrThrow<string>("AUTH_CLIENT_ID"),
                client_secret: config.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            })
            .expect(201);
        await request(app.getHttpServer())
            .post("/api/tenant")
            .set("Authorization", `Bearer ${token.body.access_token}`)
            .send({ id: tenant, name: tenant })
            .expect(201);
    });

    afterAll(async () => {
        await app?.close();
    });

    test.each([
        ["credential", "invalid_credential_request"],
        ["deferred_credential", "invalid_credential_request"],
        ["notification", "invalid_notification_request"],
    ] as const)("POST /vci/%s answers %s", async (endpoint, error) => {
        const response = await request(app.getHttpServer())
            .post(`/issuers/${tenant}/vci/${endpoint}`)
            .set("Content-Type", "application/json")
            .set("Authorization", "DPoP some-access-token")
            .send(truncated)
            .expect(400);
        expect(response.body.error).toBe(error);
        expect(response.body.error_description).toMatch(/JSON/);
        expect(response.body).not.toHaveProperty("message");
    });

    // The middleware matches the paths itself, before routing: this fails
    // when a route moves and the paths above no longer name an endpoint.
    test.each(["credential", "deferred_credential", "notification"])(
        "POST /vci/%s is a route of the controller",
        async (endpoint) => {
            const response = await request(app.getHttpServer())
                .post(`/issuers/${tenant}/vci/${endpoint}`)
                .send({});
            // A 404 of the endpoint itself (no issuance configuration) is fine.
            expect(String(response.body.message)).not.toMatch(/^Cannot POST/);
        },
    );

    test("other routes keep the generic body", async () => {
        const response = await request(app.getHttpServer())
            .post("/api/tenant")
            .set("Content-Type", "application/json")
            .send(truncated)
            .expect(400);
        expect(response.body.error).toBe("Bad Request");
        expect(response.body.error_description).toBeUndefined();
    });
});
