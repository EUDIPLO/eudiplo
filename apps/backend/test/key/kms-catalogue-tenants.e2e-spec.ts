import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INestApplication, Logger } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { Role } from "../../src/auth/roles/role.enum.js";
import { KeyChainType } from "../../src/crypto/key/dto/key-chain-create.dto.js";
import { createAppValidationPipe } from "../../src/shared/common/zod/zod-schema.util.js";
import { startKmsServer } from "../shared/http-kms-mock.js";
import { getTenantAdminToken } from "../utils.js";

/**
 * The global kms.json is the operator's KMS catalogue: `tenants` gives the
 * provider `hsm` to one of two tenants only. The other tenant does not see it
 * in any lookup, and a tenant removed from `tenants` keeps its key chains,
 * whose key operations then fail with the reason.
 */
describe("KMS catalogue: providers assigned to tenants (e2e)", () => {
    const ASSIGNED = "kms-catalogue-assigned";
    const OTHER = "kms-catalogue-other";
    const HSM = "hsm";
    let app: INestApplication;
    let kms: Awaited<ReturnType<typeof startKmsServer>>;
    let configDir: string;
    let assignedToken: string;
    let otherToken: string;

    const api = (token: string) => {
        const server = request(app.getHttpServer());
        const auth = { Authorization: `Bearer ${token}` };
        return {
            get: (path: string) => server.get(path).set(auth),
            post: (path: string) => server.post(path).set(auth),
            put: (path: string) => server.put(path).set(auth),
        };
    };
    const writeCatalogue = (tenants: string[]) =>
        writeFileSync(
            join(configDir, "kms.json"),
            JSON.stringify({
                providers: [
                    { id: "db", type: "db" },
                    { id: HSM, type: "http", baseUrl: kms.baseUrl, tenants },
                ],
            }),
        );
    const start = async () => {
        const moduleFixture = await Test.createTestingModule({
            imports: [
                ConfigModule.forRoot({
                    isGlobal: true,
                    load: [() => ({ CONFIG_FOLDER: configDir })],
                }),
                AppModule,
            ],
        }).compile();
        app = moduleFixture.createNestApplication();
        app.useGlobalPipes(createAppValidationPipe());
        await app.init();
    };
    const providerNames = async (token: string) =>
        (
            await api(token).get("/key-chain/providers").expect(200)
        ).body.providers.map((provider: { name: string }) => provider.name);
    const createKeyChain = (token: string, kmsProvider: string) =>
        api(token).post("/key-chain").send({
            type: KeyChainType.Standalone,
            usageType: "access",
            kmsProvider,
        });

    beforeAll(async () => {
        kms = await startKmsServer();
        configDir = mkdtempSync(join(tmpdir(), "eudiplo-kms-catalogue-"));
        writeCatalogue([ASSIGNED]);
        await start();

        const configService = app.get(ConfigService);
        const clientId = configService.getOrThrow<string>("AUTH_CLIENT_ID");
        const clientSecret =
            configService.getOrThrow<string>("AUTH_CLIENT_SECRET");
        const roles = [Role.Keys, Role.KeysExport];
        assignedToken = await getTenantAdminToken(
            app,
            clientId,
            clientSecret,
            ASSIGNED,
            roles,
        );
        otherToken = await getTenantAdminToken(
            app,
            clientId,
            clientSecret,
            OTHER,
            roles,
        );
    });

    afterAll(async () => {
        await app?.close();
        await new Promise<void>((resolve) => kms.server.close(() => resolve()));
        rmSync(configDir, { recursive: true, force: true });
    });

    test("lists the provider only to the tenant it is assigned to", async () => {
        expect(await providerNames(assignedToken)).toEqual(["db", HSM]);
        expect(await providerNames(otherToken)).toEqual(["db"]);

        const health = await api(otherToken)
            .get("/key-chain/providers/health")
            .expect(200);
        expect(
            health.body.map(
                (provider: { providerId: string }) => provider.providerId,
            ),
        ).toEqual(["db"]);
    });

    test("shows the provider in the effective configuration without its tenants", async () => {
        const assigned = await api(assignedToken)
            .get("/key-chain/providers/config")
            .expect(200);
        const other = await api(otherToken)
            .get("/key-chain/providers/config")
            .expect(200);

        expect(
            assigned.body.effectiveConfig.providers.map(
                (provider: { id: string }) => provider.id,
            ),
        ).toEqual(["db", HSM]);
        expect(
            other.body.effectiveConfig.providers.map(
                (provider: { id: string }) => provider.id,
            ),
        ).toEqual(["db"]);
        expect(JSON.stringify([assigned.body, other.body])).not.toContain(
            "tenants",
        );
    });

    test("refuses a key chain on the provider for the other tenant as for an unknown provider", async () => {
        const refused = await createKeyChain(otherToken, HSM).expect(400);
        const unknown = await createKeyChain(otherToken, "nope").expect(400);

        expect(refused.body.message).toBe(
            unknown.body.message.replace("'nope'", `'${HSM}'`),
        );
    });

    test("refuses tenants in a tenant kms.json", async () => {
        const res = await api(otherToken)
            .put("/key-chain/providers/config")
            .send({
                providers: [
                    {
                        id: "own",
                        type: "http",
                        baseUrl: "https://kms.example.com",
                        tenants: [OTHER],
                    },
                ],
            })
            .expect(400);
        expect(res.body.message).toContain(
            "tenants is a setting of the global kms.json",
        );
    });

    test("keeps the key chains of a tenant removed from tenants, whose key operations fail with the reason", async () => {
        const created = await createKeyChain(assignedToken, HSM).expect(201);
        const id = created.body.id as string;
        await api(assignedToken).get(`/key-chain/${id}/csr`).expect(200);

        await app.close();
        writeCatalogue([OTHER]);
        const warned = vi.spyOn(Logger.prototype, "warn");
        try {
            await start();
            expect(warned).toHaveBeenCalledWith(
                expect.stringContaining(
                    `Key chain '${id}': KMS provider '${HSM}' of the global kms.json is not assigned to tenant '${ASSIGNED}'`,
                ),
            );
        } finally {
            warned.mockRestore();
        }

        expect(await providerNames(assignedToken)).toEqual(["db"]);
        const csr = await api(assignedToken)
            .get(`/key-chain/${id}/csr`)
            .expect(400);
        expect(csr.body.message).toContain(
            `KMS provider '${HSM}' of the global kms.json is not assigned to tenant '${ASSIGNED}'`,
        );
        // Nothing is deleted.
        await api(assignedToken).get(`/key-chain/${id}`).expect(200);
        expect(await providerNames(otherToken)).toEqual(["db", HSM]);
    });

    // Last: the KMS does not answer any more afterwards.
    test("does not tell a tenant why the health check of the provider failed", async () => {
        const { host } = new URL(kms.baseUrl);
        kms.server.closeAllConnections();
        await new Promise<void>((resolve) => kms.server.close(() => resolve()));
        const warned = vi.spyOn(Logger.prototype, "warn");
        try {
            const health = await api(otherToken)
                .get("/key-chain/providers/health")
                .expect(200);

            expect(health.body).toContainEqual({
                providerId: HSM,
                type: "http",
                ok: false,
                latencyMs: expect.any(Number),
                error: "the health check of this provider failed; the operator's log names the reason",
            });
            expect(health.text).not.toContain(host);
            expect(warned).toHaveBeenCalledWith(
                expect.stringMatching(
                    new RegExp(`KMS provider '${HSM}' failed: .*${host}`),
                ),
            );
        } finally {
            warned.mockRestore();
        }
    });
});
