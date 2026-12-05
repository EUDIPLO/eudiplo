import "reflect-metadata";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

// test/utils.ts and the app are imported in beforeAll, after the environment
// is set: the suite keeps its database in a folder of its own and needs no
// port.
type Utils = typeof import("../utils.js");

const WEBHOOK = "WebhookEndpoint:auth.config.value";
const PROVIDER = "AttributeProvider:auth.config.value";
const VALUE = "e2e-secret-value-4711";

describe("Secrets of a tenant (/api/secrets)", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let folder: string;
    let utils: Utils;
    const environment = ["FOLDER", "CONFIG_FOLDER", "CONFIG_IMPORT_MODE"];
    const original = environment.map((name) => process.env[name]);

    const api = (token = authToken) => {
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
    const stored = (id: string, extra: object = {}) => ({
        id,
        source: { type: "stored", value: VALUE },
        uses: [WEBHOOK],
        ...extra,
    });

    beforeAll(async () => {
        folder = mkdtempSync(join(tmpdir(), "eudiplo-tenant-secrets-"));
        writeFileSync(
            join(folder, "secret-policy.json"),
            JSON.stringify({ tenants: { root: { env: ["E2E_ROOT_*"] } } }),
        );
        process.env.FOLDER = folder;
        process.env.CONFIG_FOLDER = folder;
        process.env.CONFIG_IMPORT_MODE = "disabled";

        utils = await import("../utils.js");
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
        authToken = await utils.getToken(
            app,
            config.getOrThrow<string>("AUTH_CLIENT_ID"),
            config.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            "root",
            [Role.Secrets],
        );
    });

    afterAll(async () => {
        await app?.close();
        environment.forEach((name, index) => {
            if (original[index] === undefined) delete process.env[name];
            else process.env[name] = original[index];
        });
        rmSync(folder, { recursive: true, force: true });
    });

    test("stores a value encrypted and never returns it", async () => {
        const created = await api()
            .post("/secrets", stored("crm", { description: "CRM key" }))
            .expect(201);

        expect(created.body).toMatchObject({
            id: "crm",
            description: "CRM key",
            source: { type: "stored" },
            uses: [WEBHOOK],
            destinations: null,
        });
        expect(created.body.valueUpdatedAt).toEqual(expect.any(String));
        expect(created.body).not.toHaveProperty("value");
        expect(created.body).not.toHaveProperty("tenantId");

        const one = await api().get("/secrets/crm").expect(200);
        const all = await api().get("/secrets").expect(200);
        for (const body of [created.body, one.body, all.body])
            expect(JSON.stringify(body)).not.toContain(VALUE);
        expect(all.body.map((secret: { id: string }) => secret.id)).toContain(
            "crm",
        );

        // The column holds ciphertext, and the entity reads the value back.
        const dataSource = app.get(DataSource);
        const [row] = await dataSource
            .createQueryBuilder()
            .select("secret.value", "value")
            .from("tenant_secret_entity", "secret")
            .where("secret.id = :id", { id: "crm" })
            .getRawMany();
        expect(row.value).toEqual(expect.any(String));
        expect(row.value).not.toContain(VALUE);
        const entity = await dataSource
            .getRepository(TenantSecretEntity)
            .findOne({
                where: { id: "crm", tenantId: "root" },
                select: { id: true, tenantId: true, value: true },
            });
        expect(entity?.value).toBe(VALUE);
    });

    test("does not write the value to the audit log", async () => {
        await api().post("/secrets", stored("audited")).expect(201);
        await api()
            .put("/secrets/audited", stored("audited", { id: undefined }))
            .expect(200);

        const rows = await app
            .get(DataSource)
            .createQueryBuilder()
            .select("*")
            .from("tenant_action_log", "log")
            .getRawMany();
        const text = JSON.stringify(rows);
        expect(text).toContain("secret_created");
        expect(text).toContain("secret_updated");
        expect(text).not.toContain(VALUE);
    });

    test("refuses a second secret with the same ID", async () => {
        await api().post("/secrets", stored("twice")).expect(201);
        await api().post("/secrets", stored("twice")).expect(409);
    });

    test("validates the request and names the field", async () => {
        const vault = (source: object) =>
            stored("vault", {
                source: {
                    type: "vault",
                    mount: "kv",
                    path: "eudiplo/root/crm",
                    key: "token",
                    ...source,
                },
            });
        const invalid: [string, object][] = [
            ["id", stored("Upper-Case")],
            ["id", stored("with:colon")],
            ["uses", stored("no-uses", { uses: [] })],
            ["uses", stored("unknown", { uses: ["PresentationConfig:name"] })],
            [
                "source.value",
                stored("no-value", { source: { type: "stored" } }),
            ],
            [
                "source.name",
                stored("env", { source: { type: "env", name: "lower" } }),
            ],
            ["source.mount", vault({ mount: "kv/eudiplo/root" })],
            ["source.path", vault({ path: "eudiplo/root//crm" })],
            [
                "destinations",
                stored("path", { destinations: ["https://crm.example/hooks"] }),
            ],
        ];
        for (const [field, body] of invalid) {
            const response = await api().post("/secrets", body);
            expect(response.status, JSON.stringify(body)).toBe(400);
            // A schema issue names the field in its path, a refusal of the
            // service in its message.
            const named = [
                ...(response.body.errors ?? []).map(
                    (issue: { path: string[] }) => issue.path.join("."),
                ),
                String(response.body.message),
            ];
            expect(
                named.some((text) => text.startsWith(field)),
                JSON.stringify(body),
            ).toBe(true);
            expect(JSON.stringify(response.body)).not.toContain(VALUE);
        }
        await api()
            .post("/secrets", stored("extra", { value: VALUE }))
            .expect(400);
    });

    test("keeps a stored value only while it goes nowhere new", async () => {
        await api()
            .post(
                "/secrets",
                stored("bound", { destinations: ["https://crm.example"] }),
            )
            .expect(201);
        const keep = (extra: object) => ({
            source: { type: "stored" },
            uses: [WEBHOOK],
            destinations: ["https://crm.example"],
            ...extra,
        });

        await api()
            .put("/secrets/bound", keep({ description: "same reach" }))
            .expect(200);
        for (const widened of [
            keep({ uses: [WEBHOOK, PROVIDER] }),
            keep({
                destinations: ["https://crm.example", "https://x.example"],
            }),
            keep({ destinations: null }),
        ]) {
            const response = await api().put("/secrets/bound", widened);
            expect(response.status, JSON.stringify(widened)).toBe(400);
            expect(response.body.message).toContain("send the value again");
        }
        const after = await api().get("/secrets/bound").expect(200);
        expect(after.body).toMatchObject({
            description: "same reach",
            uses: [WEBHOOK],
            destinations: ["https://crm.example"],
        });

        await api()
            .put("/secrets/bound", {
                source: { type: "stored", value: VALUE },
                uses: [WEBHOOK, PROVIDER],
            })
            .expect(200);
    });

    test("reads a source only under the operator's secret policy", async () => {
        const env = (id: string, name: string) => ({
            id,
            source: { type: "env", name },
            uses: [WEBHOOK],
        });

        const granted = await api()
            .post("/secrets", env("from-env", "E2E_ROOT_SHOP_TOKEN"))
            .expect(201);
        expect(granted.body).toMatchObject({
            source: { type: "env", name: "E2E_ROOT_SHOP_TOKEN" },
            valueUpdatedAt: null,
        });

        const other = await api().post(
            "/secrets",
            env("other", "E2E_OTHER_TOKEN"),
        );
        expect(other.status).toBe(400);
        expect(other.body.message).toContain("no grant of tenant 'root'");

        // No Vault source is configured on this instance.
        const vaulted = await api().post("/secrets", {
            id: "vaulted",
            source: {
                type: "vault",
                mount: "kv",
                path: "eudiplo/root/crm",
                key: "token",
            },
            uses: [WEBHOOK],
        });
        expect(vaulted.status).toBe(400);
        expect(vaulted.body.message).toContain(
            "the source 'vault' is not configured",
        );
    });

    test("replaces, keeps and removes the stored value", async () => {
        const dataSource = app.get(DataSource);
        const column = async () => {
            const [row] = await dataSource
                .createQueryBuilder()
                .select("secret.value", "value")
                .from("tenant_secret_entity", "secret")
                .where("secret.id = :id", { id: "rotated" })
                .getRawMany();
            const entity = await dataSource
                .getRepository(TenantSecretEntity)
                .findOne({
                    where: { id: "rotated", tenantId: "root" },
                    select: { id: true, tenantId: true, value: true },
                });
            return { raw: row.value as string | null, value: entity?.value };
        };
        await api().post("/secrets", stored("rotated")).expect(201);

        const replaced = await api()
            .put("/secrets/rotated", {
                source: { type: "stored", value: "second-e2e-value" },
                uses: [WEBHOOK],
            })
            .expect(200);
        expect(JSON.stringify(replaced.body)).not.toContain("second-e2e-value");
        expect(replaced.body).not.toHaveProperty("value");
        let stored2 = await column();
        expect(stored2.raw).not.toContain("second-e2e-value");
        expect(stored2.value).toBe("second-e2e-value");

        await api()
            .put("/secrets/rotated", {
                source: { type: "stored" },
                uses: [WEBHOOK],
                description: "kept",
            })
            .expect(200);
        expect((await column()).value).toBe("second-e2e-value");

        const moved = await api()
            .put("/secrets/rotated", {
                source: { type: "env", name: "E2E_ROOT_SHOP_TOKEN" },
                uses: [WEBHOOK],
            })
            .expect(200);
        expect(moved.body.valueUpdatedAt).toBeNull();
        stored2 = await column();
        expect(stored2.raw).toBeNull();

        await api()
            .put("/secrets/unknown", stored("unknown", { id: undefined }))
            .expect(404);
    });

    test("deletes a secret", async () => {
        await api().post("/secrets", stored("gone")).expect(201);
        await api().delete("/secrets/gone").expect(204);
        await api().get("/secrets/gone").expect(404);
        await api().delete("/secrets/gone").expect(404);
    });

    test("needs secrets:manage, which tenant:admin includes", async () => {
        const config = app.get(ConfigService);
        const adminToken = await utils.getToken(
            app,
            config.getOrThrow<string>("AUTH_CLIENT_ID"),
            config.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            "secrets-acme",
            [Role.TenantAdmin],
        );
        const others = await utils.clientToken(app, adminToken, "no-secrets", [
            Role.Issuances,
            Role.Presentations,
            Role.KeysExport,
            Role.Clients,
            Role.AuditRead,
        ]);
        const manager = await utils.clientToken(
            app,
            adminToken,
            "secret-manager",
            [Role.Secrets],
        );

        await api(others).get("/secrets").expect(403);
        await api(others).post("/secrets", stored("denied")).expect(403);
        await api(others).put("/secrets/crm", stored("crm")).expect(403);
        await api(others).delete("/secrets/crm").expect(403);

        await api(manager).post("/secrets", stored("mine")).expect(201);
        await api(adminToken).get("/secrets/mine").expect(200);

        // Another tenant sees and changes none of it.
        await api().post("/secrets", stored("only-root")).expect(201);
        await api(adminToken).get("/secrets/only-root").expect(404);
        await api(adminToken)
            .put("/secrets/only-root", stored("only-root", { id: undefined }))
            .expect(404);
        await api(adminToken).delete("/secrets/only-root").expect(404);
        await api().get("/secrets/only-root").expect(200);
        await api().get("/secrets/mine").expect(404);
        const list = await api(adminToken).get("/secrets").expect(200);
        expect(list.body.map((secret: { id: string }) => secret.id)).toEqual([
            "mine",
        ]);
    });
});
