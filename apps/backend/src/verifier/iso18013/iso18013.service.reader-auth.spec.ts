import { webcrypto } from "node:crypto";
import { DeviceRequest } from "@owf/mdoc";
import * as x509 from "@peculiar/x509";
import { exportJWK } from "jose";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
    KMS_SIGNING_ALGS,
    signingAlgSpec,
} from "../../crypto/key/domain/signing-algs.js";
import { RecordPresentationEvidence } from "../presentations/application/record-presentation-evidence.js";
import { mdocContext } from "../presentations/mdoc-context.js";
import { buildIsoMdocDcApiTranscript } from "./cbor-request.js";
import { Iso18013Service } from "./iso18013.service.js";

/**
 * ISO 18013-7 reader authentication signs through the access key chain's
 * KMS provider: the key chain holds only the public key, as on an HSM, CSC,
 * AWS KMS, Vault or `http` provider, and `KeyChainService.signBytes` returns
 * the signature.
 */
describe.each(KMS_SIGNING_ALGS)(
    "Iso18013Service.createOffer reader authentication (%s)",
    (alg) => {
        const spec = signingAlgSpec(alg);
        const tenantId = "tenant-1";
        const keyChainId = "access-key";
        const origin = "https://origin.example";

        let keys: CryptoKeyPair;
        let publicJwk: Record<string, unknown>;
        let certPem: string;
        let otherCertPem: string;
        let encryptionJwk: Record<string, unknown>;

        let signBytes: ReturnType<typeof vi.fn>;
        let loggerError: ReturnType<typeof vi.fn>;
        let crt: string[];
        let service: Iso18013Service;

        async function selfSigned(pair: CryptoKeyPair): Promise<string> {
            const cert = await x509.X509CertificateGenerator.createSelfSigned({
                serialNumber: "01",
                name: "C=DE, CN=EUDIPLO Test Reader",
                notBefore: new Date(Date.now() - 60_000),
                notAfter: new Date(Date.now() + 3_600_000),
                signingAlgorithm: { name: "ECDSA", hash: spec.hash },
                keys: pair,
            });
            return cert.toString("pem");
        }

        beforeAll(async () => {
            x509.cryptoProvider.set(webcrypto as Crypto);
            const algorithm = { name: "ECDSA", namedCurve: spec.crv };
            keys = await webcrypto.subtle.generateKey(algorithm, true, [
                "sign",
                "verify",
            ]);
            publicJwk = (await exportJWK(keys.publicKey)) as Record<
                string,
                unknown
            >;
            certPem = await selfSigned(keys);
            otherCertPem = await selfSigned(
                await webcrypto.subtle.generateKey(algorithm, true, [
                    "sign",
                    "verify",
                ]),
            );
            const encryptionKeys = await webcrypto.subtle.generateKey(
                { name: "ECDH", namedCurve: "P-256" },
                true,
                ["deriveBits"],
            );
            encryptionJwk = (await exportJWK(
                encryptionKeys.publicKey,
            )) as Record<string, unknown>;
        });

        beforeEach(() => {
            crt = [certPem];
            // Stands for the KMS provider: raw r || s over the Sig_structure.
            signBytes = vi.fn(async (data: Uint8Array) => {
                const signature = await webcrypto.subtle.sign(
                    { name: "ECDSA", hash: spec.hash },
                    keys.privateKey,
                    data,
                );
                return new Uint8Array(signature);
            });
            loggerError = vi.fn();

            service = new Iso18013Service(
                {
                    getPresentationConfig: vi.fn().mockResolvedValue({
                        dcql_query: {
                            credentials: [
                                {
                                    id: "age",
                                    format: "mso_mdoc",
                                    meta: {
                                        doctype_value: "eu.europa.ec.av.1",
                                    },
                                    claims: [
                                        {
                                            path: [
                                                "eu.europa.ec.av.1",
                                                "age_over_18",
                                            ],
                                        },
                                    ],
                                },
                            ],
                        },
                        readerAuth: true,
                        accessKeyChainId: keyChainId,
                        lifeTime: 300,
                        allowedOrigins: [origin],
                    }),
                } as any,
                { execute: vi.fn().mockResolvedValue(undefined) } as any,
                {} as any, // sessionStore
                {
                    getEncryptionPublicKey: vi
                        .fn()
                        .mockResolvedValue(encryptionJwk),
                } as any,
                {} as any, // credentialVerifierFormats
                {} as any, // presentationResultPublisher
                {} as any, // auditLogService
                { getOrThrow: () => "https://eudiplo.example" } as any,
                {
                    find: vi.fn(async () => ({ keyId: keyChainId, crt })),
                } as any,
                {
                    // A key chain on an external provider stores no private key.
                    getEntity: vi.fn().mockResolvedValue({
                        id: keyChainId,
                        activeJwk: { ...publicJwk },
                    }),
                    signBytes,
                } as any,
                {} as any, // webhookEndpointRepo
                { error: loggerError } as any,
                {} as any, // trustedAuthoritiesService
                {} as any, // changeSessionState
                new RecordPresentationEvidence(),
            );
        });

        it("signs the ReaderAuth with a public-only key chain through the provider, once", async () => {
            const offer = await service.createOffer("pid", tenantId, origin, {
                type: "system",
            });

            expect(signBytes).toHaveBeenCalledTimes(1);
            expect(signBytes).toHaveBeenCalledWith(
                expect.any(Uint8Array),
                tenantId,
                keyChainId,
            );

            // The wallet's check: the signature verifies over the
            // ReaderAuthentication it recomputes from the request.
            const deviceRequest = DeviceRequest.decode(
                Buffer.from(offer.org_iso_mdoc!.device_request, "base64url"),
            );
            const docRequest = deviceRequest.docRequests[0];
            const { sessionTranscript } = await buildIsoMdocDcApiTranscript(
                offer.org_iso_mdoc!.encryption_info,
                origin,
            );
            await expect(
                docRequest.readerAuth!.verify(
                    {
                        readerAuthentication: {
                            sessionTranscript,
                            itemsRequest: docRequest.itemsRequest,
                        },
                        trustedCertificates: [
                            new Uint8Array(
                                new x509.X509Certificate(certPem).rawData,
                            ),
                        ],
                    },
                    mdocContext,
                ),
            ).resolves.not.toThrow();
        });

        it("refuses a key that does not match the leaf certificate before calling the provider", async () => {
            crt = [otherCertPem];

            await expect(
                service.createOffer("pid", tenantId, origin, {
                    type: "system",
                }),
            ).rejects.toThrow(/does not match its certificate/);
            expect(signBytes).not.toHaveBeenCalled();
            expect(loggerError).toHaveBeenCalled();
        });

        it("fails the offer when the provider refuses to sign", async () => {
            signBytes.mockRejectedValueOnce(new Error("HSM unavailable"));

            await expect(
                service.createOffer("pid", tenantId, origin, {
                    type: "system",
                }),
            ).rejects.toThrow("HSM unavailable");
        });
    },
);
