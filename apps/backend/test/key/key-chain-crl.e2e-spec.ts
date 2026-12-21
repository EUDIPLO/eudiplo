import { webcrypto } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test, TestingModule } from "@nestjs/testing";
import * as x509 from "@peculiar/x509";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { KeyChainType } from "../../src/crypto/key/dto/key-chain-create.dto.js";
import { KeyUsageType } from "../../src/crypto/key/types/key-usage-type.js";
import { createAppValidationPipe } from "../../src/shared/common/zod/zod-schema.util.js";
import { getToken } from "../utils.js";

const TENANT = "crl-tenant";

/** Parses a supertest response body as raw bytes. */
function binary(
    res: NodeJS.ReadableStream,
    callback: (error: Error | null, body: Buffer) => void,
) {
    const chunks: Buffer[] = [];
    res.on("data", (chunk: Buffer) => chunks.push(chunk));
    res.on("end", () => callback(null, Buffer.concat(chunks)));
}

describe("Key chain CRL (e2e)", () => {
    let app: INestApplication;
    let authToken: string;
    let publicUrl: string;

    beforeAll(async () => {
        x509.cryptoProvider.set(webcrypto as unknown as Crypto);
        const moduleFixture: TestingModule = await Test.createTestingModule({
            imports: [AppModule],
        }).compile();

        app = moduleFixture.createNestApplication();
        app.useGlobalPipes(createAppValidationPipe());
        await app.init();

        const configService = app.get(ConfigService);
        publicUrl = configService.getOrThrow<string>("PUBLIC_URL");
        authToken = await getToken(
            app,
            configService.getOrThrow<string>("AUTH_CLIENT_ID"),
            configService.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            TENANT,
        );
    });

    afterAll(async () => {
        await app?.close();
    });

    async function createKeyChain(
        usageType: KeyUsageType,
        type: KeyChainType,
    ): Promise<string> {
        const res = await request(app.getHttpServer())
            .post("/key-chain")
            .set("Authorization", `Bearer ${authToken}`)
            .send({ usageType, type, description: "CRL test key" })
            .expect(201);
        return res.body.id;
    }

    async function keyChainCertificates(id: string) {
        const res = await request(app.getHttpServer())
            .get(`/key-chain/${id}`)
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        const leafPem: string = res.body.activeCertificate.pem;
        return {
            leaf: new x509.X509Certificate(
                leafPem.match(
                    /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/,
                )![0],
            ),
            root: new x509.X509Certificate(res.body.rootCertificate.pem),
        };
    }

    test("serves the DER CRL that the document signer of an internal attestation chain names, signed by its CA", async () => {
        const id = await createKeyChain(
            KeyUsageType.Attestation,
            KeyChainType.InternalChain,
        );
        const { leaf, root } = await keyChainCertificates(id);
        const path = `/issuers/${TENANT}/key-chains/${id}/crl`;

        const distributionPoint = leaf.getExtension(
            x509.CRLDistributionPointsExtension,
        )?.distributionPoints[0]?.distributionPoint?.fullName?.[0]
            ?.uniformResourceIdentifier;
        expect(distributionPoint).toBe(
            `${publicUrl.replace(/\/+$/, "")}${path}`,
        );

        const res = await request(app.getHttpServer())
            .get(path)
            .buffer(true)
            .parse(binary)
            .expect(200)
            .expect("Content-Type", /application\/pkix-crl/)
            .expect("Cache-Control", "public, max-age=3600");

        const crl = new x509.X509Crl(res.body as Buffer);
        expect(Buffer.from(crl.issuerName.toArrayBuffer())).toEqual(
            Buffer.from(root.subjectName.toArrayBuffer()),
        );
        expect(crl.entries).toHaveLength(0);
        expect(crl.nextUpdate!.getTime()).toBeGreaterThan(Date.now());
        expect(await crl.verify({ publicKey: root.publicKey })).toBe(true);
    });

    test.each([
        [
            "a status list key chain",
            KeyUsageType.StatusList,
            KeyChainType.InternalChain,
        ],
        [
            "a standalone attestation key",
            KeyUsageType.Attestation,
            KeyChainType.Standalone,
        ],
    ])("answers 404 for %s", async (_label, usageType, type) => {
        const id = await createKeyChain(usageType, type);
        await request(app.getHttpServer())
            .get(`/issuers/${TENANT}/key-chains/${id}/crl`)
            .expect(404);
    });

    test("answers 404 for an unknown key chain or tenant", async () => {
        await request(app.getHttpServer())
            .get(`/issuers/${TENANT}/key-chains/unknown/crl`)
            .expect(404);
        await request(app.getHttpServer())
            .get("/issuers/no-such-tenant/key-chains/unknown/crl")
            .expect(404);
    });
});
