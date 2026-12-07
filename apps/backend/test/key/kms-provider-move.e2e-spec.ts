import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INestApplication } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import request from "supertest";
import { In, type Repository } from "typeorm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { AuditLogService } from "../../src/audit-log/audit-log.service.js";
import { Role } from "../../src/auth/roles/role.enum.js";
import { KeyChainType } from "../../src/crypto/key/dto/key-chain-create.dto.js";
import { KeyChainEntity } from "../../src/crypto/key/entities/key-chain.entity.js";
import { KmsTenantProviderStore } from "../../src/crypto/key/kms/kms-tenant-provider.store.js";
import type { KmsConfig } from "../../src/crypto/key/schemas/kms-config.schema.js";
import { createAppValidationPipe } from "../../src/shared/common/zod/zod-schema.util.js";
import { documentsBundle } from "../shared/config-bundle.js";
import { startKmsServer } from "../shared/http-kms-mock.js";
import { getTenantAdminToken } from "../utils.js";

/**
 * Two tenants each had a host-bound provider `hsm` of their own under 10.x.
 * The global kms.json holds one provider per `id`, so the operator gives
 * the second tenant a catalogue provider `hsm-globex` and moves its key
 * chains there with `POST /tenant/{id}/kms-providers/hsm/move`.
 */
