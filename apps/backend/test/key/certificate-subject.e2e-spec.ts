import { webcrypto } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import * as x509 from "@peculiar/x509";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { KeyChainType } from "../../src/crypto/key/dto/key-chain-create.dto.js";
import { KeyUsageType } from "../../src/crypto/key/types/key-usage-type.js";

describe("Certificate subject (e2e)", () => {
    let app: INestApplication;
    let authToken: string;

    beforeAll(async () => {
        x509.cryptoProvider.set(webcrypto as unknown as Crypto);
        vi.stubEnv("CERTIFICATE_SUBJECT_COUNTRY", "AT");
        vi.stubEnv("CERTIFICATE_SUBJECT_ORGANIZATION", "Example Agency");
        // ConfigModule captures the environment when it is imported.
        vi.resetModules();
        const { AppModule } = await import("../../src/app.module.js");
        const { createAppValidationPipe } = await import(
            "../../src/shared/common/zod/zod-schema.util.js"
        );
        const { getToken } = await import("../utils.js");
        const module = await Test.createTestingModule({
            imports: [AppModule],
        }).compile();
        app = module.createNestApplication();
        app.useGlobalPipes(createAppValidationPipe());
        await app.init();
        const config = app.get(ConfigService);
        authToken = await getToken(
            app,
            config.getOrThrow<string>("AUTH_CLIENT_ID"),
            config.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            "certificate-subject-tenant",
        );
    }, 60_000);

    afterAll(async () => {
        await app?.close();
        vi.unstubAllEnvs();
    });

    test.each([
        [KeyUsageType.Attestation, KeyChainType.InternalChain],
        [KeyUsageType.Access, KeyChainType.Standalone],
    ])(
        "names the configured country and organization in %s certificates",
        async (usageType, type) => {
            const created = await request(app.getHttpServer())
                .post("/key-chain")
                .set("Authorization", `Bearer ${authToken}`)
                .send({ usageType, type, description: "Subject test" })
                .expect(201);
            const { body } = await request(app.getHttpServer())
                .get(`/key-chain/${created.body.id}`)
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            const pems: string[] = [
                body.activeCertificate.pem,
                body.rootCertificate?.pem,
            ].filter(Boolean);
            expect(pems).toHaveLength(
                type === KeyChainType.InternalChain ? 2 : 1,
            );
            for (const pem of pems) {
                const [first] = pem.match(
                    /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/,
                ) as RegExpMatchArray;
                const { subjectName } = new x509.X509Certificate(first);
                expect(subjectName.getField("C")).toEqual(["AT"]);
                expect(subjectName.getField("O")).toEqual(["Example Agency"]);
            }
        },
    );
});
