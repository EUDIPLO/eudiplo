import {
    CoseKey,
    DeviceKey,
    DeviceRequest,
    DocRequest,
    Holder,
    Issuer,
    IssuerSigned,
    ItemsRequest,
    SessionTranscript,
    SignatureAlgorithm,
} from "@owf/mdoc";
import * as x509 from "@peculiar/x509";
import { exportJWK } from "jose";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { CrlValidationService } from "../../../../crypto/key/cert/crl-validation.service.js";
import { CrlCertificatePathRevocation } from "../../../../trust/adapters/crl-certificate-path-revocation.js";
import { ServiceTypeIdentifiers } from "../../../../trust/types.js";
import { X509ValidationService } from "../../../../trust/x509-validation.service.js";
import { mdocContext } from "../../mdoc-context.js";
import { CredentialChainValidationService } from "../credential-chain-validation.service.js";
import { MdocverifierService } from "./mdocverifier.service.js";

const docType = "eu.europa.ec.eudi.pid.1";
const namespace = "eu.europa.ec.eudi.pid.1";
const CRL_URL = "http://crl.example/pid-root.crl";
const keyAlgorithm = { name: "ECDSA", namedCurve: "P-256" };
const signingAlgorithm = { name: "ECDSA", hash: "SHA-256" };

type Cert = { cert: x509.X509Certificate; keys: CryptoKeyPair };

const generateKeys = () =>
    crypto.subtle.generateKey(keyAlgorithm, true, [
        "sign",
        "verify",
    ]) as Promise<CryptoKeyPair>;

const b64 = ({ cert }: Cert) => Buffer.from(cert.rawData).toString("base64");

/**
 * The issuer certificate path of a presented mDOC is checked against its CRLs
 * only after the mDOC's signatures verified. These tests run the real chain
 * validation and @owf/mdoc on a document under a trusted CA whose signing
 * certificate names a CRL distribution point.
 */
