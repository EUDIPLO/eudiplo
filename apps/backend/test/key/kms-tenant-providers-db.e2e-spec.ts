import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import { type INestApplication, Logger } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { KmsProviderRegistry } from "../../src/crypto/key/kms/kms-provider.registry.js";
import { KmsTenantProviderStore } from "../../src/crypto/key/kms/kms-tenant-provider.store.js";
import { createAppValidationPipe } from "../../src/shared/common/zod/zod-schema.util.js";
import { documentBundle } from "../shared/config-bundle.js";

/**
 * A tenant's own KMS providers are stored in the database
 * (`tenant_kms_config_entity`), not in `<CONFIG_FOLDER>/<tenant>/kms.json`.
 * The suite restarts the backend on the same SQLite database: a file of a
 * 10.x installation is imported once with CONFIG_IMPORT_MODE=disabled, and
 * the startup config import applies a folder's kms.json like any other
 * document of the folder.
 */
describe("KMS providers of a tenant in the database (e2e)", () => {
    /** Configured through the API and bundles. */
    const API_TENANT = "kms-db-api";
    /** Has a kms.json of 10.x that is imported once. */
    const FILE_TENANT = "kms-db-file";
    /** Has a kms.json of 10.x that cannot be imported; fixed by the file. */
    const BROKEN_TENANT = "kms-db-broken";
    /** The same, fixed through the API. */
    const BROKEN_PUT_TENANT = "kms-db-broken-put";
    /**
     * Has a kms.json of 10.x with providers only the global kms.json may
     * hold since 11.0.
     */
    const HOST_TENANT = "kms-db-host-bound";
    /** Created by its configuration folder, kms.json included. */
    const FOLDER_TENANT = "kms-db-folder";
    /**
     * A provider of the global kms.json every tenant can use. Not of type
     * `db`: a tenant's own `db` provider may share the ID of a global one.
     */
    const GLOBAL_ID = "global-extra";
    const API_SECRET = "api-vault-token-literal";
    const FILE_SECRET = "file-vault-token-literal";
    const FOLDER_SECRET = "folder-vault-token-literal";
    const FOLDER_VARIABLE = "EUDIPLO_KMS_DB_FOLDER__REGION";
    const FOLDER_TOKEN_VARIABLE = "EUDIPLO_KMS_DB_FOLDER__TOKEN";
    const CLIENT_SECRET = "kms-db-folder-admin-secret";

    let app: INestApplication;
    let runtimeFolder: string;
    let configFolder: string;
    /** Client credentials of the tenants created through the API. */
    const clients = new Map<string, { id: string; secret: string }>();
    const environment = {
        [FOLDER_VARIABLE]: "eu-central-1",
        [FOLDER_TOKEN_VARIABLE]: "folder-token-from-env",
    };
    const before = Object.fromEntries(
        Object.keys(environment).map((key) => [key, process.env[key]]),
    );

    const start = async (mode: "disabled" | "upsert") => {
        const moduleFixture = await Test.createTestingModule({
            imports: [
                ConfigModule.forRoot({
                    isGlobal: true,
                    load: [
                        () => ({
                            CONFIG_FOLDER: configFolder,
                            CONFIG_IMPORT_MODE: mode,
                            // The same database across restarts.
                            FOLDER: runtimeFolder,
                        }),
                    ],
                }),
                AppModule,
            ],
        }).compile();
        app = moduleFixture.createNestApplication();
        app.useGlobalPipes(createAppValidationPipe());
        await app.init();
    };
    const restart = async (mode: "disabled" | "upsert") => {
        await app.close();
        await start(mode);
    };

    const issue = async (clientId: string, clientSecret: string) =>
        (
            await request(app.getHttpServer())
                .post("/api/oauth2/token")
                .send({
                    grant_type: "client_credentials",
                    client_id: clientId,
                    client_secret: clientSecret,
                })
                .expect(201)
        ).body.access_token as string;
    const createTenant = async (tenantId: string) => {
        const config = app.get(ConfigService);
        const root = await issue(
            config.getOrThrow<string>("AUTH_CLIENT_ID"),
            config.getOrThrow<string>("AUTH_CLIENT_SECRET"),
        );
        const created = await request(app.getHttpServer())
            .post("/tenant")
            .set("Authorization", `Bearer ${root}`)
            .send({ id: tenantId, name: tenantId, roles: ["tenant:admin"] })
            .expect(201);
        clients.set(tenantId, {
            id: created.body.client.clientId,
            secret: created.body.client.clientSecret,
        });
    };
    /** Requests as the tenant's administrator; a new token per call. */
    const api = async (tenantId: string) => {
        const client = clients.get(tenantId);
        const token = client
            ? await issue(client.id, client.secret)
            : await issue(`${tenantId}-admin`, CLIENT_SECRET);
        const server = request(app.getHttpServer());
        const auth = { Authorization: `Bearer ${token}` };
        return {
            get: (path: string) => server.get(path).set(auth),
            post: (path: string) => server.post(path).set(auth),
            put: (path: string) => server.put(path).set(auth),
            delete: (path: string) => server.delete(path).set(auth),
        };
    };
    const stored = (tenantId: string) =>
        app.get(KmsTenantProviderStore).read(tenantId);
    /** The row of the tenant as the database holds it. */
    const rawRow = async (
        tenantId: string,
    ): Promise<Record<string, any> | undefined> =>
        app
            .get(DataSource)
            .createQueryBuilder()
            .select("*")
            .from("tenant_kms_config_entity", "row")
            .where(`row."tenantId" = :tenantId`, { tenantId })
            .getRawOne();
    const tenantFile = (tenantId: string) =>
        join(configFolder, tenantId, "kms.json");
    const writeTenantFile = (tenantId: string, content: unknown) => {
        mkdirSync(join(configFolder, tenantId), { recursive: true });
        writeFileSync(tenantFile(tenantId), JSON.stringify(content));
    };
    const vault = (id: string, vaultToken: string) => ({
        id,
        type: "vault",
        vaultUrl: "https://vault.example.com",
        vaultToken,
    });

    beforeAll(async () => {
        runtimeFolder = mkdtempSync(join(tmpdir(), "eudiplo-kms-db-"));
        configFolder = join(runtimeFolder, "config");
        mkdirSync(configFolder);
        writeFileSync(
            join(configFolder, "kms.json"),
            JSON.stringify({
                providers: [
                    { id: "db", type: "db" },
                    {
                        id: GLOBAL_ID,
                        type: "vault",
                        vaultUrl: "http://127.0.0.1:9",
                        vaultToken: "global-vault-token",
                    },
                ],
            }),
        );
        Object.assign(process.env, environment);
        await start("disabled");
        for (const tenantId of [
            API_TENANT,
            FILE_TENANT,
            BROKEN_TENANT,
            BROKEN_PUT_TENANT,
            HOST_TENANT,
        ]) {
            await createTenant(tenantId);
        }
    }, 60_000);

    afterAll(async () => {
        await app?.close();
        rmSync(runtimeFolder, { recursive: true, force: true });
        for (const [key, value] of Object.entries(before)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });

    test("stores providers sent through the API, credentials encrypted at rest, and removes them", async () => {
        const config = {
            defaultProvider: "own-vault",
            providers: [
                { id: "own-db", type: "db" },
                vault("own-vault", API_SECRET),
            ],
        };
        const tenant = await api(API_TENANT);
        const put = await tenant
            .put("/key-chain/providers/config")
            .send(config)
            .expect(200);
        expect(put.body.tenantConfig.providers[1].vaultToken).toBe(
            "<redacted>",
        );
        expect(JSON.stringify(put.body)).not.toContain(API_SECRET);

        const read = await tenant
            .get("/key-chain/providers/config")
            .expect(200);
        expect(read.body.tenantConfig).toEqual({
            ...config,
            providers: [config.providers[0], vault("own-vault", "<redacted>")],
        });
        expect(
            read.body.effectiveConfig.providers.map((p: any) => p.id),
        ).toEqual(
            expect.arrayContaining(["db", GLOBAL_ID, "own-db", "own-vault"]),
        );

        // One row; the credential is not readable in the database.
        const row = await rawRow(API_TENANT);
        expect(row).toBeDefined();
        expect(row?.revision).not.toBe(0);
        expect(row?.fileImportedAt).toBeNull();
        expect(row?.fileImportError).toBeNull();
        expect(String(row?.config)).toContain("own-vault");
        expect(String(row?.config)).not.toContain(API_SECRET);
        expect((await stored(API_TENANT)).config).toEqual(config);

        // Sent back as <redacted>, the stored credential is kept.
        const update = read.body.tenantConfig;
        update.providers[1].description = "renamed";
        await tenant
            .put("/key-chain/providers/config")
            .send(update)
            .expect(200);
        expect((await stored(API_TENANT)).config?.providers[1]).toMatchObject({
            description: "renamed",
            vaultToken: API_SECRET,
        });
        const revision = (await rawRow(API_TENANT))?.revision;
        expect(revision).not.toBe(row?.revision);

        // A provider of the tenant's own cannot take a global provider's ID.
        const taken = await tenant
            .put("/key-chain/providers/config")
            .send({ providers: [{ id: GLOBAL_ID, type: "db" }] })
            .expect(400);
        expect(taken.body.message).toContain(
            `KMS provider '${GLOBAL_ID}' of the instance's catalogue is already available to this tenant`,
        );
        expect((await rawRow(API_TENANT))?.revision).toBe(revision);

        await tenant.delete("/key-chain/providers/config").expect(204);
        expect((await stored(API_TENANT)).config).toBeNull();
        expect(
            (await tenant.get("/key-chain/providers/config").expect(200)).body
                .tenantConfig ?? null,
        ).toBeNull();
    });

    test("a KmsConfig document of a bundle stores the providers, and one that takes a global provider's ID is blocked", async () => {
        const tenant = await api(API_TENANT);
        const plan = (spec: Record<string, unknown>, generation: number) =>
            tenant
                .post("/config-bundles/plan?mode=upsert")
                .send(
                    documentBundle(
                        API_TENANT,
                        "KmsConfig",
                        "kms",
                        "kms.json",
                        spec,
                        generation,
                    ),
                )
                .expect(201);
        const spec = {
            providers: [
                { id: "bundle-db", type: "db" },
                vault("bundle-vault", API_SECRET),
            ],
        };
        const planned = await plan(spec, 1);
        expect(planned.body.issues, JSON.stringify(planned.body)).toEqual([]);
        expect(planned.body.applicable).toBe(true);
        await tenant
            .post(
                `/config-bundles/import?mode=upsert&planFingerprint=${planned.body.planFingerprint}`,
            )
            .send(
                documentBundle(
                    API_TENANT,
                    "KmsConfig",
                    "kms",
                    "kms.json",
                    spec,
                ),
            )
            .expect(201);
        expect((await stored(API_TENANT)).config).toEqual(spec);
        expect(String((await rawRow(API_TENANT))?.config)).not.toContain(
            API_SECRET,
        );

        const blocked = await plan(
            { providers: [{ id: GLOBAL_ID, type: "db" }] },
            2,
        );
        expect(blocked.body.applicable).toBe(false);
        expect(blocked.body.items[0].issues).toContainEqual(
            expect.objectContaining({
                code: "KMS_PROVIDER_ID_TAKEN",
                severity: "error",
            }),
        );
        expect((await stored(API_TENANT)).config).toEqual(spec);

        await tenant
            .post("/config-bundles/resources/KmsConfig/kms/detach")
            .expect(201);
        await tenant.delete("/key-chain/providers/config").expect(204);
    });

    test("imports a tenant's kms.json of 10.x once at a start with CONFIG_IMPORT_MODE=disabled", async () => {
        const fileConfig = {
            defaultProvider: "file-vault",
            providers: [
                { id: "file-db", type: "db" },
                vault("file-vault", FILE_SECRET),
                // 10.x let it replace the global provider: the import keeps it.
                vault(GLOBAL_ID, FILE_SECRET),
            ],
        };
        writeTenantFile(FILE_TENANT, fileConfig);
        // A key chain on a provider of BROKEN_TENANT's own, as 10.x left it:
        // the provider in its kms.json, nothing in the database.
        const brokenBefore = await api(BROKEN_TENANT);
        await brokenBefore
            .put("/key-chain/providers/config")
            .send({ providers: [{ id: "broken-db", type: "db" }] })
            .expect(200);
        const brokenKeyChain = (
            await brokenBefore
                .post("/key-chain")
                .send({
                    type: "standalone",
                    usageType: "attestation",
                    kmsProvider: "broken-db",
                })
                .expect(201)
        ).body.id as string;
        await app
            .get(DataSource)
            .createQueryBuilder()
            .delete()
            .from("tenant_kms_config_entity")
            .where(`"tenantId" = :tenantId`, { tenantId: BROKEN_TENANT })
            .execute();
        // A variable of the operator outside a credential: not imported.
        const brokenFile = {
            providers: [
                {
                    id: "broken-db",
                    type: "db",
                    description: "${MASTER_SECRET}",
                },
            ],
        };
        writeTenantFile(BROKEN_TENANT, brokenFile);
        writeTenantFile(BROKEN_PUT_TENANT, brokenFile);
        await restart("disabled");

        expect((await stored(FILE_TENANT)).config).toEqual(fileConfig);
        const row = await rawRow(FILE_TENANT);
        expect(row?.fileImportedAt).not.toBeNull();
        expect(row?.fileImportError).toBeNull();
        expect(String(row?.config)).not.toContain(FILE_SECRET);
        // The file stays, and is no longer read.
        expect(
            JSON.parse(readFileSync(tenantFile(FILE_TENANT), "utf8")),
        ).toEqual(fileConfig);
        const fileTenant = await api(FILE_TENANT);
        const read = await fileTenant
            .get("/key-chain/providers/config")
            .expect(200);
        expect(read.body.tenantConfig.providers[1].vaultToken).toBe(
            "<redacted>",
        );
        expect(JSON.stringify(read.body)).not.toContain(FILE_SECRET);

        // The reason of the failed import is kept and answered.
        const brokenRow = await rawRow(BROKEN_TENANT);
        expect(brokenRow?.config ?? null).toBeNull();
        expect(brokenRow?.fileImportError).toContain("MASTER_SECRET");
        const broken = await api(BROKEN_TENANT);
        const refused = await broken
            .get("/key-chain/providers/config")
            .expect(400);
        expect(JSON.stringify(refused.body)).toContain("could not be imported");
        expect(JSON.stringify(refused.body)).toContain("MASTER_SECRET");
        expect(JSON.stringify(refused.body)).not.toContain(
            process.env.MASTER_SECRET ?? "unset",
        );
        // The answer names no path of the backend's host.
        expect(JSON.stringify(refused.body)).not.toContain(configFolder);
        // A key chain on a provider the file would have given fails with it.
        const rotate = await broken.post(`/key-chain/${brokenKeyChain}/rotate`);
        expect(rotate.status, JSON.stringify(rotate.body)).toBe(400);
        expect(JSON.stringify(rotate.body)).toContain("could not be imported");
        // So does every other key operation of the tenant: a key chain on a
        // provider of the file must not find its key in a global one.
        const onCatalogue = await broken.post("/key-chain").send({
            type: "standalone",
            usageType: "attestation",
            kmsProvider: "db",
        });
        expect(onCatalogue.status, JSON.stringify(onCatalogue.body)).toBe(400);
        expect(JSON.stringify(onCatalogue.body)).toContain(
            "could not be imported",
        );
        // A corrected file is imported at the next start.
        writeTenantFile(BROKEN_TENANT, {
            providers: [{ id: "broken-db", type: "db" }],
        });
        // A PUT replaces the failed import; the file is not imported again.
        const brokenPut = await api(BROKEN_PUT_TENANT);
        await brokenPut.get("/key-chain/providers/config").expect(400);
        const fixed = { providers: [{ id: "put-db", type: "db" }] };
        await brokenPut
            .put("/key-chain/providers/config")
            .send(fixed)
            .expect(200);
        expect((await rawRow(BROKEN_PUT_TENANT))?.fileImportError).toBeNull();
        await brokenPut.get("/key-chain/providers/config").expect(200);

        // Removed through the API, the providers are not imported again.
        await fileTenant.delete("/key-chain/providers/config").expect(204);
        await restart("disabled");

        expect(existsSync(tenantFile(FILE_TENANT))).toBe(true);
        expect((await stored(FILE_TENANT)).config).toBeNull();
        expect(
            (
                await (
                    await api(FILE_TENANT)
                )
                    .get("/key-chain/providers/config")
                    .expect(200)
            ).body.tenantConfig ?? null,
        ).toBeNull();
        expect((await stored(BROKEN_TENANT)).config).toEqual({
            providers: [{ id: "broken-db", type: "db" }],
        });
        const fixedRow = await rawRow(BROKEN_TENANT);
        expect(fixedRow?.fileImportError).toBeNull();
        expect(fixedRow?.fileImportedAt).not.toBeNull();
        const brokenAfter = await api(BROKEN_TENANT);
        await brokenAfter.get("/key-chain/providers/config").expect(200);
        const rotated = await brokenAfter.post(
            `/key-chain/${brokenKeyChain}/rotate`,
        );
        expect(rotated.status, JSON.stringify(rotated.body)).toBeLessThan(300);
        expect((await stored(BROKEN_PUT_TENANT)).config).toEqual(fixed);
    });

    test("imports a 10.x kms.json with host-bound providers as it is, and blocks only those", async () => {
        // A key chain on the tenant's provider 'hsm', as 10.x left it: the
        // provider in its kms.json, nothing in the database.
        const before = await api(HOST_TENANT);
        await before
            .put("/key-chain/providers/config")
            .send({ providers: [{ id: "hsm", type: "db" }] })
            .expect(200);
        const keyChain = (
            await before
                .post("/key-chain")
                .send({
                    type: "standalone",
                    usageType: "attestation",
                    kmsProvider: "hsm",
                })
                .expect(201)
        ).body.id as string;
        await app
            .get(DataSource)
            .createQueryBuilder()
            .delete()
            .from("tenant_kms_config_entity")
            .where(`"tenantId" = :tenantId`, { tenantId: HOST_TENANT })
            .execute();
        const fileConfig = {
            providers: [
                {
                    id: "hsm",
                    type: "pkcs11",
                    library: "/usr/lib/e2e-pkcs11.so",
                    slot: 0,
                    pin: "1234",
                },
                { id: "aws", type: "aws-kms", region: "eu-central-1" },
                { id: "own-db", type: "db" },
            ],
        };
        writeTenantFile(HOST_TENANT, fileConfig);
        const logged = vi
            .spyOn(Logger.prototype, "error")
            .mockImplementation(() => undefined);
        try {
            await restart("disabled");
            const lines = logged.mock.calls
                .map((call) => String(call[0]))
                .filter((line) => line.includes(`'${HOST_TENANT}'`));
            // Once per provider, nothing about the import itself.
            expect(lines).toEqual([
                expect.stringMatching(
                    new RegExp(
                        `^KMS provider 'hsm' of tenant '${HOST_TENANT}' is a pkcs11 provider`,
                    ),
                ),
                expect.stringMatching(
                    new RegExp(
                        `^KMS provider 'aws' of tenant '${HOST_TENANT}' needs accessKeyId and secretAccessKey`,
                    ),
                ),
            ]);
        } finally {
            logged.mockRestore();
        }

        // Nothing of the file is lost.
        expect((await stored(HOST_TENANT)).config).toEqual(fileConfig);
        expect((await rawRow(HOST_TENANT))?.fileImportError).toBeNull();
        const tenant = await api(HOST_TENANT);
        const rotate = await tenant.post(`/key-chain/${keyChain}/rotate`);
        expect(rotate.status, JSON.stringify(rotate.body)).toBe(400);
        expect(rotate.body.message).toContain(
            `KMS provider 'hsm' of tenant '${HOST_TENANT}' is a pkcs11 provider`,
        );
        expect(rotate.body.message).toContain(
            "the operator adds a provider with the same id 'hsm' to the global kms.json",
        );
        // The tenant's other providers, and the catalogue, keep working.
        const providers = await tenant.get("/key-chain/providers").expect(200);
        expect(
            providers.body.providers.map((p: { name: string }) => p.name),
        ).toEqual(["db", GLOBAL_ID, "own-db"]);
        for (const kmsProvider of ["own-db", "db"]) {
            await tenant
                .post("/key-chain")
                .send({
                    type: "standalone",
                    usageType: "attestation",
                    kmsProvider,
                })
                .expect(201);
        }
        await tenant
            .post("/key-chain")
            .send({
                type: "standalone",
                usageType: "attestation",
                kmsProvider: "aws",
            })
            .expect(400);
    });

    test("a startup import stores a folder's kms.json with a tenant variable outside a credential unresolved", async () => {
        for (const tenantId of [
            FILE_TENANT,
            BROKEN_TENANT,
            BROKEN_PUT_TENANT,
        ]) {
            rmSync(join(configFolder, tenantId), {
                recursive: true,
                force: true,
            });
        }
        const folder = join(configFolder, FOLDER_TENANT);
        const write = (path: string, document: unknown) => {
            mkdirSync(join(path, ".."), { recursive: true });
            writeFileSync(path, JSON.stringify(document));
        };
        write(join(folder, "info.json"), {
            $schema: schemaUrl("Tenant"),
            metadata: { generation: 1 },
            spec: { name: FOLDER_TENANT },
        });
        write(join(folder, "clients", "admin.json"), {
            $schema: schemaUrl("Client"),
            metadata: { generation: 1 },
            spec: {
                clientId: `${FOLDER_TENANT}-admin`,
                secret: CLIENT_SECRET,
                roles: ["tenant:admin"],
            },
        });
        const providers = [
            {
                id: "folder-vault",
                type: "vault",
                description: `Vault in \${${FOLDER_VARIABLE}}`,
                vaultUrl: "https://vault.example.com",
                vaultToken: FOLDER_SECRET,
            },
            {
                id: "folder-env-vault",
                type: "vault",
                vaultUrl: "https://vault.example.com",
                // A whole ${NAME} in a credential is a reference.
                vaultToken: `\${${FOLDER_TOKEN_VARIABLE}}`,
            },
        ];
        write(join(folder, "kms.json"), {
            $schema: schemaUrl("KmsConfig"),
            metadata: { generation: 1 },
            spec: { providers },
        });
        await restart("upsert");

        expect((await stored(FOLDER_TENANT)).config?.providers).toEqual([
            providers[0],
            {
                ...providers[1],
                vaultToken: `\${env:${FOLDER_TOKEN_VARIABLE}}`,
            },
        ]);
        const row = await rawRow(FOLDER_TENANT);
        expect(String(row?.config)).toContain(`\${${FOLDER_VARIABLE}}`);
        expect(String(row?.config)).not.toContain(environment[FOLDER_VARIABLE]);
        expect(String(row?.config)).not.toContain(FOLDER_SECRET);
        // A startup import is no one-time import of a 10.x file.
        expect(row?.fileImportedAt).toBeNull();

        const read = await (await api(FOLDER_TENANT))
            .get("/key-chain/providers/config")
            .expect(200);
        expect(read.body.tenantConfig.providers[0]).toMatchObject({
            description: `Vault in \${${FOLDER_VARIABLE}}`,
            vaultToken: "<redacted>",
        });
        expect(JSON.stringify(read.body)).not.toContain(FOLDER_SECRET);
        expect(JSON.stringify(read.body)).not.toContain(
            environment[FOLDER_TOKEN_VARIABLE],
        );
    });

    test("a startup import keeps a host-bound provider stored before 11.0 unchanged, and refuses a new or changed one", async () => {
        const writeFolder = (tenantId: string, providers: unknown[]) => {
            const folder = join(configFolder, tenantId);
            const write = (path: string, document: unknown) => {
                mkdirSync(join(path, ".."), { recursive: true });
                writeFileSync(path, JSON.stringify(document));
            };
            write(join(folder, "info.json"), {
                $schema: schemaUrl("Tenant"),
                metadata: { generation: 1 },
                spec: { name: tenantId },
            });
            write(join(folder, "clients", "admin.json"), {
                $schema: schemaUrl("Client"),
                metadata: { generation: 1 },
                spec: {
                    clientId: `${tenantId}-admin`,
                    secret: CLIENT_SECRET,
                    roles: ["tenant:admin"],
                },
            });
            write(join(folder, "kms.json"), {
                $schema: schemaUrl("KmsConfig"),
                metadata: { generation: 1 },
                spec: { providers },
            });
        };
        // What the one-time import stored for HOST_TENANT.
        const kept = (await stored(HOST_TENANT)).config;
        expect(kept?.providers.map((p) => p.id)).toEqual([
            "hsm",
            "aws",
            "own-db",
        ]);
        writeFolder(HOST_TENANT, kept?.providers ?? []);
        // A new tenant folder may not bring one in through its plan.
        const newTenant = "kms-db-host-folder";
        writeFolder(newTenant, [
            {
                id: "hsm",
                type: "pkcs11",
                library: "/usr/lib/e2e-pkcs11.so",
                slot: 0,
                pin: "1234",
            },
        ]);
        await restart("upsert");

        // The unchanged provider passes the plan: the folder applies, so
        // its client signs in.
        expect((await stored(HOST_TENANT)).config).toEqual(kept);
        clients.delete(HOST_TENANT);
        await (await api(HOST_TENANT))
            .get("/key-chain/providers/config")
            .expect(200);
        // The new one blocks the folder plan of the new tenant; the one-time
        // import, which runs for a tenant whose plan did not apply, keeps the
        // file as it is, with the provider blocked.
        expect((await rawRow(newTenant))?.fileImportedAt).not.toBeNull();
        await expect(
            app.get(KmsProviderRegistry).resolve("hsm", newTenant),
        ).rejects.toThrow("is a pkcs11 provider");

        // Changed, it is refused too, and the stored one stays.
        writeFolder(
            HOST_TENANT,
            (kept?.providers ?? []).map((provider) =>
                provider.id === "hsm"
                    ? { ...provider, library: "/app/config/uploads/3f1c2b7e" }
                    : provider,
            ),
        );
        await restart("upsert");
        expect((await stored(HOST_TENANT)).config).toEqual(kept);
        rmSync(join(configFolder, HOST_TENANT), {
            recursive: true,
            force: true,
        });
        rmSync(join(configFolder, newTenant), { recursive: true, force: true });
    });
});