describe("Moving a tenant's key chains to another KMS provider (e2e)", () => {
    const TENANT = "kms-move-globex";
    const OTHER = "kms-move-acme";
    const TARGET = "hsm-globex";
    const SHARED = "hsm-shared";
    let app: INestApplication;
    let kms: Awaited<ReturnType<typeof startKmsServer>>;
    let folder: string;
    let operatorToken: string;
    let tenantToken: string;
    const originalFolder = process.env.FOLDER;

    /** A 10.x provider with the host's mTLS files: blocked since 11.0. */
    const blockedHsm = () => ({
        id: "hsm",
        type: "http",
        baseUrl: kms.baseUrl,
        auth: {
            type: "mtls",
            certFile: "/etc/eudiplo/tls/client.crt",
            keyFile: "/etc/eudiplo/tls/client.key",
        },
    });
    const keyChains = () =>
        app.get<Repository<KeyChainEntity>>(getRepositoryToken(KeyChainEntity));
    const api = (token: string) => {
        const server = request(app.getHttpServer());
        const auth = { Authorization: `Bearer ${token}` };
        return {
            get: (path: string) => server.get(path).set(auth),
            post: (path: string) => server.post(path).set(auth),
            put: (path: string) => server.put(path).set(auth),
        };
    };
    const move = (token: string, tenant: string, from: string, to: string) =>
        api(token)
            .post(`/tenant/${tenant}/kms-providers/${from}/move`)
            .send({ to });

    /**
     * Key chains of the tenant whose keys sit in the mock KMS, as a 10.x
     * instance stored them on the tenant's own provider `hsm`: created on
     * the target, whose server is the same, then pointed at `hsm`.
     */
    const legacyKeyChains = async (count: number): Promise<string[]> => {
        const ids: string[] = [];
        for (let index = 0; index < count; index++) {
            const created = await api(tenantToken)
                .post("/key-chain")
                .send({
                    type: KeyChainType.Standalone,
                    usageType: "access",
                    kmsProvider: TARGET,
                })
                .expect(201);
            ids.push(created.body.id);
        }
        await keyChains().update(
            { tenantId: TENANT, id: In(ids) },
            { kmsProvider: "hsm" },
        );
        return ids.sort();
    };

    beforeAll(async () => {
        kms = await startKmsServer();
        // Its own data folder: other suites remove the shared database.
        folder = mkdtempSync(join(tmpdir(), "eudiplo-kms-provider-move-"));
        process.env.FOLDER = folder;
        writeFileSync(
            join(folder, "kms.json"),
            JSON.stringify({
                providers: [
                    { id: "db", type: "db" },
                    {
                        id: TARGET,
                        type: "http",
                        baseUrl: kms.baseUrl,
                        tenants: [TENANT],
                    },
                    {
                        id: SHARED,
                        type: "http",
                        baseUrl: kms.baseUrl,
                        tenants: [TENANT, OTHER],
                    },
                ],
            }),
        );
        const moduleFixture = await Test.createTestingModule({
            imports: [
                ConfigModule.forRoot({
                    isGlobal: true,
                    load: [
                        () => ({
                            FOLDER: folder,
                            CONFIG_FOLDER: folder,
                            CONFIG_IMPORT_MODE: "disabled",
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
        const clientId = configService.getOrThrow<string>("AUTH_CLIENT_ID");
        const clientSecret =
            configService.getOrThrow<string>("AUTH_CLIENT_SECRET");
        operatorToken = (
            await request(app.getHttpServer())
                .post("/api/oauth2/token")
                .send({
                    grant_type: "client_credentials",
                    client_id: clientId,
                    client_secret: clientSecret,
                })
                .expect(201)
        ).body.access_token;
        tenantToken = await getTenantAdminToken(
            app,
            clientId,
            clientSecret,
            TENANT,
            [Role.Keys, Role.KeysExport],
        );
        await getTenantAdminToken(app, clientId, clientSecret, OTHER);
    });

    afterAll(async () => {
        await app?.close();
        await new Promise<void>((resolve) => kms.server.close(() => resolve()));
        rmSync(folder, { recursive: true, force: true });
        if (originalFolder === undefined) delete process.env.FOLDER;
        else process.env.FOLDER = originalFolder;
    });

    test("moves the key chains of a blocked provider of the tenant's own to a catalogue provider with another id, which then signs", async () => {
        const ids = await legacyKeyChains(2);
        await app.get(KmsTenantProviderStore).replace(TENANT, {
            defaultProvider: "hsm",
            providers: [{ id: "db", type: "db" }, blockedHsm()],
        } as KmsConfig);

        // Blocked: the key operations fail with the reason.
        const before = await api(tenantToken)
            .get(`/key-chain/${ids[0]}/csr`)
            .expect(400);
        expect(before.body.message).toContain("hsm");

        // A tenant administrator may not decide where its key names are
        // looked up.
        await move(tenantToken, TENANT, "hsm", TARGET).expect(403);

        const moved = await move(operatorToken, TENANT, "hsm", TARGET).expect(
            200,
        );
        expect(moved.body).toEqual({ from: "hsm", to: TARGET, keyChains: ids });

        const rows = await keyChains().find({
            where: { tenantId: TENANT, id: In(ids) },
        });
        expect(rows.map((row) => row.kmsProvider)).toEqual([TARGET, TARGET]);
        // The same keys sign through the target.
        for (const id of ids)
            await api(tenantToken).get(`/key-chain/${id}/csr`).expect(200);

        // The source and its defaultProvider stay until the operator
        // removes them.
        const stored = await app.get(KmsTenantProviderStore).read(TENANT);
        expect(stored.config?.defaultProvider).toBe("hsm");
        expect(stored.config?.providers.map((p) => p.id)).toEqual([
            "db",
            "hsm",
        ]);

        const [entry] = await app
            .get(AuditLogService)
            .listByTenant(
                TENANT,
                { actionType: ["key_chain_provider_moved"] },
                10,
            );
        expect(entry).toMatchObject({
            actionType: "key_chain_provider_moved",
            before: { kmsProvider: "hsm" },
            after: { kmsProvider: TARGET, keyChains: ids },
        });
    });

    // Uses the key chains the first test moved.
    test("a plan refuses a key chain document that still names the blocked provider", async () => {
        const [row] = await keyChains().find({
            where: { tenantId: TENANT, kmsProvider: TARGET },
            order: { id: "ASC" },
        });
        const document = (provider: string) =>
            documentsBundle(TENANT, [
                {
                    kind: "KeyChain",
                    id: row.id,
                    path: `key-chains/${row.id}.json`,
                    spec: {
                        id: row.id,
                        usageType: "access",
                        description: "changed in the file",
                        keySource: {
                            type: "external-reference",
                            provider,
                            externalKeyId: row.externalKeyId,
                            publicJwk: row.activeJwk,
                        },
                    },
                },
            ]);
        const plan = (provider: string) =>
            api(tenantToken)
                .post("/config-bundles/plan?mode=upsert")
                .send(document(provider))
                .expect((res) =>
                    expect(res.status, JSON.stringify(res.body)).toBe(201),
                );

        const stale = await plan("hsm");
        expect(stale.body.applicable).toBe(false);
        expect(stale.body.issues).toContainEqual(
            expect.objectContaining({
                severity: "error",
                code: "KMS_PROVIDER_BLOCKED",
                resource: { kind: "KeyChain", id: row.id },
            }),
        );

        // Without a provider, the document uses the tenant's default,
        // which still names the blocked source.
        const { privateKey } = await crypto.subtle.generateKey(
            { name: "ECDSA", namedCurve: "P-256" },
            true,
            ["sign", "verify"],
        );
        const withoutProvider = await api(tenantToken)
            .post("/config-bundles/plan?mode=upsert")
            .send(
                documentsBundle(TENANT, [
                    {
                        kind: "KeyChain",
                        id: row.id,
                        path: `key-chains/${row.id}.json`,
                        spec: {
                            id: row.id,
                            usageType: "access",
                            keySource: {
                                type: "private-jwk",
                                jwk: await (async () => {
                                    const { kty, crv, x, y, d } =
                                        await crypto.subtle.exportKey(
                                            "jwk",
                                            privateKey,
                                        );
                                    return { kty, crv, x, y, d };
                                })(),
                            },
                        },
                    },
                ]),
            )
            .expect(201);
        expect(withoutProvider.body.issues).toContainEqual(
            expect.objectContaining({
                severity: "error",
                code: "KMS_PROVIDER_BLOCKED",
            }),
        );

        // Another provider that can be used: a warning only.
        const shared = await plan(SHARED);
        expect(shared.body.issues).toContainEqual(
            expect.objectContaining({
                severity: "warning",
                code: "KEY_CHAIN_PROVIDER_CHANGED",
                resource: { kind: "KeyChain", id: row.id },
            }),
        );

        // A bundle with the tenant's kms.json: judged by the file it writes.
        const withKmsConfig = (providers: unknown[], provider: string) =>
            api(tenantToken)
                .post("/config-bundles/plan?mode=upsert")
                .send(
                    documentsBundle(TENANT, [
                        {
                            kind: "KmsConfig",
                            id: "kms",
                            path: "kms.json",
                            spec: { providers },
                        },
                        {
                            kind: "KeyChain",
                            id: row.id,
                            path: `key-chains/${row.id}.json`,
                            spec: {
                                id: row.id,
                                usageType: "access",
                                description: "changed in the file",
                                keySource: {
                                    type: "external-reference",
                                    provider,
                                    externalKeyId: row.externalKeyId,
                                    publicJwk: row.activeJwk,
                                },
                            },
                        },
                    ]),
                )
                .expect(201);
        const codes = (body: { issues: { code: string }[] }) =>
            body.issues.map((issue) => issue.code);
        expect(
            codes(
                (
                    await withKmsConfig(
                        [{ id: "db", type: "db" }, blockedHsm()],
                        "hsm",
                    )
                ).body,
            ),
        ).toContain("KMS_PROVIDER_BLOCKED");
        expect(
            codes(
                (await withKmsConfig([{ id: "db", type: "db" }], "hsm")).body,
            ),
        ).not.toContain("KMS_PROVIDER_BLOCKED");

        const updated = await plan(TARGET);
        expect(
            [...updated.body.issues, ...updated.body.items[0].issues].map(
                (issue: { code: string }) => issue.code,
            ),
        ).not.toContain("KMS_PROVIDER_BLOCKED");
        expect(updated.body.items[0].action).toBe("update");
    });

    test("refuses a source that is not the tenant's own, and a target the rules refuse, and moves nothing", async () => {
        const cases: [string, string, number, RegExp][] = [
            // Key chains on a catalogue provider stay on it.
            [SHARED, TARGET, 404, /no KMS provider 'hsm-shared' of its own/],
            ["nope", TARGET, 404, /no KMS provider 'nope' of its own/],
            ["hsm", SHARED, 400, /whose tenants list only/],
            ["hsm", "nope", 400, /whose tenants list only/],
            ["hsm", "db", 400, /whose tenants list only/],
            ["db", TARGET, 400, /same type/],
            ["hsm", "hsm", 400, /is the source/],
        ];
        const before = await keyChains().find({ where: { tenantId: TENANT } });
        for (const [from, to, status, message] of cases) {
            const res = await move(operatorToken, TENANT, from, to).expect(
                status,
            );
            expect(res.body.message, `${from} -> ${to}`).toMatch(message);
        }
        await move(operatorToken, "no-such-tenant", "hsm", TARGET).expect(404);
        await api(operatorToken)
            .post(`/tenant/${TENANT}/kms-providers/hsm/move`)
            .send({})
            .expect(400);
        expect(await keyChains().find({ where: { tenantId: TENANT } })).toEqual(
            before,
        );
    });

    // After the move of the first test.
    test("the tenant removes the source with PUT once no key chain uses it", async () => {
        await api(tenantToken)
            .put("/key-chain/providers/config")
            .send({ providers: [{ id: "db", type: "db" }] })
            .expect(200);
    });
});
