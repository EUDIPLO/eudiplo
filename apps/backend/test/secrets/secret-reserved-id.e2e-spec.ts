import "reflect-metadata";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import type { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Role } from "../../src/auth/roles/role.enum.js";
import { TenantSecretEntity } from "../../src/platform/secrets/tenant-secrets/entities/tenant-secret.entity.js";
import { documentsBundle } from "../shared/config-bundle.js";

// test/utils.ts and the app are imported in beforeAll, after the environment
// points at this suite's own data folder.
type Utils = typeof import("../utils.js");

const WEBHOOK = "WebhookEndpoint:auth.config.value";
const REASON = '"create" is reserved and cannot be the ID of a secret';

/** Every string anywhere in `value`. */
const strings = (value: unknown): string[] =>
    typeof value === "string"
        ? [value]
        : value && typeof value === "object"
          ? Object.values(value).flatMap(strings)
          : [];
const mentionsReason = (value: unknown) =>
    strings(value).some((text) => text.includes(REASON));

/**
 * The Web Client opens /secrets/create as the create form, so no write path
 * accepts a secret with the ID `create`. A row a development build stored
 * with that ID stays readable, replaceable and deletable.
 */
describe("Secret ID create is reserved", () => {
    let app: INestApplication<App>;
    let token: string;
    let folder: string;
    const tenant = "secret-reserved";
    const environment = ["FOLDER", "CONFIG_FOLDER", "CONFIG_IMPORT_MODE"];
    const original = environment.map((name) => process.env[name]);

    const api = () => {
        const agent = request(app.getHttpServer());
        const auth = <T extends request.Test>(test: T) =>
            test.set("Authorization", `Bearer ${token}`);
        return {
            get: (path: string) => auth(agent.get(path)),
            post: (path: string, body: object) =>
                auth(agent.post(path)).send(body),
            put: (path: string, body: object) =>
                auth(agent.put(path)).send(body),
            delete: (path: string) => auth(agent.delete(path)),
        };
    };
    const spec = (id: string) => ({
        id,
        uses: [WEBHOOK],
        allowAnyDestination: true,
        source: { type: "stored", value: "reserved-id-value" },
    });
    const secretDocument = (id: string) => ({
        $schema: schemaUrl("Secret"),
        metadata: { generation: 1 },
        spec: spec(id),
    });
    const write = (path: string, document: unknown) => {
        mkdirSync(join(path, ".."), { recursive: true });
        writeFileSync(path, JSON.stringify(document));
    };

    beforeAll(async () => {
        folder = mkdtempSync(join(tmpdir(), "eudiplo-secret-reserved-"));
        process.env.FOLDER = folder;
        process.env.CONFIG_FOLDER = join(folder, "config");
        process.env.CONFIG_IMPORT_MODE = "disabled";

        const utils: Utils = await import("../utils.js");
        const { AppModule } = await import("../../src/app.module.js");
        const { AllExceptionsFilter } = await import(
            "../../src/all-exceptions.filter.js"
        );
        const { configureBodyParsers } = await import(
            "../../src/main.helpers.js"
        );
        const { createAppValidationPipe } = await import(
            "../../src/shared/common/zod/zod-schema.util.js"
        );
        const moduleFixture = await Test.createTestingModule({
            imports: [AppModule],
        }).compile();
        const nest =
            moduleFixture.createNestApplication<NestExpressApplication>();
        configureBodyParsers(nest);
        nest.useGlobalPipes(createAppValidationPipe());
        nest.useGlobalFilters(new AllExceptionsFilter());
        await nest.init();
        app = nest;
        const config = app.get(ConfigService);
        token = await utils.getToken(
            app,
            config.getOrThrow<string>("AUTH_CLIENT_ID"),
            config.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            tenant,
            [Role.TenantAdmin],
        );
    }, 60_000);

    afterAll(async () => {
        await app?.close();
        environment.forEach((name, index) => {
            if (original[index] === undefined) delete process.env[name];
            else process.env[name] = original[index];
        });
        rmSync(folder, { recursive: true, force: true });
    });

    test("the API refuses to create it, with the reason", async () => {
        const refused = await api().post("/secrets", spec("create"));
        expect(refused.status).toBe(400);
        expect(mentionsReason(refused.body), JSON.stringify(refused.body)).toBe(
            true,
        );
        await api().get("/secrets/create").expect(404);
        // An ID that only contains the word is fine.
        await api().post("/secrets", spec("create-crm")).expect(201);
    });

    test("a bundle plan blocks it, and an import does not apply it", async () => {
        const bundle = documentsBundle(tenant, [
            {
                kind: "Secret",
                id: "create",
                path: "secrets/create.json",
                spec: spec("create"),
            },
        ]);
        const plan = await api()
            .post("/config-bundles/plan?mode=upsert", bundle)
            .expect(201);
        expect(plan.body.applicable).toBe(false);
        // The published file schema and the backend's schema both refuse it,
        // each with the reason.
        expect(plan.body.issues).toEqual([
            expect.objectContaining({
                code: "CONFIG_SCHEMA_VALIDATION_FAILED",
                path: "/spec/id",
                resource: { kind: "Secret", id: "create" },
                message: expect.stringContaining(REASON),
            }),
            expect.objectContaining({
                code: "CURRENT_SCHEMA_VALIDATION_FAILED",
                path: "/spec/id",
                resource: { kind: "Secret", id: "create" },
                message: expect.stringContaining(REASON),
            }),
        ]);

        // Even with a fingerprint, apply plans again and refuses.
        const applied = await api().post(
            `/config-bundles/import?mode=upsert&planFingerprint=${plan.body.planFingerprint}`,
            bundle,
        );
        expect(applied.status).toBe(400);
        expect(mentionsReason(applied.body), JSON.stringify(applied.body)).toBe(
            true,
        );
        await api().get("/secrets/create").expect(404);
    });

    test("a tenant folder with it does not import", async () => {
        const tenantRoot = join(folder, "config", tenant);
        write(
            join(tenantRoot, "secrets", "create.json"),
            secretDocument("create"),
        );
        const { ConfigFolderBundleService } = await import(
            "../../src/platform/config-portability/config-folder-bundle.service.js"
        );
        const refused = await app
            .get(ConfigFolderBundleService)
            .applyTenantFolder(tenant, "upsert")
            .then(
                () => undefined,
                (error: { getResponse?: () => unknown }) =>
                    error.getResponse?.() ?? error,
            );
        expect(mentionsReason(refused), JSON.stringify(refused)).toBe(true);
        await api().get("/secrets/create").expect(404);
        rmSync(join(tenantRoot, "secrets"), { recursive: true, force: true });
    });

    test("a row a development build stored with it stays readable, replaceable and deletable", async () => {
        const now = new Date();
        await app
            .get(DataSource)
            .getRepository(TenantSecretEntity)
            .insert({
                id: "create",
                tenantId: tenant,
                description: null,
                source: { type: "env", name: "EUDIPLO_SECRET_RESERVED__X" },
                uses: [WEBHOOK],
                destinations: null,
                allowAnyDestination: true,
                valueUpdatedAt: null,
                revision: 0,
                createdAt: now,
                updatedAt: now,
            });

        const one = await api().get("/secrets/create").expect(200);
        expect(one.body.id).toBe("create");
        const all = await api().get("/secrets").expect(200);
        expect(all.body.map((secret: { id: string }) => secret.id)).toContain(
            "create",
        );
        // It can still be replaced: the ID comes from the path.
        const { id: _id, ...replacement } = spec("create");
        await api().put("/secrets/create", replacement).expect(200);
        await api().delete("/secrets/create").expect(204);
        await api().get("/secrets/create").expect(404);
    });
});
