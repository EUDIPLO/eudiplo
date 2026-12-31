import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import type { INestApplication } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AllExceptionsFilter } from "../../src/all-exceptions.filter.js";
import { AppModule } from "../../src/app.module.js";
import { Role } from "../../src/auth/roles/role.enum.js";
import { createAppValidationPipe } from "../../src/shared/common/zod/zod-schema.util.js";
import {
    type BundleDocument,
    documentsBundle,
} from "../shared/config-bundle.js";
import { clientToken, getToken } from "../utils.js";

const ROLES = [Role.TenantAdmin, Role.Clients, Role.Secrets];

/**
 * The secret of a client of the built-in authorization server and the
 * secret access key of the status list publication target name a secret of
 * the tenant (`{ "secretRef": … }`): the secret's uses and destinations
 * decide, when the field is stored and at every use.
 */
describe("Client secrets and the publication key that name a secret of the tenant", () => {
    const tenantId = "namedfields";
    let app: INestApplication;
    let configFolder: string;
    let authorization: string;

    const api = () => request(app.getHttpServer());
    const tokenFor = async (tenant: string) => {
        const settings = app.get(ConfigService);
        return `Bearer ${await getToken(
            app,
            settings.getOrThrow<string>("AUTH_CLIENT_ID"),
            settings.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            tenant,
            ROLES,
        )}`;
    };
    const login = (clientId: string, secret: string) =>
        api().post("/api/oauth2/token").send({
            client_id: clientId,
            client_secret: secret,
            grant_type: "client_credentials",
        });
    const clientSecret = (value: string) => ({
        uses: ["Client:secret"],
        allowAnyDestination: true,
        source: { type: "stored", value },
    });
    const publicationKey = (value: string, destinations: string[]) => ({
        uses: ["Tenant:statusListPublication.secretAccessKey"],
        destinations,
        source: { type: "stored", value },
    });
    const target = {
        type: "s3",
        endpoint: "https://s3.named.example",
        region: "eu-central-1",
        bucket: "status-lists",
        accessKeyId: "AKIA",
        secretAccessKey: { secretRef: "s3-key" },
    };

    /** A Client document of the current format, as the export's manifest names it. */
    const clientDocument = (clientId: string, secret: unknown) => ({
        $schema: schemaUrl("Client"),
        kind: "Client",
        metadata: {},
        spec: { clientId, roles: [Role.IssuanceOffer], secret },
    });
    /** A bundle of client documents, with the manifest of an export. */
    const clientBundle = async (
        documents: ReturnType<typeof clientDocument>[],
    ) => {
        const exported = (
            await api()
                .get("/config-bundles/export")
                .set("Authorization", authorization)
                .expect(200)
        ).body;
        const entry = exported.manifest.resources.find(
            (resource: { kind: string; id: string }) =>
                resource.kind === "Client" && resource.id === "named-app",
        );
        return {
            manifest: {
                ...exported.manifest,
                resources: documents.map((document) => ({
                    ...entry,
                    id: document.spec.clientId,
                    ...(entry.path
                        ? { path: `clients/${document.spec.clientId}.json` }
                        : {}),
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
    /** Plans the bundle in upsert mode and applies it; returns both answers. */
    const applyClients = async (
        documents: ReturnType<typeof clientDocument>[],
    ) => {
        const bundle = await clientBundle(documents);
        const planned = await api()
            .post("/config-bundles/plan?mode=upsert")
            .set("Authorization", authorization)
            .send(bundle);
        expect(planned.status, JSON.stringify(planned.body)).toBe(201);
        expect(
            planned.body.applicable,
            JSON.stringify(planned.body.issues),
        ).toBe(true);
        const applied = await api()
            .post(
                `/config-bundles/import?mode=upsert&planFingerprint=${planned.body.planFingerprint}`,
            )
            .set("Authorization", authorization)
            .send(bundle);
        expect(applied.status, JSON.stringify(applied.body)).toBe(201);
        return { planned: planned.body, applied: applied.body };
    };

    beforeAll(async () => {
        configFolder = mkdtempSync(join(tmpdir(), "eudiplo-named-fields-"));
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
        // Answers a secret in use with 409, as the application does.
        app.useGlobalFilters(new AllExceptionsFilter());
        await app.init();
        authorization = await tokenFor(tenantId);
    });

    afterAll(async () => {
        await app?.close();
        rmSync(configFolder, { recursive: true, force: true });
    });

    describe("client secret", () => {
        const createClient = () =>
            api()
                .post("/client")
                .set("Authorization", authorization)
                .send({
                    clientId: "named-app",
                    roles: [Role.IssuanceOffer],
                    secret: { secretRef: "app-secret" },
                });

        it("refuses a secret the tenant does not have or that is not meant for clients", async () => {
            const missing = await createClient().expect(400);
            expect(missing.body.message).toContain(
                "the tenant has no secret 'app-secret'",
            );

            await api()
                .post("/secrets")
                .set("Authorization", authorization)
                .send({
                    id: "app-secret",
                    ...clientSecret("first"),
                    allowAnyDestination: false,
                    destinations: ["https://idp.example"],
                })
                .expect(201);
            const limited = await createClient().expect(400);
            expect(limited.body.message).toContain("may be sent only to");
        });

        it("checks each login against the secret's current value", async () => {
            await api()
                .put("/secrets/app-secret")
                .set("Authorization", authorization)
                .send(clientSecret("first-value"))
                .expect(200);
            const created = await createClient().expect(201);
            expect(created.body.clientSecret).toBeUndefined();
            expect(created.body.secret).toEqual({ secretRef: "app-secret" });
            const shown = await api()
                .get("/client/named-app")
                .set("Authorization", authorization)
                .expect(200);
            expect(shown.body.secret).toEqual({ secretRef: "app-secret" });

            await login("named-app", "first-value").expect(201);
            await login("named-app", "wrong").expect(401);

            await api()
                .put("/secrets/app-secret")
                .set("Authorization", authorization)
                .send(clientSecret("second-value"))
                .expect(200);
            await login("named-app", "first-value").expect(401);
            await login("named-app", "second-value").expect(201);
        });

        it("refuses to rotate it: the secret changes with the secret of the tenant", async () => {
            const refused = await api()
                .post("/client/named-app/rotate-secret")
                .set("Authorization", authorization)
                .expect(409);
            expect(refused.body.message).toContain("'app-secret'");
            await login("named-app", "second-value").expect(201);
        });

        it("keeps the secret from deletion and lists the client", async () => {
            const shown = await api()
                .get("/secrets/app-secret")
                .set("Authorization", authorization)
                .expect(200);
            expect(shown.body.usedBy).toEqual([
                {
                    kind: "Client",
                    id: "named-app",
                    description: "client 'named-app'",
                },
            ]);
            const refused = await api()
                .delete("/secrets/app-secret")
                .set("Authorization", authorization)
                .expect(409);
            expect(refused.body.message).toContain("client 'named-app'");
        });

        it("lets only a caller who may grant the client's roles replace its secret", async () => {
            const secretsOnly = await clientToken(
                app,
                authorization.slice("Bearer ".length),
                "secrets-only",
                [Role.Secrets],
            );
            const refused = await api()
                .put("/secrets/app-secret")
                .set("Authorization", `Bearer ${secretsOnly}`)
                .send(clientSecret("attacker-value"))
                .expect(403);
            expect(refused.body.message).toContain("issuance:offer");
            await login("named-app", "attacker-value").expect(401);
            await login("named-app", "second-value").expect(201);
        });

        it("switches a client between its own secret and a named one with a bundle", async () => {
            await api()
                .post("/client")
                .set("Authorization", authorization)
                .send({
                    clientId: "switch-app",
                    roles: [Role.IssuanceOffer],
                    secret: "literal-secret",
                })
                .expect(201);
            const named = clientDocument("switch-app", {
                secretRef: "app-secret",
            });
            const { planned } = await applyClients([named]);
            expect(planned.items[0].action).toBe("update");
            await login("switch-app", "literal-secret").expect(401);
            await login("switch-app", "second-value").expect(201);

            // The same document again changes nothing.
            const again = await api()
                .post("/config-bundles/plan?mode=upsert")
                .set("Authorization", authorization)
                .send(await clientBundle([named]));
            expect(again.body.items[0].action).toBe("unchanged");

            // !generate replaces the named secret with a generated one.
            const { applied } = await applyClients([
                clientDocument("switch-app", "!generate"),
            ]);
            const [generated] = applied.generatedSecrets;
            await login("switch-app", generated.value).expect(201);
            await login("switch-app", "second-value").expect(401);
            const shown = await api()
                .get("/client/switch-app")
                .set("Authorization", authorization)
                .expect(200);
            expect(shown.body.secret).toBeUndefined();
        });

        it("exports the secretRef as written, with no requirement for it", async () => {
            const exported = await api()
                .get("/config-bundles/resources/Client/named-app/document")
                .set("Authorization", authorization)
                .expect(200);
            const document = exported.body.document ?? exported.body;
            expect(document.spec.secret).toEqual({ secretRef: "app-secret" });
            expect(JSON.stringify(exported.body)).not.toContain("second-value");
        });
    });

    describe("status list publication key", () => {
        const putTarget = () =>
            api()
                .put("/status-list-config/publication")
                .set("Authorization", authorization)
                .send(target);

        it("refuses a secret whose destinations do not list the endpoint", async () => {
            const missing = await putTarget().expect(400);
            expect(missing.body.message).toContain(
                "statusListPublication.secretAccessKey: the tenant has no secret 's3-key'",
            );
            await api()
                .post("/secrets")
                .set("Authorization", authorization)
                .send({
                    id: "s3-key",
                    ...publicationKey("s3-value", ["https://other.example"]),
                })
                .expect(201);
            const refused = await putTarget().expect(400);
            expect(refused.body.message).toContain("may be sent only to");
        });

        it("stores and shows the secretRef, keeps the secret from deletion and exports it as written", async () => {
            await api()
                .put("/secrets/s3-key")
                .set("Authorization", authorization)
                .send(publicationKey("s3-value", [target.endpoint]))
                .expect(200);
            const stored = await putTarget().expect(200);
            expect(stored.body.secretAccessKey).toEqual({
                secretRef: "s3-key",
            });
            const shown = await api()
                .get("/status-list-config/publication")
                .set("Authorization", authorization)
                .expect(200);
            expect(shown.body.secretAccessKey).toEqual({
                secretRef: "s3-key",
            });

            const secret = await api()
                .get("/secrets/s3-key")
                .set("Authorization", authorization)
                .expect(200);
            expect(secret.body.usedBy).toEqual([
                {
                    kind: "Tenant",
                    id: tenantId,
                    description: "the status list publication target",
                },
            ]);
            await api()
                .delete("/secrets/s3-key")
                .set("Authorization", authorization)
                .expect(409);

            const exported = await api()
                .get("/config-bundles/resources/Tenant/tenant/document")
                .set("Authorization", authorization)
                .expect(200);
            const document = exported.body.document ?? exported.body;
            expect(document.spec.statusListPublication.secretAccessKey).toEqual(
                { secretRef: "s3-key" },
            );
            expect(JSON.stringify(exported.body)).not.toContain("s3-value");
        });
    });

    it("applies a bundle that defines both secrets and names them, into a new tenant", async () => {
        const exported = (
            await api()
                .get("/config-bundles/export")
                .set("Authorization", authorization)
                .expect(200)
        ).body;
        // The export keeps both secretRefs as written and asks for no value.
        expect(
            exported.manifest.requirements.filter(
                (requirement: { resource: { kind: string; id: string } }) =>
                    requirement.resource.id === "named-app" ||
                    requirement.resource.kind === "Tenant",
            ),
        ).toEqual([]);
        const kindOf = (document: { $schema: string }) =>
            ["Tenant", "Client", "Secret"].find((kind) =>
                document.$schema.includes(`/${kind}ConfigFile`),
            );
        const values: Record<string, object> = {
            "app-secret": clientSecret("bundle-value"),
            "s3-key": publicationKey("bundle-s3", [target.endpoint]),
        };
        const documents = exported.documents
            .filter(
                (document: {
                    $schema: string;
                    spec: { id?: string; clientId?: string };
                }) =>
                    kindOf(document) === "Tenant" ||
                    (kindOf(document) === "Client" &&
                        document.spec.clientId === "named-app") ||
                    (kindOf(document) === "Secret" &&
                        document.spec.id! in values),
            )
            .map((document: { $schema: string; spec: { id?: string } }) =>
                kindOf(document) === "Secret"
                    ? {
                          ...document,
                          spec: {
                              ...document.spec,
                              ...values[document.spec.id!],
                          },
                      }
                    : kindOf(document) === "Client"
                      ? {
                            ...document,
                            // Client IDs are unique across tenants.
                            spec: { ...document.spec, clientId: "bundle-app" },
                        }
                      : document,
            );
        expect(documents.map(kindOf).sort()).toEqual([
            "Client",
            "Secret",
            "Secret",
            "Tenant",
        ]);
        const idOf = (document: {
            $schema: string;
            spec: { id?: string; clientId?: string };
        }) =>
            kindOf(document) === "Tenant"
                ? "tenant"
                : (document.spec.clientId ?? document.spec.id);
        const bundle = {
            manifest: {
                ...exported.manifest,
                resources: documents.map(
                    (document: {
                        $schema: string;
                        spec: { id?: string; clientId?: string };
                    }) => ({
                        ...exported.manifest.resources.find(
                            (entry: { kind: string; id: string }) =>
                                entry.kind === kindOf(document) &&
                                entry.id ===
                                    (kindOf(document) === "Client"
                                        ? "named-app"
                                        : idOf(document)),
                        ),
                        id: idOf(document),
                        sha256: createHash("sha256")
                            .update(JSON.stringify(document))
                            .digest("hex"),
                    }),
                ),
                requirements: [],
            },
            documents,
            assets: [],
        };
        const other = await tokenFor("namedbundle");

        const planned = await api()
            .post("/config-bundles/plan?mode=upsert")
            .set("Authorization", other)
            .send(bundle);
        expect(planned.status, JSON.stringify(planned.body)).toBe(201);
        expect(
            planned.body.applicable,
            JSON.stringify(planned.body.issues),
        ).toBe(true);
        const applied = await api()
            .post(
                `/config-bundles/import?mode=upsert&planFingerprint=${planned.body.planFingerprint}`,
            )
            .set("Authorization", other)
            .send(bundle);
        expect(applied.status, JSON.stringify(applied.body)).toBe(201);

        await login("bundle-app", "bundle-value").expect(201);
        const shown = await api()
            .get("/status-list-config/publication")
            .set("Authorization", other)
            .expect(200);
        expect(shown.body.secretAccessKey).toEqual({ secretRef: "s3-key" });
    });

    it("blocks a bundle whose client names a secret not meant for clients", async () => {
        const document = {
            $schema: schemaUrl("Client"),
            kind: "Client",
            metadata: {},
            spec: {
                clientId: "refused-app",
                roles: [Role.IssuanceOffer],
                secret: { secretRef: "s3-key" },
            },
        };
        const exported = (
            await api()
                .get("/config-bundles/export")
                .set("Authorization", authorization)
                .expect(200)
        ).body;
        const entry = exported.manifest.resources.find(
            (resource: { kind: string; id: string }) =>
                resource.kind === "Client" && resource.id === "named-app",
        );
        const planned = await api()
            .post("/config-bundles/plan?mode=upsert")
            .set("Authorization", authorization)
            .send({
                manifest: {
                    ...exported.manifest,
                    resources: [
                        {
                            ...entry,
                            id: "refused-app",
                            ...(entry.path
                                ? { path: "clients/refused-app.json" }
                                : {}),
                            sha256: createHash("sha256")
                                .update(JSON.stringify(document))
                                .digest("hex"),
                        },
                    ],
                    requirements: [],
                },
                documents: [document],
                assets: [],
            });
        expect(planned.status, JSON.stringify(planned.body)).toBe(201);
        expect(planned.body.applicable).toBe(false);
        expect(planned.body.issues).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    code: "NAMED_SECRET_REFUSED",
                    path: "/spec/secret",
                }),
            ]),
        );
    });

    it("keeps a secret in replace mode while a field that the import leaves out names it", async () => {
        const tenant = "namedomitted";
        const auth = await tokenFor(tenant);
        const call = async (path: string, bundle: object) => {
            const response = await api()
                .post(`/config-bundles/${path}`)
                .set("Authorization", auth)
                .send(bundle);
            expect(response.status, JSON.stringify(response.body)).toBe(201);
            return response.body;
        };
        const replace = async (documents: BundleDocument[]) => {
            const bundle = documentsBundle(tenant, documents);
            const planned = await call("plan?mode=replace", bundle);
            if (planned.applicable)
                await call(
                    `import?mode=replace&confirmReplace=true&planFingerprint=${planned.planFingerprint}`,
                    bundle,
                );
            return planned;
        };
        const secret = (id: string, spec: object): BundleDocument => ({
            kind: "Secret",
            id,
            path: `secrets/${id}.json`,
            spec: { id, ...spec },
        });
        const client = (spec: object): BundleDocument => ({
            kind: "Client",
            id: "omitted-app",
            path: "clients/omitted-app.json",
            spec: {
                clientId: "omitted-app",
                roles: [Role.IssuanceOffer],
                ...spec,
            },
        });
        const tenantDocument = (spec: object): BundleDocument => ({
            kind: "Tenant",
            id: "tenant",
            path: "tenant.json",
            spec: { name: "Omitted", ...spec },
        });
        const first = await replace([
            secret("app-secret", clientSecret("first")),
            secret("s3-key", publicationKey("s3-value", [target.endpoint])),
            client({ secret: { secretRef: "app-secret" } }),
            tenantDocument({ statusListPublication: target }),
        ]);
        expect(first.applicable, JSON.stringify(first.issues)).toBe(true);

        // Both fields keep their stored value, so both secrets stay in use.
        const omitted = await replace([
            client({ description: "changed" }),
            tenantDocument({ description: "changed" }),
        ]);

        expect(omitted.applicable).toBe(false);
        expect(
            omitted.issues.map(
                (issue: { code: string; message: string }) => issue.message,
            ),
        ).toEqual([
            expect.stringContaining('still named by Client "omitted-app".'),
            expect.stringContaining('still named by Tenant "tenant".'),
        ]);
        expect(
            omitted.issues.map((issue: { code: string }) => issue.code),
        ).toEqual(["SECRET_IN_USE", "SECRET_IN_USE"]);

        // Another secret for the client frees the first one.
        const moved = await replace([
            secret("s3-key", publicationKey("s3-value", [target.endpoint])),
            secret("new-secret", clientSecret("second")),
            client({ secret: { secretRef: "new-secret" } }),
            tenantDocument({}),
        ]);
        expect(moved.applicable, JSON.stringify(moved.issues)).toBe(true);
        await api()
            .get("/secrets/app-secret")
            .set("Authorization", auth)
            .expect(404);
        await login("omitted-app", "second").expect(201);
    });
});
