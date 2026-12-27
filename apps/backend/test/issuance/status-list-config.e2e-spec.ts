import { rmSync } from "node:fs";
import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { decodeJwt } from "jose";
import request from "supertest";
import { App } from "supertest/types";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { createAppValidationPipe } from "../../src/shared/common/zod/zod-schema.util.js";
import { getToken } from "../utils.js";

describe("Status list configuration", () => {
    let app: INestApplication<App>;
    let authToken: string;

    const get = () =>
        request(app.getHttpServer())
            .get("/status-list-config")
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
    const put = (body: Record<string, unknown>) =>
        request(app.getHttpServer())
            .put("/status-list-config")
            .set("Authorization", `Bearer ${authToken}`)
            .send(body)
            .expect(200);
    const reset = () =>
        request(app.getHttpServer())
            .delete("/status-list-config")
            .set("Authorization", `Bearer ${authToken}`)
            .expect(204);

    beforeAll(async () => {
        rmSync("../../tmp/service.db", { force: true });
        const moduleFixture = await Test.createTestingModule({
            imports: [AppModule],
        }).compile();
        app = moduleFixture.createNestApplication();
        app.useGlobalPipes(createAppValidationPipe());
        const configService = app.get(ConfigService);
        configService.set("CONFIG_IMPORT_MODE", "disabled");
        await app.init();
        authToken = await getToken(
            app,
            configService.getOrThrow<string>("AUTH_CLIENT_ID"),
            configService.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            "status-list-config-e2e",
        );
    });

    afterAll(async () => {
        await app?.close();
    });

    test("replaces the stored settings on update", async () => {
        await put({ ttl: 900, immediateUpdate: true });
        await put({ capacity: 1000 });

        expect((await get()).body).toEqual({ capacity: 1000 });
    });

    test("disabled aggregation only stops advertising the endpoint, which still answers", async () => {
        const paths = "/issuers/status-list-config-e2e/status-management";
        const createList = async (): Promise<string> => {
            const { body } = await request(app.getHttpServer())
                .post("/status-lists")
                .set("Authorization", `Bearer ${authToken}`)
                .send({ capacity: 1000 })
                .expect(201);
            return body.id;
        };
        const signedList = async (id: string) => {
            const { text } = await request(app.getHttpServer())
                .get(`${paths}/status-list/${id}`)
                .expect(200);
            return decodeJwt(text).status_list;
        };

        await request(app.getHttpServer())
            .post("/key-chain")
            .set("Authorization", `Bearer ${authToken}`)
            .send({ usageType: "statusList", type: "standalone" })
            .expect(201);
        await put({ enableAggregation: true });
        const advertised = await createList();
        expect(await signedList(advertised)).toHaveProperty(
            "aggregation_uri",
            expect.stringContaining(`${paths}/status-list-aggregation`),
        );
        await put({ enableAggregation: false });
        const unadvertised = await createList();
        expect(await signedList(unadvertised)).not.toHaveProperty(
            "aggregation_uri",
        );

        const { body } = await request(app.getHttpServer())
            .get(`${paths}/status-list-aggregation`)
            .expect(200);
        expect(body.status_lists).toHaveLength(2);
        for (const id of [advertised, unadvertised]) {
            expect(body.status_lists).toContainEqual(
                expect.stringContaining(`${paths}/status-list/${id}`),
            );
        }
    });

    test("removes the stored settings on reset", async () => {
        await put({ ttl: 900, bits: 2, enableAggregation: false });

        await reset();

        // The controller answers null, which Nest sends as an empty body.
        const response = await get();
        expect(response.text).toBe("");
    });
});
