import { createHash } from "node:crypto";
import "reflect-metadata";
import { mkdtempSync, rmSync } from "node:fs";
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
            patch: (path: string, body: object) =>
                auth(agent.patch(path)).send(body),
            delete: (path: string) => auth(agent.delete(path)),
        };
    };
    /** A stored secret for any destination, unless `extra` lists origins. */
    const stored = (
        id: string,
        extra: { destinations?: unknown; [key: string]: unknown } = {},
    ) => ({
        id,
        source: { type: "stored", value: VALUE },
        uses: [WEBHOOK],
        ...(extra.destinations ? {} : { allowAnyDestination: true }),
        ...extra,
    });

    beforeAll(async () => {
        folder = mkdtempSync(join(tmpdir(), "eudiplo-tenant-secrets-"));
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

    test("validates the body of an update and leaves the secret as it was", async () => {
        await api().post("/secrets", stored("checked-update")).expect(201);
        const before = await api().get("/secrets/checked-update").expect(200);
        const valid = {
            source: { type: "stored", value: VALUE },
            uses: [WEBHOOK],
            allowAnyDestination: true,
        };
        const invalid: [string, object][] = [
            ["uses", { ...valid, uses: [] }],
            [
                "destinations",
                { ...valid, allowAnyDestination: undefined, destinations: [] },
            ],
            // The schema is strict: an unknown member is refused, not dropped.
            ["unknown", { ...valid, unknown: true }],
        ];
        for (const [field, body] of invalid) {
            const response = await api().put("/secrets/checked-update", body);
            expect(response.status, JSON.stringify(body)).toBe(400);
            // An issue names the field in its path, or in its message for
            // an unknown member, which has no path of its own.
            const named = (response.body.errors ?? []).flatMap(
                (issue: { path: string[]; message: string }) => [
                    issue.path.join("."),
                    issue.message,
                ],
            );
            expect(
                named.some(
                    (text: string) =>
                        text.startsWith(field) || text.includes(`"${field}"`),
                ),
                JSON.stringify(response.body),
            ).toBe(true);
            expect(JSON.stringify(response.body)).not.toContain(VALUE);
        }
        const after = await api().get("/secrets/checked-update").expect(200);
        expect(after.body).toEqual(before.body);
    });

    test("needs destinations or the explicit choice of any destination", async () => {
        const base = {
            source: { type: "stored", value: VALUE },
            uses: [WEBHOOK],
        };
        const neither = await api().post("/secrets", {
            id: "nowhere",
            ...base,
        });
        expect(neither.status).toBe(400);
        expect(neither.body.message).toMatch(/^destinations: /);
        const both = await api().post("/secrets", {
            id: "both",
            ...base,
            destinations: ["https://crm.example"],
            allowAnyDestination: true,
        });
        expect(both.status).toBe(400);
        expect(both.body.message).toMatch(/^allowAnyDestination: /);

        const limited = await api()
            .post("/secrets", {
                id: "limited",
                ...base,
                destinations: ["https://crm.example"],
            })
            .expect(201);
        expect(limited.body.allowAnyDestination).toBe(false);
        const any = await api()
            .post("/secrets", {
                id: "anywhere",
                ...base,
                allowAnyDestination: true,
            })
            .expect(201);
        expect(any.body.allowAnyDestination).toBe(true);
        expect(
            (await api().get("/secrets/anywhere").expect(200)).body,
        ).toMatchObject({ allowAnyDestination: true, destinations: null });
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
            keep({ destinations: undefined, allowAnyDestination: true }),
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
                allowAnyDestination: true,
            })
            .expect(200);
    });

    test("reads only a source of the tenant's own", async () => {
        const env = (id: string, name: string) => ({
            id,
            source: { type: "env", name },
            uses: [WEBHOOK],
            allowAnyDestination: true,
        });

        const own = await api()
            .post("/secrets", env("from-env", "EUDIPLO_ROOT__SHOP_TOKEN"))
            .expect(201);
        expect(own.body).toMatchObject({
            source: { type: "env", name: "EUDIPLO_ROOT__SHOP_TOKEN" },
            valueUpdatedAt: null,
        });

        const other = await api().post(
            "/secrets",
            env("other", "EUDIPLO_OTHER__SHOP_TOKEN"),
        );
        expect(other.status).toBe(400);
        expect(other.body.message).toContain(
            "it is no reference of tenant 'root' itself; name a variable starting with EUDIPLO_ROOT__",
        );

        // The tenant's keys are kept to the private keys of key chains.
        const key = await api().post(
            "/secrets",
            env("key", "EUDIPLO_ROOT__KEY_SIGNING"),
        );
        expect(key.status).toBe(400);
        expect(key.body.message).toContain("private keys of key chains");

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
            allowAnyDestination: true,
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
                allowAnyDestination: true,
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
                allowAnyDestination: true,
                description: "kept",
            })
            .expect(200);
        expect((await column()).value).toBe("second-e2e-value");

        const moved = await api()
            .put("/secrets/rotated", {
                source: { type: "env", name: "EUDIPLO_ROOT__SHOP_TOKEN" },
                uses: [WEBHOOK],
                allowAnyDestination: true,
            })
            .expect(200);
        expect(moved.body.valueUpdatedAt).toBeNull();
        stored2 = await column();
        expect(stored2.raw).toBeNull();

        await api()
            .put("/secrets/unknown", stored("unknown", { id: undefined }))
            .expect(404);
    });

    test("a webhook endpoint and an attribute provider name a secret by its ID", async () => {
        await api()
            .post(
                "/secrets",
                stored("hook-key", {
                    uses: [WEBHOOK],
                    destinations: ["https://hooks.example"],
                }),
            )
            .expect(201);
        const endpoint = (id: string, url: string, secretRef = "hook-key") => ({
            id,
            name: id,
            url,
            auth: {
                type: "apiKey",
                config: { headerName: "x-api-key", value: { secretRef } },
            },
        });

        const created = await api()
            .post(
                "/issuer/webhook-endpoints",
                endpoint("named", "https://hooks.example/a"),
            )
            .expect(201);
        expect(created.body.auth.config.value).toEqual({
            secretRef: "hook-key",
        });
        const read = await api()
            .get("/issuer/webhook-endpoints/named")
            .expect(200);
        expect(read.body.auth.config.value).toEqual({ secretRef: "hook-key" });

        // A secretRef is an ID and nothing else.
        for (const value of [
            { secretRef: "Not An ID" },
            { secretRef: "hook-key", value: "x" },
            {},
        ]) {
            const response = await api().post("/issuer/webhook-endpoints", {
                ...endpoint("malformed", "https://hooks.example/a"),
                auth: {
                    type: "apiKey",
                    config: { headerName: "x-api-key", value },
                },
            });
            expect(response.status, JSON.stringify(value)).toBe(400);
        }
        await api().get("/issuer/webhook-endpoints/malformed").expect(404);

        // Not for another address, another field, or a secret that is none.
        for (const [path, body, reason] of [
            [
                "/issuer/webhook-endpoints",
                endpoint("elsewhere", "https://other.example/a"),
                "it may be sent only to https://hooks.example",
            ],
            [
                "/issuer/attribute-providers",
                endpoint("provider", "https://hooks.example/claims"),
                "its uses do not list AttributeProvider:auth.config.value",
            ],
            [
                "/issuer/webhook-endpoints",
                endpoint("unknown", "https://hooks.example/a", "nope"),
                "the tenant has no secret 'nope'",
            ],
        ] as const) {
            const response = await api().post(path, body);
            expect(response.status, reason).toBe(400);
            expect(response.body.message).toContain(reason);
        }
        const moved = await api().patch("/issuer/webhook-endpoints/named", {
            url: "https://other.example/a",
        });
        expect(moved.status).toBe(400);
        expect(moved.body.message).toContain("it may be sent only to");

        // The secret says what names it.
        const used = await api().get("/secrets/hook-key").expect(200);
        expect(used.body.usedBy).toEqual([
            {
                kind: "WebhookEndpoint",
                id: "named",
                description: "webhook endpoint 'named'",
            },
        ]);
        const list = await api().get("/secrets").expect(200);
        expect(list.body[0]).not.toHaveProperty("usedBy");

        // A secret in use is not deleted.
        const refused = await api().delete("/secrets/hook-key");
        expect(refused.status).toBe(409);
        expect(refused.body.message).toContain("webhook endpoint 'named'");
        await api().delete("/issuer/webhook-endpoints/named").expect(204);
        await api().delete("/secrets/hook-key").expect(204);
    });

    test("the upstream client secret of the issuance configuration names a secret", async () => {
        const FIELD =
            "IssuanceConfig:authorizationServers.*.upstream.clientSecret";
        await api()
            .post(
                "/secrets",
                stored("idp-secret", {
                    uses: [FIELD],
                    destinations: ["https://idp.example"],
                }),
            )
            .expect(201);
        const config = (issuer: string, secretRef = "idp-secret") => ({
            authorizationServers: [
                {
                    id: "chained-auth",
                    type: "chained",
                    enabled: true,
                    upstream: {
                        issuer,
                        clientId: "eudiplo",
                        clientSecret: { secretRef },
                    },
                },
            ],
        });

        // Only for the issuer the secret lists, and only a secret that exists.
        const elsewhere = await api().post(
            "/issuer/config",
            config("https://other.example"),
        );
        expect(elsewhere.status).toBe(400);
        expect(elsewhere.body.message).toContain(
            "authorizationServers[0].upstream.clientSecret: secret 'idp-secret' is refused: it may be sent only to https://idp.example",
        );
        const unknown = await api().post(
            "/issuer/config",
            config("https://idp.example", "nope"),
        );
        expect(unknown.status).toBe(400);
        expect(unknown.body.message).toContain(
            "the tenant has no secret 'nope'",
        );
        // A secret for another field is no upstream client secret.
        await api().post("/secrets", stored("hook-only")).expect(201);
        const otherField = await api().post(
            "/issuer/config",
            config("https://idp.example", "hook-only"),
        );
        expect(otherField.status).toBe(400);
        expect(otherField.body.message).toContain(
            `its uses do not list ${FIELD}`,
        );

        const saved = await api().post(
            "/issuer/config",
            config("https://idp.example"),
        );
        expect(saved.status, JSON.stringify(saved.body)).toBe(201);
        expect(
            saved.body.authorizationServers[0].upstream.clientSecret,
        ).toEqual({ secretRef: "idp-secret" });
        const read = await api().get("/issuer/config").expect(200);
        expect(read.body.authorizationServers[0].upstream.clientSecret).toEqual(
            { secretRef: "idp-secret" },
        );

        const used = await api().get("/secrets/idp-secret").expect(200);
        expect(used.body.usedBy).toEqual([
            {
                kind: "IssuanceConfig",
                id: "chained-auth",
                description:
                    "authorization server 'chained-auth' of the issuance configuration",
            },
        ]);
        await api().delete("/secrets/idp-secret").expect(409);
        await api()
            .post("/issuer/config", {
                authorizationServers: [{ id: "issuer", type: "built-in" }],
            })
            .expect(201);
        await api().delete("/secrets/idp-secret").expect(204);
    });

    test("an export keeps the ID of a named secret, and a plan reports a secret the tenant lacks", async () => {
        const config = app.get(ConfigService);
        const admin = await utils.getToken(
            app,
            config.getOrThrow<string>("AUTH_CLIENT_ID"),
            config.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            "secrets-export",
            [Role.TenantAdmin],
        );
        const UPSTREAM =
            "IssuanceConfig:authorizationServers.*.upstream.clientSecret";
        await api(admin)
            .post(
                "/secrets",
                stored("export-key", { uses: [PROVIDER, WEBHOOK, UPSTREAM] }),
            )
            .expect(201);
        await api(admin)
            .post("/issuer/webhook-endpoints", {
                id: "exported-hook",
                name: "Exported hook",
                url: "https://crm.example/hook",
                auth: {
                    type: "apiKey",
                    config: {
                        headerName: "x-api-key",
                        value: { secretRef: "export-key" },
                    },
                },
            })
            .expect(201);
        await api(admin)
            .post("/issuer/config", {
                authorizationServers: [
                    {
                        id: "chained-auth",
                        type: "chained",
                        enabled: true,
                        upstream: {
                            issuer: "https://idp.example",
                            clientId: "eudiplo",
                            clientSecret: { secretRef: "export-key" },
                        },
                    },
                ],
            })
            .expect(201);
        await api(admin)
            .post("/issuer/attribute-providers", {
                id: "exported",
                name: "Exported",
                url: "https://crm.example/claims",
                auth: {
                    type: "apiKey",
                    config: {
                        headerName: "x-api-key",
                        value: { secretRef: "export-key" },
                    },
                },
            })
            .expect(201);

        const bundle = (
            await api(admin).get("/config-bundles/export").expect(200)
        ).body;
        const document = bundle.documents.find(
            (entry: { $schema: string; spec: { id?: string } }) =>
                entry.$schema.includes("/AttributeProvider") &&
                entry.spec.id === "exported",
        );
        expect(document.$schema).toContain("/v3/");
        expect(document.spec.auth.config.value).toEqual({
            secretRef: "export-key",
        });
        expect(
            bundle.manifest.requirements.filter(
                (requirement: { resource: { id: string } }) =>
                    requirement.resource.id === "exported",
            ),
        ).toEqual([]);
        expect(JSON.stringify(bundle)).not.toContain(VALUE);
        // The same for the other two fields that name a secret.
        const hook = bundle.documents.find(
            (entry: { $schema: string; spec: { id?: string } }) =>
                entry.$schema.includes("/WebhookEndpoint") &&
                entry.spec.id === "exported-hook",
        );
        expect(hook.$schema).toContain("/v4/");
        expect(hook.spec.auth.config.value).toEqual({
            secretRef: "export-key",
        });
        const issuance = bundle.documents.find((entry: { $schema: string }) =>
            entry.$schema.includes("/IssuanceConfig"),
        );
        expect(issuance.$schema).toContain("/v12/");
        expect(
            issuance.spec.authorizationServers[0].upstream.clientSecret,
        ).toEqual({ secretRef: "export-key" });
        expect(
            bundle.manifest.requirements.filter(
                (requirement: { resource: { kind: string; id: string } }) =>
                    requirement.resource.id === "exported-hook" ||
                    requirement.resource.kind === "IssuanceConfig",
            ),
        ).toEqual([]);

        const plan = await api(admin)
            .post("/config-bundles/plan", bundle)
            .expect(201);
        for (const kind of ["WebhookEndpoint", "IssuanceConfig"])
            expect(
                plan.body.items.find(
                    (entry: { kind: string }) => entry.kind === kind,
                ).action,
                kind,
            ).toBe("unchanged");
        // The client of the tenant has its own requirement (its secret);
        // the attribute provider has none and is planned as it is stored.
        expect(
            plan.body.issues.filter(
                (issue: { resource?: { kind: string } }) =>
                    issue.resource?.kind === "AttributeProvider",
            ),
        ).toEqual([]);
        const item = plan.body.items.find(
            (entry: { kind: string; id: string }) =>
                entry.kind === "AttributeProvider" && entry.id === "exported",
        );
        expect(item.action).toBe("unchanged");

        // A plan blocks the tenant's own reference written into an outbound
        // field directly, before anything is applied.
        const raw = structuredClone(bundle);
        const rawHook = raw.documents.find(
            (entry: { spec: { id?: string } }) =>
                entry.spec.id === "exported-hook",
        );
        rawHook.spec.auth.config.value =
            "${env:EUDIPLO_SECRETS_EXPORT__HOOK_KEY}";
        // The document changed, so does its hash in the manifest.
        raw.manifest.resources.find(
            (entry: { kind: string; id: string }) =>
                entry.kind === "WebhookEndpoint" &&
                entry.id === "exported-hook",
        ).sha256 = createHash("sha256")
            .update(JSON.stringify(rawHook))
            .digest("hex");
        const rawPlan = await api(admin)
            .post("/config-bundles/plan", raw)
            .expect(201);
        const rawItem = rawPlan.body.items.find(
            (entry: { kind: string; id: string }) =>
                entry.kind === "WebhookEndpoint" &&
                entry.id === "exported-hook",
        );
        expect(rawItem.action).toBe("blocked");
        expect(rawItem.issues).toEqual([
            expect.objectContaining({
                code: "SECRET_REFERENCE_REFUSED",
                path: "/spec/auth/config/value",
                message: expect.stringContaining(
                    "only through a secret of the tenant",
                ),
            }),
        ]);
        expect(rawPlan.body.applicable).toBe(false);

        // The escaped form a file writes is read as the same reference.
        rawHook.spec.auth.config.value =
            "$" + "${env:EUDIPLO_SECRETS_EXPORT__HOOK_KEY}";
        raw.manifest.resources.find(
            (entry: { kind: string; id: string }) =>
                entry.kind === "WebhookEndpoint" &&
                entry.id === "exported-hook",
        ).sha256 = createHash("sha256")
            .update(JSON.stringify(rawHook))
            .digest("hex");
        const escapedPlan = await api(admin)
            .post("/config-bundles/plan", raw)
            .expect(201);
        expect(
            escapedPlan.body.items.find(
                (entry: { kind: string; id: string }) =>
                    entry.kind === "WebhookEndpoint" &&
                    entry.id === "exported-hook",
            ).issues,
        ).toEqual([
            expect.objectContaining({
                code: "SECRET_REFERENCE_REFUSED",
                path: "/spec/auth/config/value",
            }),
        ]);

        // The attribute provider keeps its secret from being deleted.
        const refused = await api(admin).delete("/secrets/export-key");
        expect(refused.status).toBe(409);
        expect(refused.body.message).toContain("attribute provider 'exported'");

        // Another tenant must define the secret before it imports the entry.
        const other = await utils.getToken(
            app,
            config.getOrThrow<string>("AUTH_CLIENT_ID"),
            config.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            "secrets-import",
            [Role.TenantAdmin],
        );
        // Its plan says so, before anything is applied.
        const planned = async () => {
            // Only the attribute provider: the rest of the export is the
            // first tenant's own (its client, its keys).
            const { body } = await api(other)
                .post("/config-bundles/plan", {
                    manifest: {
                        ...bundle.manifest,
                        resources: bundle.manifest.resources.filter(
                            (entry: { kind: string; id: string }) =>
                                entry.kind === "AttributeProvider" &&
                                entry.id === "exported",
                        ),
                        requirements: [],
                    },
                    documents: [document],
                    assets: [],
                })
                .expect(201);
            return {
                action: body.items.find(
                    (entry: { kind: string; id: string }) =>
                        entry.kind === "AttributeProvider" &&
                        entry.id === "exported",
                ).action,
                issues: body.issues.filter(
                    (issue: { code: string }) =>
                        issue.code === "NAMED_SECRET_REFUSED",
                ),
            };
        };
        expect(await planned()).toEqual({
            action: "blocked",
            issues: [
                expect.objectContaining({
                    severity: "error",
                    path: "/spec/auth/config/value",
                    message:
                        "the tenant has no secret 'export-key'. Define the secret in the tenant or in this bundle before you apply this document.",
                    resource: { kind: "AttributeProvider", id: "exported" },
                }),
            ],
        });
        // A secret that is not meant for the field is refused as well.
        await api(other)
            .post("/secrets", stored("export-key", { uses: [WEBHOOK] }))
            .expect(201);
        const wrongField = await planned();
        expect(wrongField.action).toBe("blocked");
        expect(wrongField.issues[0].message).toContain(
            "secret 'export-key' is refused",
        );
        await api(other).delete("/secrets/export-key").expect(204);
        // And one that may not be sent to the entry's address.
        await api(other)
            .post(
                "/secrets",
                stored("export-key", {
                    uses: [PROVIDER],
                    destinations: ["https://other.example"],
                }),
            )
            .expect(201);
        const wrongAddress = await planned();
        expect(wrongAddress.action).toBe("blocked");
        expect(wrongAddress.issues[0].message).toContain(
            "it may be sent only to https://other.example, not to https://crm.example",
        );
        await api(other).delete("/secrets/export-key").expect(204);

        const create = (token: string) =>
            api(token).post("/issuer/attribute-providers", document.spec);
        const missing = await create(other);
        expect(missing.status).toBe(400);
        expect(missing.body.message).toContain(
            "the tenant has no secret 'export-key'",
        );
        await api(other)
            .get("/issuer/attribute-providers/exported")
            .expect(404);
        await api(other)
            .post("/secrets", stored("export-key", { uses: [PROVIDER] }))
            .expect(201);
        expect(await planned()).toEqual({ action: "create", issues: [] });
        const imported = await create(other).expect(201);
        expect(imported.body.auth.config.value).toEqual({
            secretRef: "export-key",
        });
    });

    describe("a bundle carries secrets", () => {
        const UPSTREAM =
            "IssuanceConfig:authorizationServers.*.upstream.clientSecret";
        /** The variable the export names for the stored value. */
        const VARIABLE =
            "EUDIPLO_SECRETS_BUNDLE_A__SECRET_BUNDLE_KEY_SOURCE_VALUE";
        const tokenOf = (tenant: string) => {
            const config = app.get(ConfigService);
            return utils.getToken(
                app,
                config.getOrThrow<string>("AUTH_CLIENT_ID"),
                config.getOrThrow<string>("AUTH_CLIENT_SECRET"),
                tenant,
                [Role.TenantAdmin],
            );
        };
        /** The export of tenant secrets-bundle-a: a secret and a provider. */
        let exported: {
            manifest: { resources: any[]; requirements: any[] };
            documents: any[];
        };
        const of = (kind: string, id: string) =>
            exported.documents.find(
                (entry: { $schema: string; spec: { id?: string } }) =>
                    entry.$schema.includes(`/${kind}ConfigFile`) &&
                    entry.spec.id === id,
            );

        beforeAll(async () => {
            const source = await tokenOf("secrets-bundle-a");
            await api(source)
                .post(
                    "/secrets",
                    stored("bundle-key", {
                        uses: [PROVIDER],
                        destinations: ["https://crm.example"],
                    }),
                )
                .expect(201);
            await api(source)
                .post("/issuer/attribute-providers", {
                    id: "bundled",
                    name: "Bundled",
                    url: "https://crm.example/claims",
                    auth: {
                        type: "apiKey",
                        config: {
                            headerName: "x-api-key",
                            value: { secretRef: "bundle-key" },
                        },
                    },
                })
                .expect(201);
            exported = (
                await api(source).get("/config-bundles/export").expect(200)
            ).body;
        });

        interface BundleOptions {
            /** The stored value; left out, the document gives none. */
            value?: string;
            /** In place of a stored source with `value`. */
            source?: Record<string, unknown>;
            uses?: string[];
            /** Fields of the secret's spec to change. */
            patch?: Record<string, unknown>;
            /** Fields of the provider's spec to change. */
            providerPatch?: Record<string, unknown>;
            /** Whether the bundle has the secret document; default true. */
            secret?: boolean;
            /** Whether the bundle has the provider document; default true. */
            provider?: boolean;
            /**
             * Whether the documents ask to be managed by the bundle, so that
             * replace mode removes what a later bundle leaves out; default
             * true.
             */
            managed?: boolean;
        }
        /** The exported secret and provider, changed as `options` say. */
        const bundle = (options: BundleOptions = {}) => {
            const secret = of("Secret", "bundle-key");
            const managed = (document: { metadata: object }) =>
                options.managed === false
                    ? document
                    : {
                          ...document,
                          metadata: {
                              ...document.metadata,
                              ownership: "file-managed",
                          },
                      };
            const provider = of("AttributeProvider", "bundled");
            const documents = [
                ...(options.secret === false
                    ? []
                    : [
                          managed({
                              ...secret,
                              spec: {
                                  ...secret.spec,
                                  uses: options.uses ?? secret.spec.uses,
                                  ...options.patch,
                                  source: options.source ?? {
                                      type: "stored",
                                      ...(options.value === undefined
                                          ? {}
                                          : { value: options.value }),
                                  },
                              },
                          }),
                      ]),
                ...(options.provider === false
                    ? []
                    : [
                          managed({
                              ...provider,
                              spec: {
                                  ...provider.spec,
                                  ...options.providerPatch,
                              },
                          }),
                      ]),
            ];
            const kindOf = (document: { $schema: string }) =>
                document.$schema.includes("/Secret")
                    ? "Secret"
                    : "AttributeProvider";
            return {
                manifest: {
                    ...exported.manifest,
                    resources: documents.map((document) => ({
                        ...exported.manifest.resources.find(
                            (entry: { kind: string; id: string }) =>
                                entry.kind === kindOf(document) &&
                                entry.id === document.spec.id,
                        ),
                        // The documents are changed here.
                        sha256: createHash("sha256")
                            .update(JSON.stringify(document))
                            .digest("hex"),
                    })),
                    requirements: [],
                },
                documents,
                assets: [],
            };
        };
        /** The plan of `body` for the tenant of `token`, in short. */
        const plan = async (token: string, body: object, mode = "upsert") => {
            const response = await api(token).post(
                `/config-bundles/plan?mode=${mode}`,
                body,
            );
            expect(response.status, JSON.stringify(response.body)).toBe(201);
            return {
                fingerprint: response.body.planFingerprint as string,
                applicable: response.body.applicable as boolean,
                actions: Object.fromEntries(
                    response.body.items.map(
                        (item: { kind: string; action: string }) => [
                            item.kind,
                            item.action,
                        ],
                    ),
                ),
                codes: response.body.issues.map(
                    (issue: { code: string }) => issue.code,
                ),
                // Each issue with the resource and the field it is about.
                issues: response.body.issues.map(
                    (issue: {
                        code: string;
                        path: string;
                        resource: { kind: string };
                    }) => `${issue.code} ${issue.resource.kind} ${issue.path}`,
                ),
                messages: response.body.issues.map(
                    (issue: { message: string }) => issue.message,
                ),
            };
        };
        /** Applies `body` with the fingerprint of a plan made just before. */
        const apply = async (token: string, body: object, mode = "upsert") => {
            const planned = await plan(token, body, mode);
            expect(planned.applicable, planned.issues.join("; ")).toBe(true);
            const response = await api(token).post(
                `/config-bundles/import?mode=${mode}${mode === "replace" ? "&confirmReplace=true" : ""}&planFingerprint=${planned.fingerprint}`,
                body,
            );
            expect(response.status, JSON.stringify(response.body)).toBe(201);
        };

        test("exports a stored secret without the value, as a variable to set", () => {
            const secret = of("Secret", "bundle-key");
            expect(secret.$schema).toContain("/v2/");
            expect(secret.spec).toEqual({
                id: "bundle-key",
                description: null,
                uses: [PROVIDER],
                destinations: ["https://crm.example"],
                allowAnyDestination: false,
                source: { type: "stored", value: `\${env:${VARIABLE}}` },
            });
            expect(
                exported.manifest.requirements.filter(
                    (requirement: { resource: { kind: string } }) =>
                        requirement.resource.kind === "Secret",
                ),
            ).toEqual([
                expect.objectContaining({
                    code: "SECRET_REQUIRED",
                    path: "/spec/source/value",
                    placeholder: VARIABLE,
                }),
            ]);
            expect(JSON.stringify(exported)).not.toContain(VALUE);
        });

        test("exports an env or Vault source as written and allowAnyDestination, with nothing to set", async () => {
            const tenant = "secrets-bundle-sources";
            const token = await tokenOf(tenant);
            await api(token)
                .post("/secrets", {
                    id: "from-env",
                    source: {
                        type: "env",
                        name: "EUDIPLO_SECRETS_BUNDLE_SOURCES__CRM",
                    },
                    uses: [WEBHOOK],
                    destinations: ["https://crm.example"],
                })
                .expect(201);
            // No Vault source is configured on this instance, so the secret
            // is stored as one that was created where it is.
            const vault = {
                type: "vault",
                mount: "kv",
                path: "eudiplo/secrets-bundle-sources/crm",
                key: "token",
                version: 2,
            } as const;
            const now = new Date();
            await app
                .get(DataSource)
                .getRepository(TenantSecretEntity)
                .insert({
                    id: "from-vault",
                    tenantId: tenant,
                    description: null,
                    source: vault,
                    uses: [WEBHOOK],
                    destinations: ["https://crm.example"],
                    allowAnyDestination: false,
                    valueUpdatedAt: null,
                    revision: 0,
                    createdAt: now,
                    updatedAt: now,
                });
            await api(token).post("/secrets", stored("anywhere")).expect(201);

            const { body } = await api(token)
                .get("/config-bundles/export")
                .expect(200);
            const specOf = (id: string) =>
                body.documents.find(
                    (entry: { $schema: string; spec: { id?: string } }) =>
                        entry.$schema.includes("/SecretConfigFile") &&
                        entry.spec.id === id,
                ).spec;
            expect(specOf("from-env")).toEqual({
                id: "from-env",
                description: null,
                uses: [WEBHOOK],
                destinations: ["https://crm.example"],
                allowAnyDestination: false,
                source: {
                    type: "env",
                    name: "EUDIPLO_SECRETS_BUNDLE_SOURCES__CRM",
                },
            });
            expect(specOf("from-vault").source).toEqual(vault);
            expect(specOf("anywhere")).toMatchObject({
                destinations: null,
                allowAnyDestination: true,
                source: {
                    type: "stored",
                    value: "${env:EUDIPLO_SECRETS_BUNDLE_SOURCES__SECRET_ANYWHERE_SOURCE_VALUE}",
                },
            });
            expect(
                body.manifest.requirements
                    .filter(
                        (requirement: { resource: { kind: string } }) =>
                            requirement.resource.kind === "Secret",
                    )
                    .map(
                        (requirement: { resource: { id: string } }) =>
                            requirement.resource.id,
                    ),
            ).toEqual(["anywhere"]);
            expect(JSON.stringify(body)).not.toContain(VALUE);
        });

        test("plans what the secret service or a field that names the secret would refuse", async () => {
            const target = await tokenOf("secrets-bundle-plan");
            const secret = of("Secret", "bundle-key");

            // The exported reference is a variable of the first tenant.
            const foreign = await plan(
                target,
                bundle({ value: secret.spec.source.value }),
            );
            expect(foreign.actions.Secret).toBe("blocked");
            expect(foreign.issues).toContain(
                "SECRET_REFERENCE_REFUSED Secret /spec/source/value",
            );
            // A new stored secret needs its value.
            const empty = await plan(target, bundle());
            expect(empty.actions.Secret).toBe("blocked");
            expect(empty.issues).toContain(
                "SECRET_VALUE_REQUIRED Secret /spec/source/value",
            );
            // A secret document the plan blocks defines nothing: the provider
            // that names it is blocked with it.
            expect(empty.actions.AttributeProvider).toBe("blocked");
            expect(empty.issues).toContain(
                "NAMED_SECRET_REFUSED AttributeProvider /spec/auth/config/value",
            );
            // What the secret service would refuse is reported, not stored.
            const noOrigin = await plan(
                target,
                bundle({
                    value: "moved-value-4711",
                    patch: { destinations: ["https://crm.example/path"] },
                }),
            );
            expect(noOrigin.actions.Secret).toBe("blocked");
            expect(noOrigin.issues).toContain("SECRET_REFUSED Secret /spec");
            // A secret of the bundle that is not meant for the field blocks
            // the entry that names it.
            const wrongUse = await plan(
                target,
                bundle({ value: "moved-value-4711", uses: [WEBHOOK] }),
            );
            expect(wrongUse.actions).toEqual({
                Secret: "create",
                AttributeProvider: "blocked",
            });
            expect(wrongUse.issues).toEqual([
                "NAMED_SECRET_REFUSED AttributeProvider /spec/auth/config/value",
            ]);
        });

        test("blocks a stored value that reads the source of another secret of the tenant", async () => {
            const target = await tokenOf("secrets-bundle-src");
            await api(target)
                .post("/secrets", {
                    id: "src-owner",
                    source: {
                        type: "env",
                        name: "EUDIPLO_SECRETS_BUNDLE_SRC__TOKEN",
                    },
                    uses: [WEBHOOK],
                    allowAnyDestination: true,
                })
                .expect(201);

            const copied = await plan(
                target,
                bundle({ value: "${env:EUDIPLO_SECRETS_BUNDLE_SRC__TOKEN}" }),
            );
            expect(copied.actions.Secret).toBe("blocked");
            expect(copied.issues).toContain(
                "SECRET_REFERENCE_REFUSED Secret /spec/source/value",
            );
        });

        test("blocks a field that names the source of a secret the same bundle defines", async () => {
            const target = await tokenOf("secrets-gap-one");
            const reference = "${env:EUDIPLO_SECRETS_GAP_ONE__CRM}";
            const direct = {
                source: { type: "env", name: "EUDIPLO_SECRETS_GAP_ONE__CRM" },
                providerPatch: {
                    auth: {
                        type: "apiKey",
                        config: { headerName: "x-api-key", value: reference },
                    },
                },
            };

            const planned = await plan(target, bundle(direct));
            expect(planned.actions).toEqual({
                Secret: "create",
                AttributeProvider: "blocked",
            });
            expect(planned.issues).toEqual([
                "SECRET_REFERENCE_REFUSED AttributeProvider /spec/auth/config/value",
            ]);
            expect(planned.messages).toEqual([
                `${reference} is refused: it reads the source of the tenant's secret 'bundle-key', which a field can use only by naming the secret: { "secretRef": "bundle-key" }`,
            ]);

            // A secret document the plan blocks defines nothing, so the
            // field is not refused for its source, but as the tenant's own
            // reference in an outbound field.
            const blockedSecret = await plan(
                target,
                bundle({
                    ...direct,
                    patch: { destinations: ["https://crm.example/path"] },
                }),
            );
            expect(blockedSecret.actions).toEqual({
                Secret: "blocked",
                AttributeProvider: "blocked",
            });
            expect(blockedSecret.codes).toEqual([
                "SECRET_REFUSED",
                "SECRET_REFERENCE_REFUSED",
            ]);
        });

        test("moves an outbound field to a secret in one bundle, since the field cannot name the source itself", async () => {
            const target = await tokenOf("secrets-gap-two");
            const reference = "${env:EUDIPLO_SECRETS_GAP_TWO__CRM}";
            const source = {
                type: "env",
                name: "EUDIPLO_SECRETS_GAP_TWO__CRM",
            };
            // The tenant's own variable reaches the field only through a
            // secret of the tenant.
            const direct = await api(target).post(
                "/issuer/attribute-providers",
                {
                    id: "bundled",
                    name: "Bundled",
                    url: "https://crm.example/claims",
                    auth: {
                        type: "apiKey",
                        config: { headerName: "x-api-key", value: reference },
                    },
                },
            );
            expect(direct.status).toBe(400);
            expect(direct.body.message).toContain(
                "only through a secret of the tenant",
            );
            await api(target)
                .get("/issuer/attribute-providers/bundled")
                .expect(404);

            // Defining the secret and the field that names it together passes.
            await apply(target, bundle({ source }));
            expect(
                (
                    await api(target)
                        .get("/issuer/attribute-providers/bundled")
                        .expect(200)
                ).body.auth.config.value,
            ).toEqual({ secretRef: "bundle-key" });
            expect(
                (await api(target).get("/secrets/bundle-key").expect(200)).body
                    .source,
            ).toEqual(source);
        });

        test("judges a field by the stored secret when the plan skips the bundle's secret", async () => {
            const narrowed = {
                uses: [WEBHOOK],
                destinations: ["https://crm.example"],
            };
            /** The provider is judged by the stored, narrower secret. */
            const blockedByStored = {
                actions: { Secret: "skip", AttributeProvider: "blocked" },
                issues: expect.arrayContaining([
                    "NAMED_SECRET_REFUSED AttributeProvider /spec/auth/config/value",
                ]),
                messages: expect.arrayContaining([
                    expect.stringContaining(`its uses do not list ${PROVIDER}`),
                ]),
            };

            // Create mode leaves a secret the tenant has as it is.
            const existing = await tokenOf("secrets-bundle-create");
            await api(existing)
                .post("/secrets", stored("bundle-key", narrowed))
                .expect(201);
            const created = await plan(
                existing,
                bundle({ value: "moved-value-4711" }),
                "create",
            );
            expect(created).toMatchObject(blockedByStored);

            // An import leaves a detached secret as it is.
            const detached = await tokenOf("secrets-bundle-detached");
            await apply(detached, bundle({ value: "moved-value-4711" }));
            await api(detached)
                .post("/config-bundles/resources/Secret/bundle-key/detach", {})
                .expect(201);
            await api(detached)
                .put("/secrets/bundle-key", {
                    ...stored("bundle-key", narrowed),
                    id: undefined,
                })
                .expect(200);
            // The provider changes, so the plan checks what it names.
            const changed = await plan(
                detached,
                bundle({
                    value: "moved-value-4711",
                    providerPatch: { name: "Renamed" },
                }),
            );
            expect(changed).toMatchObject(blockedByStored);
        });

        test("applies the secret before what names it, replaces its value and deletes it", async () => {
            const target = await tokenOf("secrets-bundle-b");

            // With the value, the secret is created before the provider that
            // names it, which the plan therefore does not refuse.
            const first = await plan(
                target,
                bundle({ value: "moved-value-4711" }),
            );
            expect(first).toMatchObject({
                applicable: true,
                actions: { Secret: "create", AttributeProvider: "create" },
                codes: [],
            });
            await apply(target, bundle({ value: "moved-value-4711" }));
            const imported = await api(target)
                .get("/secrets/bundle-key")
                .expect(200);
            expect(imported.body).toMatchObject({
                source: { type: "stored" },
                uses: [PROVIDER],
                destinations: ["https://crm.example"],
                usedBy: [expect.objectContaining({ id: "bundled" })],
            });
            expect(JSON.stringify(imported.body)).not.toContain("moved-value");

            // The same value again, and no value at all, change nothing.
            expect(
                (await plan(target, bundle({ value: "moved-value-4711" })))
                    .actions,
            ).toEqual({ Secret: "unchanged", AttributeProvider: "unchanged" });
            expect((await plan(target, bundle())).actions.Secret).toBe(
                "unchanged",
            );
            // Another value is a change; a reach that widens needs the value.
            expect(
                (await plan(target, bundle({ value: "another-value" }))).actions
                    .Secret,
            ).toBe("update");
            // Applying it replaces the stored value of the secret that exists.
            await apply(target, bundle({ value: "another-value" }));
            expect(
                (await plan(target, bundle({ value: "another-value" }))).actions
                    .Secret,
            ).toBe("unchanged");
            expect(
                (await plan(target, bundle({ value: "moved-value-4711" })))
                    .actions.Secret,
            ).toBe("update");
            const needsValue = await plan(
                target,
                bundle({ uses: [PROVIDER, WEBHOOK] }),
            );
            expect(needsValue.actions.Secret).toBe("blocked");
            expect(needsValue.codes).toContain("SECRET_VALUE_REQUIRED");

            // Replace mode deletes a secret the bundle leaves out, but not
            // while the provider, which the bundle keeps, still names it.
            const kept = await plan(
                target,
                bundle({ secret: false }),
                "replace",
            );
            expect(kept.actions.Secret).toBe("blocked");
            expect(kept.issues).toEqual(["SECRET_IN_USE Secret /metadata/id"]);
            // Without the provider too, both go: the provider first.
            const neither = bundle({ secret: false, provider: false });
            expect(await plan(target, neither, "replace")).toMatchObject({
                applicable: true,
                actions: { Secret: "delete", AttributeProvider: "delete" },
                codes: [],
            });
            await apply(target, neither, "replace");
            await api(target).get("/secrets/bundle-key").expect(404);
            await api(target)
                .get("/issuer/attribute-providers/bundled")
                .expect(404);
        });

        test("changes the source type of a secret through an import", async () => {
            const target = await tokenOf("secrets-bundle-source");
            await apply(target, bundle({ value: "moved-value-4711" }));
            const env = {
                type: "env",
                name: "EUDIPLO_SECRETS_BUNDLE_SOURCE__CRM",
            };

            const toEnv = await plan(target, bundle({ source: env }));
            expect(toEnv).toMatchObject({
                applicable: true,
                actions: { Secret: "update", AttributeProvider: "unchanged" },
            });
            await apply(target, bundle({ source: env }));
            const read = await api(target)
                .get("/secrets/bundle-key")
                .expect(200);
            expect(read.body).toMatchObject({
                source: env,
                valueUpdatedAt: null,
            });

            // Back to a stored source, which has no value to keep.
            const back = await plan(target, bundle());
            expect(back.actions.Secret).toBe("blocked");
            expect(back.issues).toContain(
                "SECRET_VALUE_REQUIRED Secret /spec/source/value",
            );
        });

        test("replace mode keeps a secret that a resource the import leaves as it is names", async () => {
            const target = await tokenOf("secrets-bundle-in-use");
            const neither = bundle({ secret: false, provider: false });
            await apply(
                target,
                bundle({
                    value: "moved-value-4711",
                    uses: [PROVIDER, WEBHOOK, UPSTREAM],
                }),
            );

            // A webhook endpoint created over the API, not part of the bundle.
            await api(target)
                .post("/issuer/webhook-endpoints", {
                    id: "unmanaged",
                    name: "Unmanaged",
                    url: "https://crm.example/hook",
                    auth: {
                        type: "apiKey",
                        config: {
                            headerName: "x-api-key",
                            value: { secretRef: "bundle-key" },
                        },
                    },
                })
                .expect(201);
            const byEndpoint = await plan(target, neither, "replace");
            expect(byEndpoint.actions.Secret).toBe("blocked");
            expect(byEndpoint.issues).toEqual([
                "SECRET_IN_USE Secret /metadata/id",
            ]);
            expect(byEndpoint.messages[0]).toContain(
                "webhook endpoint 'unmanaged'",
            );
            await api(target)
                .delete("/issuer/webhook-endpoints/unmanaged")
                .expect(204);

            // The upstream client secret of a chained authorization server.
            await api(target)
                .post("/issuer/config", {
                    authorizationServers: [
                        {
                            id: "chained-auth",
                            type: "chained",
                            enabled: true,
                            upstream: {
                                issuer: "https://crm.example",
                                clientId: "eudiplo",
                                clientSecret: { secretRef: "bundle-key" },
                            },
                        },
                    ],
                })
                .expect(201);
            const byIssuance = await plan(target, neither, "replace");
            expect(byIssuance.actions.Secret).toBe("blocked");
            expect(byIssuance.issues).toEqual([
                "SECRET_IN_USE Secret /metadata/id",
            ]);
            expect(byIssuance.messages[0]).toContain(
                "authorization server 'chained-auth' of the issuance configuration",
            );
        });

        test("refuses an import whose plan predates a change of the secret", async () => {
            const target = await tokenOf("secrets-bundle-stale");
            // Created over the API, so that it can be changed over the API.
            await api(target)
                .post(
                    "/secrets",
                    stored("bundle-key", {
                        uses: [PROVIDER],
                        destinations: ["https://crm.example"],
                    }),
                )
                .expect(201);
            const body = bundle({
                value: "moved-value-4711",
                provider: false,
                managed: false,
            });
            const planned = await plan(target, body);
            expect(planned.actions).toEqual({ Secret: "update" });

            await api(target)
                .put("/secrets/bundle-key", {
                    ...stored("bundle-key", {
                        uses: [PROVIDER],
                        destinations: ["https://crm.example"],
                    }),
                    id: undefined,
                    description: "Changed in between",
                })
                .expect(200);
            const stale = await api(target).post(
                `/config-bundles/import?mode=upsert&planFingerprint=${planned.fingerprint}`,
                body,
            );
            expect(stale.status).toBe(409);
            expect(stale.body.errorCode).toBe("CONFIG_PLAN_STALE");
            const kept = await api(target)
                .get("/secrets/bundle-key")
                .expect(200);
            expect(kept.body.description).toBe("Changed in between");
        });

        test("lists and exports secrets for secrets:manage, not for another role", async () => {
            const tenant = "secrets-bundle-a";
            const admin = await tokenOf(tenant);
            const manager = await utils.clientToken(
                app,
                admin,
                "secret-documents",
                [Role.Secrets],
            );
            const issuer = await utils.clientToken(
                app,
                admin,
                "issuance-documents",
                [Role.Issuances],
            );

            const listed = await api(manager)
                .get("/config-bundles/resources/Secret")
                .expect(200);
            expect(
                listed.body.map(
                    (entry: { resourceId: string }) => entry.resourceId,
                ),
            ).toEqual(["bundle-key"]);
            const document = await api(manager)
                .get("/config-bundles/resources/Secret/bundle-key/document")
                .expect(200);
            expect(document.body.spec.source).toEqual({
                type: "stored",
                value: `\${env:${VARIABLE}}`,
            });
            expect(JSON.stringify(document.body)).not.toContain(VALUE);

            await api(issuer)
                .get("/config-bundles/resources/Secret")
                .expect(403);
            await api(issuer)
                .get("/config-bundles/resources/Secret/bundle-key/document")
                .expect(403);
        });
    });

    test("keeps a secret's source to the secret in every field, also a KMS credential", async () => {
        const config = app.get(ConfigService);
        const token = await utils.getToken(
            app,
            config.getOrThrow<string>("AUTH_CLIENT_ID"),
            config.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            "secrets-src",
            [Role.TenantAdmin, Role.Secrets, Role.KeysExport],
        );
        const reference = "${env:EUDIPLO_SECRETS_SRC__KMS_TOKEN}";
        const kmsConfig = {
            providers: [
                { id: "db", type: "db" },
                {
                    id: "own-vault",
                    type: "vault",
                    vaultUrl: "https://vault.example.com",
                    vaultToken: reference,
                },
            ],
        };
        await api(token)
            .post("/secrets", {
                id: "kms-token",
                source: {
                    type: "env",
                    name: "EUDIPLO_SECRETS_SRC__KMS_TOKEN",
                },
                uses: [WEBHOOK],
                allowAnyDestination: true,
            })
            .expect(201);

        const refused = await api(token).put(
            "/key-chain/providers/config",
            kmsConfig,
        );
        expect(refused.status).toBe(400);
        expect(refused.body.message).toContain(
            `providers[1] ('own-vault').vaultToken: ${reference} is refused: it reads the source of the tenant's secret 'kms-token', which a field can use only by naming the secret: { "secretRef": "kms-token" }`,
        );
        // Nothing was stored, and the tenant's KMS still answers.
        const stored = await api(token)
            .get("/key-chain/providers/config")
            .expect(200);
        expect(JSON.stringify(stored.body)).not.toContain("own-vault");

        // Once the secret is gone, the tenant may name its variable again.
        await api(token).delete("/secrets/kms-token").expect(204);
        await api(token)
            .put("/key-chain/providers/config", kmsConfig)
            .expect(200);
        // Now kms.json names it: no secret may read it, whatever its uses,
        // since the credential would stop being read.
        const kept = await api(token).post("/secrets", {
            id: "kms-token",
            source: { type: "env", name: "EUDIPLO_SECRETS_SRC__KMS_TOKEN" },
            uses: ["KmsConfig:providers.*.vaultToken"],
            allowAnyDestination: true,
        });
        expect(kept.status).toBe(400);
        expect(kept.body.message).toContain(
            "keeps it to the fields of KmsConfig, not Secret:source",
        );
        await api(token).delete("/key-chain/providers/config").expect(204);
    });

    test("refuses the tenant's own reference in a webhook endpoint and an upstream client secret, and leaves the source to a secret", async () => {
        const config = app.get(ConfigService);
        const token = await utils.getToken(
            app,
            config.getOrThrow<string>("AUTH_CLIENT_ID"),
            config.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            "secrets-direct",
            [Role.TenantAdmin],
        );
        const reference = "${env:EUDIPLO_SECRETS_DIRECT__TOKEN}";
        const webhook = await api(token).post("/issuer/webhook-endpoints", {
            id: "orders",
            name: "Orders",
            url: "https://hooks.example/orders",
            auth: {
                type: "apiKey",
                config: { headerName: "x-api-key", value: reference },
            },
        });
        expect(webhook.status).toBe(400);
        expect(webhook.body.message).toContain(
            "only through a secret of the tenant",
        );
        const issuer = await api(token).post("/issuer/config", {
            authorizationServers: [
                {
                    id: "chained-auth",
                    type: "chained",
                    enabled: true,
                    upstream: {
                        issuer: "https://idp.example",
                        clientId: "eudiplo",
                        clientSecret: reference,
                    },
                },
            ],
        });
        expect(issuer.status).toBe(400);
        expect(JSON.stringify(issuer.body)).toContain(
            "only through a secret of the tenant",
        );

        // No field names the source, so a secret may read it.
        await api(token)
            .post("/secrets", {
                id: "direct",
                source: { type: "env", name: "EUDIPLO_SECRETS_DIRECT__TOKEN" },
                uses: [WEBHOOK],
                destinations: ["https://hooks.example"],
            })
            .expect(201);
    });

    test("refuses the tenant's own reference as the status list publication key, which names a secret instead", async () => {
        const config = app.get(ConfigService);
        const token = await utils.getToken(
            app,
            config.getOrThrow<string>("AUTH_CLIENT_ID"),
            config.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            "secrets-s3",
            [Role.TenantAdmin],
        );
        const target = (secretAccessKey: unknown) => ({
            type: "s3",
            endpoint: "https://s3.example.com",
            region: "eu-central-1",
            bucket: "status-lists",
            accessKeyId: "s3-access-key",
            secretAccessKey,
        });
        const direct = await api(token).put(
            "/status-list-config/publication",
            target("${env:EUDIPLO_SECRETS_S3__KEY}"),
        );
        expect(direct.status).toBe(400);
        expect(direct.body.message).toContain(
            "only through a secret of the tenant",
        );

        await api(token)
            .post("/secrets", {
                id: "s3-key",
                source: { type: "env", name: "EUDIPLO_SECRETS_S3__KEY" },
                uses: ["Tenant:statusListPublication.secretAccessKey"],
                destinations: ["https://s3.example.com"],
            })
            .expect(201);
        await api(token)
            .put(
                "/status-list-config/publication",
                target({ secretRef: "s3-key" }),
            )
            .expect(200);
        expect(
            (
                await api(token)
                    .get("/status-list-config/publication")
                    .expect(200)
            ).body.secretAccessKey,
        ).toEqual({ secretRef: "s3-key" });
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