describe("MdocverifierService CRL of the issuer path", () => {
    let root: Cert;
    let signer: Cert;
    let forger: CryptoKeyPair;
    let deviceJwk: Record<string, unknown>;

    beforeAll(async () => {
        x509.cryptoProvider.set(crypto);

        const rootKeys = await generateKeys();
        root = {
            keys: rootKeys,
            cert: await x509.X509CertificateGenerator.createSelfSigned({
                serialNumber: "01",
                name: "C=DE, CN=PID Provider Root CA",
                notBefore: new Date(Date.now() - 60_000),
                notAfter: new Date(Date.now() + 3_600_000),
                signingAlgorithm,
                keys: rootKeys,
                extensions: [
                    new x509.BasicConstraintsExtension(true, undefined, true),
                ],
            }),
        };

        const signerKeys = await generateKeys();
        signer = {
            keys: signerKeys,
            cert: await x509.X509CertificateGenerator.create({
                serialNumber: "02",
                subject: "C=DE, CN=PID Signer",
                issuer: root.cert.subject,
                notBefore: new Date(Date.now() - 60_000),
                notAfter: new Date(Date.now() + 3_600_000),
                signingAlgorithm,
                publicKey: signerKeys.publicKey,
                signingKey: rootKeys.privateKey,
                extensions: [
                    new x509.CRLDistributionPointsExtension([CRL_URL]),
                ],
            }),
        };

        forger = await generateKeys();
        deviceJwk = (await exportJWK(
            (
                await generateKeys()
            ).privateKey,
        )) as Record<string, unknown>;
    });

    /** A current CRL of the root CA that revokes `revoked`. */
    async function crlRevoking(revoked: Cert[]): Promise<Uint8Array> {
        const crl = await x509.X509CrlGenerator.create({
            issuer: root.cert.subject,
            thisUpdate: new Date(Date.now() - 1_000),
            nextUpdate: new Date(Date.now() + 3_600_000),
            entries: revoked.map(({ cert }) => ({
                serialNumber: cert.serialNumber,
                revocationDate: new Date(Date.now() - 1_000),
            })),
            signingAlgorithm,
            signingKey: root.keys.privateKey,
        });
        return new Uint8Array(crl.rawData);
    }

    /**
     * A verifier whose trust list lists `listed`, by default the root CA, as
     * PID provider, with CRLs served from `crls`. A URL without a CRL fails
     * as an unreachable host.
     */
    function verifierServing(
        crls: Record<string, Uint8Array>,
        listed: Cert[] = [root],
    ) {
        const getFollowingRedirects = vi.fn(async (url: string) => {
            const bytes = crls[url];
            if (!bytes) throw new Error(`getaddrinfo ENOTFOUND ${url}`);
            return { status: 200, bytes };
        });
        const logger = {
            setContext: vi.fn(),
            warn: vi.fn(),
            error: vi.fn(),
            debug: vi.fn(),
        };
        const chainValidation = new CredentialChainValidationService(
            {
                getTrustStore: vi.fn().mockResolvedValue({
                    entities: [
                        {
                            entityId: "pid-provider",
                            services: listed.map((cert) => ({
                                serviceTypeIdentifier:
                                    ServiceTypeIdentifiers.PIDIssuance,
                                certValue: b64(cert),
                            })),
                        },
                    ],
                    discarded: [],
                }),
            } as never,
            new X509ValidationService(),
            logger as never,
            new CrlCertificatePathRevocation(
                new CrlValidationService({ getFollowingRedirects } as never),
            ),
        );
        const service = new MdocverifierService(
            chainValidation,
            { mdocFetch: vi.fn() } as never,
            logger as never,
        );
        return { service, getFollowingRedirects };
    }

    /**
     * Verifies an mDOC whose issuerAuth carries the signer's certificate,
     * followed by `furtherCertificates`, and is signed with `signingKey`,
     * under a strict status check.
     */
    async function verifySignedWith(
        service: MdocverifierService,
        signingKey: CryptoKey,
        furtherCertificates: x509.X509Certificate[] = [],
    ) {
        const issuer = new Issuer(docType, mdocContext);
        issuer.addIssuerNamespace(namespace, { given_name: "Erika" });
        const now = new Date();
        const issuerSigned = await issuer.sign({
            signingKey: CoseKey.fromJwk(
                (await exportJWK(signingKey)) as Record<string, unknown>,
            ),
            certificates: [signer.cert, ...furtherCertificates].map(
                (cert) => new Uint8Array(cert.rawData),
            ),
            algorithm: SignatureAlgorithm.ES256,
            digestAlgorithm: "SHA-256",
            deviceKeyInfo: { deviceKey: DeviceKey.fromJwk(deviceJwk) },
            validityInfo: {
                signed: now,
                validFrom: now,
                validUntil: new Date(now.getTime() + 3_600_000),
            },
        });
        const sessionTranscript = await SessionTranscript.forOid4Vp(
            {
                clientId: "x509_san_dns:eudiplo.example",
                responseUri: "https://eudiplo.example/response",
                nonce: "nonce",
            },
            mdocContext,
        );
        const deviceResponse =
            await Holder.createDeviceResponseForDeviceRequest(
                {
                    deviceRequest: DeviceRequest.create({
                        docRequests: [
                            DocRequest.create({
                                itemsRequest: ItemsRequest.create({
                                    docType,
                                    namespaces: {
                                        [namespace]: { given_name: true },
                                    },
                                }),
                            }),
                        ],
                    }),
                    sessionTranscript,
                    documents: [
                        {
                            docRequestIndex: 0,
                            issuerSigned: IssuerSigned.fromEncodedForOid4Vci(
                                issuerSigned.encodedForOid4Vci,
                            ),
                            signature: {
                                signingKey: CoseKey.fromJwk({
                                    ...deviceJwk,
                                    alg: "ES256",
                                }),
                                algorithm: SignatureAlgorithm.ES256,
                            },
                        },
                    ],
                },
                mdocContext,
            );

        return service.verify(
            deviceResponse.encodedForOid4Vp,
            { protocol: "iso-18013-7", sessionTranscript },
            {
                trustListSource: {
                    lotes: [{ url: "https://trust.example/lote.jwt" }],
                    tenantId: "tenant-a",
                },
                policy: { revocation: { enabled: true, failClosed: true } },
            } as never,
            [[namespace, "given_name"]],
        );
    }

    it("rejects an mDOC signed by a revoked signing certificate with certificate_revoked", async () => {
        const { service, getFollowingRedirects } = verifierServing({
            [CRL_URL]: await crlRevoking([signer]),
        });

        const result = await verifySignedWith(service, signer.keys.privateKey);

        expect(result).toMatchObject({
            verified: false,
            failureType: "certificate_revoked",
        });
        expect(getFollowingRedirects).toHaveBeenCalledWith(
            CRL_URL,
            expect.anything(),
        );
    });

    it("rejects a revoked signing certificate the list pins after its CA when the x5chain carries a look-alike of that CA", async () => {
        // Anyone can issue it: it takes only the CA's public key.
        const otherKeys = await generateKeys();
        const lookalike = await x509.X509CertificateGenerator.create({
            serialNumber: "03",
            subject: root.cert.subject,
            issuer: "CN=Other Root CA",
            notBefore: new Date(Date.now() - 60_000),
            notAfter: new Date(Date.now() + 3_600_000),
            signingAlgorithm,
            publicKey: root.cert.publicKey,
            signingKey: otherKeys.privateKey,
            extensions: [
                new x509.BasicConstraintsExtension(true, undefined, true),
            ],
        });
        const { service } = verifierServing(
            { [CRL_URL]: await crlRevoking([signer]) },
            [root, signer],
        );

        await expect(
            verifySignedWith(service, signer.keys.privateKey, [lookalike]),
        ).resolves.toMatchObject({
            verified: false,
            failureType: "certificate_revoked",
        });
    });

    describe("a copied x5chain under a signature that does not verify", () => {
        it.each([
            ["revokes the signing certificate", true],
            ["cannot be fetched", false],
        ])(
            "fails with signature_invalid, fetching no CRL, when the CRL %s",
            async (_case, served) => {
                const { service, getFollowingRedirects } = verifierServing(
                    served ? { [CRL_URL]: await crlRevoking([signer]) } : {},
                );

                const result = await verifySignedWith(
                    service,
                    forger.privateKey,
                );

                expect(result).toMatchObject({
                    verified: false,
                    failureType: "signature_invalid",
                });
                expect(getFollowingRedirects).not.toHaveBeenCalled();
            },
        );
    });
});
