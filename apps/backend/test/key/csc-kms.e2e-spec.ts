import {
    createHash,
    generateKeyPairSync,
    randomUUID,
    verify,
    X509Certificate,
} from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INestApplication } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { Test, TestingModule } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { DeviceRequest, IssuerSigned } from "@owf/mdoc";
import { compactVerify, decodeProtectedHeader, importX509 } from "jose";
import request from "supertest";
import type { Repository } from "typeorm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { SIGNING_ALG_SPECS } from "../../src/crypto/key/domain/signing-algs.js";
import { KeyChainType } from "../../src/crypto/key/dto/key-chain-create.dto.js";
import { KeyChainEntity } from "../../src/crypto/key/entities/key-chain.entity.js";
import type { CredentialConfiguration } from "../../src/issuer/configuration/credentials/domain/credential-configuration.js";
import { MdocIssuerService } from "../../src/issuer/configuration/credentials/issuer/mdoc-issuer/mdoc-issuer.service.js";
import { SdjwtvcIssuerService } from "../../src/issuer/configuration/credentials/issuer/sdjwtvc-issuer/sdjwtvc-issuer.service.js";
import type { SessionData } from "../../src/session/domain/session-data.js";
import { createAppValidationPipe } from "../../src/shared/common/zod/zod-schema.util.js";
import { buildIsoMdocDcApiTranscript } from "../../src/verifier/iso18013/cbor-request.js";
import { ResponseType } from "../../src/verifier/oid4vp/dto/presentation-request.dto.js";
import { mdocContext } from "../../src/verifier/presentations/mdoc-context.js";
import { getTenantAdminToken, getToken } from "../utils.js";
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

    test("credentials signed through CSC carry x5u and x5t#S256 of the served chain", async () => {
        const createRes = await request(app.getHttpServer())
            .post("/key-chain")
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                type: KeyChainType.Standalone,
                usageType: "attestation",
                kmsProvider: PROVIDER_ID,
                credentialHeaders: { x5u: true, thumbprint: true },
            })
            .expect(201);
        const keyChainId: string = createRes.body.id;
        const { tenantId } = await app
            .get<Repository<KeyChainEntity>>(getRepositoryToken(KeyChainEntity))
            .findOneByOrFail({ id: keyChainId });

        const credential = await app.get(SdjwtvcIssuerService).issue({
            credentialConfiguration: {
                id: "csc-pid",
                config: { format: "dc+sd-jwt" },
                vct: "urn:example:csc",
                keyChainId,
                fields: [],
            } as unknown as CredentialConfiguration,
            session: { id: randomUUID(), tenantId } as SessionData,
            claims: { given_name: "Erika" },
        });
        const jwt = credential.split("~")[0];
        const header = decodeProtectedHeader(jwt);
        const leafDer = Buffer.from(header.x5c![0], "base64");
        expect(header["x5t#S256"]).toBe(
            createHash("sha256").update(leafDer).digest("base64url"),
        );
        const served = await request(app.getHttpServer())
            .get(new URL(header.x5u!).pathname)
            .expect(200);
        expect(served.text).toContain(leafDer.toString("base64").slice(0, 40));
        const leafPem = served.text.match(
            /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/,
        )![0];
        // Signed by the CSC service with the key of the served certificate.
        await compactVerify(jwt, await importX509(leafPem, header.alg!));
    });

    test.each([PROVIDER_ID, "db"])(
        "ISO 18013-7 reader authentication signs through the %s provider of the access key chain",
        async (kmsProvider) => {
            const server = app.getHttpServer();
            const auth = `Bearer ${authToken}`;
            const origin = "https://reader.example";
            const keyChain = await request(server)
                .post("/key-chain")
                .set("Authorization", auth)
                .send({
                    type: KeyChainType.Standalone,
                    usageType: "access",
                    kmsProvider,
                    description: `${kmsProvider} reader auth`,
                })
                .expect(201);
            const keyChainId: string = keyChain.body.id;
            const keyRes = await request(server)
                .get(`/key-chain/${keyChainId}`)
                .set("Authorization", auth)
                .expect(200);

            const configId = `csc-reader-auth-${randomUUID()}`;
            await request(server)
                .post("/verifier/config")
                .set("Authorization", auth)
                .send({
                    id: configId,
                    description: "Reader authentication through CSC",
                    dcql_query: {
                        credentials: [
                            {
                                id: "mdl",
                                format: "mso_mdoc",
                                meta: {
                                    doctype_value: "org.iso.18013.5.1.mDL",
                                },
                                claims: [
                                    {
                                        path: [
                                            "org.iso.18013.5.1",
                                            "age_over_18",
                                        ],
                                    },
                                ],
                            },
                        ],
                    },
                    allowUntrustedIssuers: true,
                    readerAuth: true,
                    accessKeyChainId: keyChainId,
                    allowedOrigins: [origin],
                })
                .expect(201);

            p256SignRequests.length = 0;
            const offer = await request(server)
                .post("/verifier/offer")
                .set("Authorization", auth)
                .send({
                    response_type: ResponseType.ISO_18013_7,
                    requestId: configId,
                    expected_origin: origin,
                })
                .expect(201);

            // One signHash for the ReaderAuth of this request, none for db.
            expect(
                p256SignRequests.filter((r) => r.endpoint === "signHash"),
            ).toHaveLength(kmsProvider === PROVIDER_ID ? 1 : 0);

            const { device_request, encryption_info } = offer.body.org_iso_mdoc;
            const docRequest = DeviceRequest.decode(
                Buffer.from(device_request, "base64url"),
            ).docRequests[0];
            const { sessionTranscript } = await buildIsoMdocDcApiTranscript(
                encryption_info,
                origin,
            );
            // What the wallet checks: signed by the key of the certificate.
            await expect(
                docRequest.readerAuth!.verify(
                    {
                        readerAuthentication: {
                            sessionTranscript,
                            itemsRequest: docRequest.itemsRequest,
                        },
                        trustedCertificates: [
                            new Uint8Array(
                                new X509Certificate(
                                    keyRes.body.activeCertificate.pem,
                                ).raw,
                            ),
                        ],
                    },
                    mdocContext,
                ),
            ).resolves.not.toThrow();
        },
    );
    /**
     * Issues an mDOC with a new attestation key chain of `kmsProvider`
     * and returns it with the DER leaf of its x5chain. `signRequests` is
     * emptied once the key chain exists, so it then holds only the calls
     * for the mDOC.
     */
    async function issueMdoc(
        kmsProvider: string,
        signRequests: SignHashRequest[],
        credentialHeaders?: { x5u?: boolean; thumbprint?: boolean },
    ): Promise<{ issuerSigned: IssuerSigned; leafDer: Buffer }> {
        const createRes = await request(app.getHttpServer())
            .post("/key-chain")
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                type: KeyChainType.Standalone,
                usageType: "attestation",
                kmsProvider,
                ...(credentialHeaders ? { credentialHeaders } : {}),
            })
            .expect(201);
        const keyChainId: string = createRes.body.id;
        const { tenantId } = await app
            .get<Repository<KeyChainEntity>>(getRepositoryToken(KeyChainEntity))
            .findOneByOrFail({ id: keyChainId });
        signRequests.length = 0;
        const deviceKey = generateKeyPairSync("ec", {
            namedCurve: "P-256",
        }).publicKey.export({ format: "jwk" });

        const encoded = await app.get(MdocIssuerService).issue({
            credentialConfiguration: {
                id: "csc-mdoc",
                config: { format: "mso_mdoc", docType: "org.example.csc.1" },
                keyChainId,
                lifeTime: 24 * 3600,
                fields: [],
            } as unknown as CredentialConfiguration,
            deviceKey: deviceKey as never,
            session: { id: randomUUID(), tenantId } as SessionData,
            claims: { given_name: "Erika" },
        });
        const issuerSigned = IssuerSigned.fromEncodedForOid4Vci(encoded);
        const x5chain =
            issuerSigned.issuerAuth.unprotectedHeaders.headers?.get(33);
        const leaf = Array.isArray(x5chain) ? x5chain[0] : x5chain;
        return {
            issuerSigned,
            leafDer: Buffer.from(leaf as Uint8Array),
        };
    }

    /** Whether the IssuerAuth signature verifies with the leaf certificate. */
    function issuerAuthVerifies(
        issuerSigned: IssuerSigned,
        leafDer: Buffer,
        hash: "sha256" | "sha384",
    ): boolean {
        const auth = issuerSigned.issuerAuth;
        return verify(
            hash,
            auth.toBeSigned(),
            {
                key: new X509Certificate(leafDer).publicKey,
                dsaEncoding: "ieee-p1363",
            },
            auth.signature,
        );
    }

    test("mDOCs are signed through CSC: one signHash call per credential, also with x5u", async () => {
        const { issuerSigned, leafDer } = await issueMdoc(
            PROVIDER_ID,
            p256SignRequests,
            { x5u: true, thumbprint: true },
        );
        const signHashes = p256SignRequests.filter(
            (r) => r.endpoint === "signHash",
        );
        expect(signHashes).toHaveLength(1);
        expect(base64UrlOrBase64ToBuffer(signHashes[0].hashes[0])).toEqual(
            createHash("sha256")
                .update(issuerSigned.issuerAuth.toBeSigned())
                .digest(),
        );
        expect(issuerSigned.issuerAuth.protectedHeaders.headers?.has(35)).toBe(
            true,
        );
        expect(issuerAuthVerifies(issuerSigned, leafDer, "sha256")).toBe(true);
        expect(issuerSigned.getPrettyClaims("org.example.csc.1")).toEqual({
            given_name: "Erika",
        });
    });

    test("an mDOC of a P-384 CSC credential is signed with ES384", async () => {
        const { issuerSigned, leafDer } = await issueMdoc(
            P384_PROVIDER_ID,
            p384SignRequests,
        );
        expect(issuerSigned.issuerAuth.protectedHeaders.headers?.get(1)).toBe(
            -35,
        );
        expect(issuerAuthVerifies(issuerSigned, leafDer, "sha384")).toBe(true);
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

    test("a second tenant gets no key chain on a CSC provider another tenant uses", async () => {
        const configService = app.get(ConfigService);
        const otherToken = await getTenantAdminToken(
            app,
            configService.getOrThrow<string>("AUTH_CLIENT_ID"),
            configService.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            "csc-second",
        );
        const create = (token: string) =>
            request(app.getHttpServer())
                .post("/key-chain")
                .set("Authorization", `Bearer ${token}`)
                .send({
                    type: KeyChainType.Standalone,
                    usageType: "access",
                    kmsProvider: PROVIDER_ID,
                });
        // The first tenant has a key chain on the provider.
        await create(authToken).expect(201);
        p256SignRequests.length = 0;

        // Every key chain on the provider gets its one credential.
        const refused = await create(otherToken).expect(409);

        expect(refused.body.message).toContain(
            `KMS provider '${PROVIDER_ID}' has one key for all of its key chains`,
        );
        // Refused before anything is signed with the credential.
        expect(p256SignRequests).toEqual([]);
        const list = await request(app.getHttpServer())
            .get("/key-chain")
            .set("Authorization", `Bearer ${otherToken}`)
            .expect(200);
        expect(
            list.body.filter(
                (keyChain: { kmsProvider: string }) =>
                    keyChain.kmsProvider === PROVIDER_ID,
            ),
        ).toEqual([]);
        // The tenant that has key chains there still gets further ones.
        await create(authToken).expect(201);
    });
});
