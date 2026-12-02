import { mkdtempSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INestApplication } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { Test, TestingModule } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { SIGNING_ALG_SPECS } from "../../src/crypto/key/domain/signing-algs.js";
import { KeyChainType } from "../../src/crypto/key/dto/key-chain-create.dto.js";
import { createAppValidationPipe } from "../../src/shared/common/zod/zod-schema.util.js";
import { getToken } from "../utils.js";
import { createSelfSignedCa, expectCertificateSignedBy } from "../utils-ec.js";
import {
    base64UrlOrBase64ToBuffer,
    cscProvider,
    type SignHashRequest,
    startCscServer,
    stopServers,
} from "./csc-stub.js";

const PROVIDER_ID = "csc-test";

/** A CSC provider whose credential holds a P-384 key. */
const P384_PROVIDER_ID = "csc-p384";
/** A CSC provider that allows ES384 while its credential holds a P-256 key. */
const MISMATCH_PROVIDER_ID = "csc-p256-as-es384";

describe("Key Chain - CSC KMS adapter (e2e)", () => {
    let cscServers: Server[];
    let p256SignRequests: SignHashRequest[];
    let p384SignRequests: SignHashRequest[];
    let app: INestApplication;
    let authToken: string;

    beforeAll(async () => {
        const p256Server = await startCscServer();
        const ca = await createSelfSignedCa("ES384", "CSC P-384 Seal");
        const p384Server = await startCscServer(ca);
        cscServers = [p256Server.server, p384Server.server];
        p256SignRequests = p256Server.signRequests;
        p384SignRequests = p384Server.signRequests;

        const tmpConfigDir = mkdtempSync(
            join(tmpdir(), "eudiplo-csc-kms-test-"),
        );
        writeFileSync(
            join(tmpConfigDir, "kms.json"),
            JSON.stringify({
                defaultProvider: PROVIDER_ID,
                providers: [
                    { id: "db", type: "db" },
                    cscProvider(PROVIDER_ID, p256Server.baseUrl),
                    cscProvider(P384_PROVIDER_ID, p384Server.baseUrl, {
                        algorithms: ["ES384"],
                    }),
                    cscProvider(MISMATCH_PROVIDER_ID, p256Server.baseUrl, {
                        algorithms: ["ES384"],
                    }),
                ],
            }),
        );

        const moduleFixture: TestingModule = await Test.createTestingModule({
            imports: [
                ConfigModule.forRoot({
                    isGlobal: true,
                    load: [() => ({ CONFIG_FOLDER: tmpConfigDir })],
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
        authToken = await getToken(app, clientId, clientSecret);
    });

    afterAll(async () => {
        await app?.close();
        await stopServers(cscServers ?? []);
    });

    test("csc provider is listed with expected capabilities", async () => {
        const res = await request(app.getHttpServer())
            .get("/key-chain/providers")
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);

        const provider = res.body.providers.find(
            (p: { name: string }) => p.name === PROVIDER_ID,
        );

        expect(provider).toBeDefined();
        expect(provider.type).toBe("csc");
        expect(provider.capabilities.canCreate).toBe(true);
        expect(provider.capabilities.canImport).toBe(false);
        expect(provider.capabilities.canDelete).toBe(false);
    });

    test("csc provider health check passes", async () => {
        const res = await request(app.getHttpServer())
            .get("/key-chain/providers/health")
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);

        const providerHealth = res.body.find(
            (p: { providerId: string }) => p.providerId === PROVIDER_ID,
        );

        expect(providerHealth).toBeDefined();
        expect(providerHealth.ok).toBe(true);
    });

    test("create key chain with CSC provider", async () => {
        const createRes = await request(app.getHttpServer())
            .post("/key-chain")
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                type: KeyChainType.Standalone,
                usageType: "access",
                kmsProvider: PROVIDER_ID,
                description: "csc kms e2e test",
            })
            .expect(201);

        const keyChainId: string = createRes.body.id;
        expect(keyChainId).toBeDefined();

        const keyRes = await request(app.getHttpServer())
            .get(`/key-chain/${keyChainId}`)
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);

        expect(keyRes.body.kmsProvider).toBe(PROVIDER_ID);
        expect(keyRes.body.activePublicKey.kty).toBe("EC");

        expect(keyRes.body.activeCertificate).toBeDefined();
        // The self-signed certificate was signed through signHash.
        expectCertificateSignedBy(keyRes.body.activeCertificate.pem, "ES256");
    });

    test("creates an ES384 key chain from a P-384 credential with SHA-384 OIDs", async () => {
        const providers = await request(app.getHttpServer())
            .get("/key-chain/providers")
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(
            providers.body.providers.find(
                (p: { name: string }) => p.name === P384_PROVIDER_ID,
            ).capabilities,
        ).toMatchObject({ supportedAlgs: ["ES384"], defaultAlg: "ES384" });

        p384SignRequests.length = 0;
        const createRes = await request(app.getHttpServer())
            .post("/key-chain")
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                type: KeyChainType.Standalone,
                usageType: "attestation",
                kmsProvider: P384_PROVIDER_ID,
            })
            .expect(201);

        const keyRes = await request(app.getHttpServer())
            .get(`/key-chain/${createRes.body.id}`)
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(keyRes.body.alg).toBe("ES384");
        expect(keyRes.body.activePublicKey.crv).toBe("P-384");
        // The self-signed certificate was signed through signHash.
        expectCertificateSignedBy(keyRes.body.activeCertificate.pem, "ES384");

        const { hashOid, signatureOid } = SIGNING_ALG_SPECS.ES384;
        const endpoints = p384SignRequests.map((r) => r.endpoint);
        expect(endpoints).toContain("authorize");
        expect(endpoints).toContain("signHash");
        for (const signRequest of p384SignRequests) {
            expect(signRequest).toMatchObject(
                signRequest.endpoint === "signHash"
                    ? { hashAlgorithmOID: hashOid, signAlgo: signatureOid }
                    : { hashAlgorithmOID: hashOid },
            );
            expect(
                base64UrlOrBase64ToBuffer(signRequest.hashes[0]),
            ).toHaveLength(48);
        }
    });

    test("rejects a P-256 credential for ES384", async () => {
        p256SignRequests.length = 0;
        const res = await request(app.getHttpServer())
            .post("/key-chain")
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                type: KeyChainType.Standalone,
                usageType: "attestation",
                kmsProvider: MISMATCH_PROVIDER_ID,
                alg: "ES384",
            });
        expect(res.status).toBe(500);

        const list = await request(app.getHttpServer())
            .get("/key-chain")
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(
            list.body.filter(
                (keyChain: { kmsProvider: string }) =>
                    keyChain.kmsProvider === MISMATCH_PROVIDER_ID,
            ),
        ).toEqual([]);
        // Refused when the credential's key is read, before anything is signed.
        expect(p256SignRequests).toEqual([]);
    });
});
