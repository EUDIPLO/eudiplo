import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AllExceptionsFilter } from "../../src/all-exceptions.filter.js";
import { AppModule } from "../../src/app.module.js";
import { Role } from "../../src/auth/roles/role.enum.js";
import { KeyChainType } from "../../src/crypto/key/dto/key-chain-create.dto.js";
import { createAppValidationPipe } from "../../src/shared/common/zod/zod-schema.util.js";
import { mockKms, startKmsServer } from "../shared/http-kms-mock.js";
import { getToken } from "../utils.js";

/**
 * A credential of a tenant's own KMS provider names a secret of the tenant
 * (`{ "secretRef": … }`): the secret's uses and destinations decide, when
 * the configuration is stored and at every key operation.
 */
describe("KMS credentials that name a secret of the tenant", () => {
    const tenantId = "kmsnamed";
    const secretId = "kms-token";
    let app: INestApplication;
    let kmsServer: Server;
    let baseUrl: string;
    let configFolder: string;
    let authorization: string;

    const api = () => request(app.getHttpServer());
    const secret = (value: string, destinations: string[]) => ({
        uses: ["KmsConfig:providers.*.auth.token"],
        destinations,
        source: { type: "stored", value },
    });
    const config = () => ({
        defaultProvider: "own-db",
        providers: [
            { id: "own-db", type: "db" },
            {
                id: "own-kms",
                type: "http",
                baseUrl,
                auth: { type: "bearer", token: { secretRef: secretId } },
                algorithms: ["ES256"],
            },
        ],
    });
    const putConfig = () =>
        api()
            .put("/key-chain/providers/config")
            .set("Authorization", authorization)
            .send(config());
    const createKeyChain = () =>
        api().post("/key-chain").set("Authorization", authorization).send({
            type: KeyChainType.Standalone,
            usageType: "attestation",
            kmsProvider: "own-kms",
            description: "Key in the tenant's KMS",
        });

    beforeAll(async () => {
        ({ server: kmsServer, baseUrl } = await startKmsServer());
        configFolder = mkdtempSync(join(tmpdir(), "eudiplo-kms-named-"));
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

        const settings = app.get(ConfigService);
        authorization = `Bearer ${await getToken(
            app,
            settings.getOrThrow<string>("AUTH_CLIENT_ID"),
            settings.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            tenantId,
            [Role.TenantAdmin, Role.Keys, Role.KeysExport, Role.Secrets],
        )}`;
    });

    afterAll(async () => {
        await app?.close();
        await new Promise<void>((resolve) => kmsServer?.close(() => resolve()));
        rmSync(configFolder, { recursive: true, force: true });
    });

    it("refuses a provider that names a secret the tenant does not have", async () => {
        const response = await putConfig().expect(400);
        expect(response.body.message).toContain(
            "providers[1] ('own-kms').auth.token: the tenant has no secret 'kms-token'",
        );
    });

    it("sends the secret's value to the KMS, a replaced value without a restart, and shows the secretRef", async () => {
        const origin = new URL(baseUrl).origin;
        await api()
            .post("/secrets")
            .set("Authorization", authorization)
            .send({ id: secretId, ...secret("first-token", [origin]) })
            .expect(201);

        const stored = await putConfig().expect(200);
        expect(stored.body.tenantConfig.providers[1].auth.token).toEqual({
            secretRef: secretId,
        });

        mockKms.lastAuthorization = undefined;
        await createKeyChain().expect(201);
        expect(mockKms.lastAuthorization).toBe("Bearer first-token");

        await api()
            .put(`/secrets/${secretId}`)
            .set("Authorization", authorization)
            .send(secret("second-token", [origin]))
            .expect(200);
        mockKms.lastAuthorization = undefined;
        await createKeyChain().expect(201);
        expect(mockKms.lastAuthorization).toBe("Bearer second-token");
    });

    it("keeps a named secret from deletion and lists the provider", async () => {
        const shown = await api()
            .get(`/secrets/${secretId}`)
            .set("Authorization", authorization)
            .expect(200);
        expect(shown.body.usedBy).toEqual([
            {
                kind: "KmsConfig",
                id: "own-kms",
                description: "KMS provider 'own-kms'",
            },
        ]);

        const refused = await api()
            .delete(`/secrets/${secretId}`)
            .set("Authorization", authorization)
            .expect(409);
        expect(refused.body.message).toContain("KMS provider 'own-kms'");
    });

    it("exports the secretRef as written, with no requirement for it", async () => {
        const exported = await api()
            .get("/config-bundles/resources/KmsConfig/kms/document")
            .set("Authorization", authorization)
            .expect(200);
        const document = exported.body.document ?? exported.body;
        expect(document.spec.providers[1].auth.token).toEqual({
            secretRef: secretId,
        });
        expect(JSON.stringify(exported.body)).not.toContain("second-token");
    });

    it("fails the key operation once the secret no longer allows the KMS's address, sending nothing", async () => {
        await api()
            .put(`/secrets/${secretId}`)
            .set("Authorization", authorization)
            .send(secret("second-token", ["https://other.example"]))
            .expect(200);
        mockKms.lastAuthorization = undefined;

        const response = await createKeyChain();

        expect(response.status).toBe(409);
        expect(response.body.message).toContain("KMS provider 'own-kms'");
        expect(JSON.stringify(response.body)).not.toContain("second-token");
        expect(mockKms.lastAuthorization).toBeUndefined();
    });

    it("applies a bundle that defines a secret and names it in a KMS provider, into a new tenant", async () => {
        const exported = (
            await api()
                .get("/config-bundles/export")
                .set("Authorization", authorization)
                .expect(200)
        ).body;
        // The export keeps the secretRef as written and asks for no value.
        expect(
            exported.manifest.requirements.filter(
                (requirement: { resource: { kind: string } }) =>
                    requirement.resource.kind === "KmsConfig",
            ),
        ).toEqual([]);
        const kindOf = (document: { $schema: string }) =>
            document.$schema.includes("/KmsConfig") ? "KmsConfig" : "Secret";
        const documents = exported.documents
            .filter(
                (document: { $schema: string; spec: { id?: string } }) =>
                    document.$schema.includes("/KmsConfig") ||
                    (document.$schema.includes("/Secret") &&
                        document.spec.id === secretId),
            )
            .map((document: { $schema: string; spec: object }) =>
                kindOf(document) === "Secret"
                    ? {
                          ...document,
                          spec: {
                              ...document.spec,
                              ...secret("bundle-token", [
                                  new URL(baseUrl).origin,
                              ]),
                          },
                      }
                    : document,
            );
        expect(documents.map(kindOf).sort()).toEqual(["KmsConfig", "Secret"]);
        const bundle = {
            manifest: {
                ...exported.manifest,
                resources: documents.map(
                    (document: { $schema: string; spec: { id?: string } }) => ({
                        ...exported.manifest.resources.find(
                            (entry: { kind: string; id: string }) =>
                                entry.kind === kindOf(document) &&
                                entry.id === (document.spec.id ?? "kms"),
                        ),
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
        const settings = app.get(ConfigService);
        const target = `Bearer ${await getToken(
            app,
            settings.getOrThrow<string>("AUTH_CLIENT_ID"),
            settings.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            "kmsbundle",
            [Role.TenantAdmin, Role.Keys, Role.KeysExport, Role.Secrets],
        )}`;

        const planned = await api()
            .post("/config-bundles/plan?mode=upsert")
            .set("Authorization", target)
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
            .set("Authorization", target)
            .send(bundle);
        expect(applied.status, JSON.stringify(applied.body)).toBe(201);

        const stored = await api()
            .get("/key-chain/providers/config")
            .set("Authorization", target)
            .expect(200);
        expect(stored.body.tenantConfig.providers[1].auth.token).toEqual({
            secretRef: secretId,
        });
        mockKms.lastAuthorization = undefined;
        await api()
            .post("/key-chain")
            .set("Authorization", target)
            .send({
                type: KeyChainType.Standalone,
                usageType: "attestation",
                kmsProvider: "own-kms",
                description: "Key in the tenant's KMS",
            })
            .expect(201);
        expect(mockKms.lastAuthorization).toBe("Bearer bundle-token");
    });
});
