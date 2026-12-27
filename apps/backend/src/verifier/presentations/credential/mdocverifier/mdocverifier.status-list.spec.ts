import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { cborDecode, cborEncode, type Sign1 } from "@owf/cose";
import {
    CoseKey,
    DeviceKey,
    DeviceRequest,
    DocRequest,
    Holder,
    IdentifierList,
    IdentifierListCwt,
    Issuer,
    IssuerSigned,
    ItemsRequest,
    SessionTranscript,
    SignatureAlgorithm,
    Status,
    type StatusOptions,
} from "@owf/mdoc";
import { StatusList, StatusListCwt } from "@owf/token-status-list";
import * as x509 from "@peculiar/x509";
import { exportJWK } from "jose";
import {
    afterAll,
    beforeAll,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from "vitest";
import {
    chainBelow,
    sameSubjectCertificates,
} from "../../../../../test/trust/certificate-chain.fixture.js";
import { StatusListVerifierService } from "../../../../trust/status-list-verifier.service.js";
import { TrustFetchService } from "../../../../trust/trust-fetch.service.js";
import { ServiceTypeIdentifiers } from "../../../../trust/types.js";
import { OutboundUrlPolicyService } from "../../../../webhook/outbound-url-policy.service.js";
import { mdocContext } from "../../mdoc-context.js";
import {
    type MdocTrustedCertificates,
    mergeEntriesSharingCertificate,
} from "../credential-chain-validation.service.js";
import { MdocverifierService } from "./mdocverifier.service.js";

const docType = "eu.europa.ec.eudi.pid.1";

/** A certificate and the private key it certifies, as JWK. */
type SigningCertificate = {
    jwk: Record<string, unknown>;
    certificate: Uint8Array;
    /** The certificates after `certificate` in the `x5chain`. */
    intermediates?: Uint8Array[];
};
const namespace = "eu.europa.ec.eudi.pid.1";

/** Words that read as "unavailable" when matched in an error message. */
const identifierListPath = "/revocation/network/timeout";

/**
 * The COSE_Sign1 `token` with `alg` (1) once more at the end of its
 * protected header, without signing it again: EUDIPLO refuses the repeated
 * label before the library verifies the signature.
 */
function withRepeatedAlg(token: Uint8Array): Uint8Array {
    const message = cborDecode<Sign1>(token);
    const header = message.protectedHeaders.encodedStructure;
    // A map of fewer than 23 entries, whose head stays one byte.
    expect(header[0] >> 5).toBe(5);
    const repeated = Buffer.concat([
        Buffer.from([header[0] + 1]),
        header.subarray(1),
        Buffer.from([0x01, 0x26]),
    ]);
    expect(message.unprotectedHeaders.headers.size).toBe(0);
    return new Uint8Array(
        Buffer.concat([
            Buffer.from([0xd2, 0x84]),
            cborEncode(new Uint8Array(repeated)),
            Buffer.from([0xa0]),
            cborEncode(message.payload),
            cborEncode(message.signature),
        ]),
    );
}
const negativeTtlIdentifierListPath = "/revocation/negative-ttl";
const undecodableIdentifierListPath = "/revocation/undecodable";
const revokedId = new Uint8Array([0xde, 0xad]);

/**
 * The status list URI of a presented mDOC comes from its MSO. Without a trust
 * list the presented x5chain is the trust anchor, so a wallet can present a
 * self-signed mDOC that passes chain validation and choose that URI freely.
 * These tests run the real verifier and @owf/mdoc against a local server.
 */
describe("MdocverifierService status list fetch", () => {
    let server: Server;
    let loopbackIp: string;
    let requests: string[];
    let issuerJwk: Record<string, unknown>;
    let issuerCertificate: Uint8Array;
    let deviceJwk: Record<string, unknown>;
    /** Revocation lists the server publishes, by path. */
    const published = new Map<
        string,
        { contentType: string; token: Uint8Array }
    >();

    beforeAll(async () => {
        x509.cryptoProvider.set(crypto);

        server = createServer((request, response) => {
            requests.push(request.url ?? "");
            const list = published.get(request.url ?? "");
            if (!list) {
                response.writeHead(404);
                response.end();
                return;
            }
            response.writeHead(200, { "content-type": list.contentType });
            response.end(list.token);
        });
        await new Promise<void>((resolve) =>
            server.listen(0, "127.0.0.1", resolve),
        );
        const { port } = server.address() as AddressInfo;
        loopbackIp = `http://127.0.0.1:${port}`;

        const algorithm = { name: "ECDSA", namedCurve: "P-256" };
        const issuerKeys = await crypto.subtle.generateKey(algorithm, true, [
            "sign",
            "verify",
        ]);
        const certificate =
            await x509.X509CertificateGenerator.createSelfSigned({
                serialNumber: "01",
                name: "C=DE, CN=Self-signed Wallet Issuer",
                notBefore: new Date(Date.now() - 60_000),
                // Covers the 30-day MSOs of the PID tests.
                notAfter: new Date(Date.now() + 60 * 24 * 3_600_000),
                signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
                keys: issuerKeys,
            });
        issuerJwk = (await exportJWK(issuerKeys.privateKey)) as Record<
            string,
            unknown
        >;
        issuerCertificate = new Uint8Array(certificate.rawData);

        const deviceKeys = await crypto.subtle.generateKey(algorithm, true, [
            "sign",
            "verify",
        ]);
        deviceJwk = (await exportJWK(deviceKeys.privateKey)) as Record<
            string,
            unknown
        >;

        published.set("/status/1", {
            contentType: "application/statuslist+cwt",
            token: await signStatusListCwt(`${loopbackIp}/status/1`),
        });
        published.set("/status/revoked", {
            contentType: "application/statuslist+cwt",
            token: await signStatusListCwt(`${loopbackIp}/status/revoked`, {
                statuses: [0, 1, 0, 0, 0, 0, 0, 0],
            }),
        });
        published.set("/status/suspended", {
            contentType: "application/statuslist+cwt",
            token: await signStatusListCwt(`${loopbackIp}/status/suspended`, {
                statuses: [0, 2, 0, 0],
                bits: 2,
            }),
        });
        published.set("/status/oversized", {
            contentType: "application/statuslist+cwt",
            // Decompresses to 1 MiB and one byte.
            token: await signStatusListCwt(`${loopbackIp}/status/oversized`, {
                statuses: new Array<number>(1024 * 1024 + 1).fill(0),
                bits: 8,
            }),
        });
        published.set("/status/unprotected-x5chain", {
            contentType: "application/statuslist+cwt",
            token: await signStatusListCwt(
                `${loopbackIp}/status/unprotected-x5chain`,
                { unprotectedX5Chain: true },
            ),
        });
        published.set("/status/repeated-label", {
            contentType: "application/statuslist+cwt",
            token: withRepeatedAlg(
                await signStatusListCwt(`${loopbackIp}/status/repeated-label`),
            ),
        });
        published.set("/identifiers/repeated-label", {
            contentType: "application/identifierlist+cwt",
            token: withRepeatedAlg(
                await signIdentifierListCwt(
                    `${loopbackIp}/identifiers/repeated-label`,
                ),
            ),
        });
        published.set(undecodableIdentifierListPath, {
            contentType: "application/identifierlist+cwt",
            token: new Uint8Array([1, 2, 3]),
        });
        published.set(negativeTtlIdentifierListPath, {
            contentType: "application/identifierlist+cwt",
            token: await signIdentifierListCwt(
                `${loopbackIp}${negativeTtlIdentifierListPath}`,
                -300,
            ),
        });
        published.set(identifierListPath, {
            contentType: "application/identifierlist+cwt",
            token: await signIdentifierListCwt(
                `${loopbackIp}${identifierListPath}`,
            ),
        });
    });

    afterAll(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    beforeEach(() => {
        requests = [];
    });

    /**
     * Status list token for `uri`, signed with the issuer's key. `statuses`
     * defaults to all valid; `unprotectedX5Chain` moves the certificate out of
     * the protected header; `intermediates` follow it in `x5chain`.
     */
    async function signStatusListCwt(
        uri: string,
        {
            statuses = [0, 0, 0, 0, 0, 0, 0, 0],
            bits = 1,
            unprotectedX5Chain = false,
            signer = { jwk: issuerJwk, certificate: issuerCertificate },
            intermediates = [],
        }: {
            statuses?: number[];
            bits?: 1 | 2 | 4 | 8;
            unprotectedX5Chain?: boolean;
            signer?: SigningCertificate;
            intermediates?: Uint8Array[];
        } = {},
    ): Promise<Uint8Array> {
        const now = Math.floor(Date.now() / 1000);
        const x5chain: [number, unknown] = [
            33,
            [signer.certificate, ...intermediates],
        ];
        const cwt = new StatusListCwt({
            payload: {
                subject: uri,
                issuedAt: new Date((now - 60) * 1000),
                expirationTime: new Date((now + 3600) * 1000),
                timeToLive: 300,
                statusList: new StatusList(statuses, bits),
            },
            protectedHeaders: new Map<number, unknown>([
                [1, SignatureAlgorithm.ES256],
                ...(unprotectedX5Chain ? [] : [x5chain]),
            ]),
            ...(unprotectedX5Chain && {
                unprotectedHeaders: new Map<number, unknown>([x5chain]),
            }),
        });
        return cwt.signAndEncode(
            {
                signingKey: CoseKey.fromJwk(signer.jwk),
                algorithm: SignatureAlgorithm.ES256,
            },
            { sign: mdocContext.cose.sign1.sign },
        );
    }

    /** Identifier list for `uri` that revokes {@link revokedId}. */
    async function signIdentifierListCwt(
        uri: string,
        ttl?: number,
    ): Promise<Uint8Array> {
        const now = Math.floor(Date.now() / 1000);
        const cwt = new IdentifierListCwt({
            payload: {
                uri,
                issuedAt: new Date((now - 60) * 1000),
                expirationTime: new Date((now + 3600) * 1000),
                identifierList: IdentifierList.create({
                    identifiers: [revokedId],
                }),
                ...(ttl === undefined
                    ? {}
                    : { additionalClaims: new Map([[65534, ttl]]) }),
            },
            protectedHeaders: new Map<number, unknown>([
                [1, SignatureAlgorithm.ES256],
                [33, [issuerCertificate]],
            ]),
        });
        return cwt.signAndEncode(
            {
                signingKey: CoseKey.fromJwk(issuerJwk),
                algorithm: SignatureAlgorithm.ES256,
            },
            { sign: mdocContext.cose.sign1.sign },
        );
    }

    /**
     * mDOC presentation whose MSO carries `status`, signed by the self-signed
     * issuer certificate unless `signer` is given.
     */
    async function presentation(
        status: StatusOptions | undefined,
        signer: SigningCertificate = {
            jwk: issuerJwk,
            certificate: issuerCertificate,
        },
        validForMs = 3_600_000,
    ) {
        const issuer = new Issuer(docType, mdocContext);
        issuer.addIssuerNamespace(namespace, { given_name: "Erika" });
        const now = new Date();
        const validUntil = new Date(now.getTime() + validForMs);
        const issuerSigned = await issuer.sign({
            signingKey: CoseKey.fromJwk(signer.jwk),
            certificates: [signer.certificate, ...(signer.intermediates ?? [])],
            algorithm: SignatureAlgorithm.ES256,
            digestAlgorithm: "SHA-256",
            deviceKeyInfo: { deviceKey: DeviceKey.fromJwk(deviceJwk) },
            validityInfo: { signed: now, validFrom: now, validUntil },
            status,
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

        return {
            vp: deviceResponse.encodedForOid4Vp,
            sessionTranscript,
        };
    }

    const statusListAt = (uri: string): StatusOptions => ({
        statusList: { idx: 1, uri },
    });

    const identifierListAt = (
        uri: string,
        id = new Uint8Array([0x01]),
    ): StatusOptions => ({
        identifierList: { id, uri },
    });

    /** Policy with the 9.0 defaults: HTTPS only, no private addresses. */
    const policy = (config: Record<string, boolean> = {}) =>
        new OutboundUrlPolicyService({
            get: vi.fn(
                (key: string, fallback?: unknown) => config[key] ?? fallback,
            ),
        } as never);

    /**
     * Verifier without a trust list, as in the fallback described above, or
     * with the trust anchor entries a trust list gives.
     */
    const verifier = (
        outboundUrlPolicy: OutboundUrlPolicyService,
        publicUrl = "https://eudiplo.example",
        trustedEntries: MdocTrustedCertificates[] = [],
        /** Trust list service type the issuer chain matches, if any. */
        issuanceServiceType?: string,
        /** Whether the chain also matches a PID issuance service. */
        pidIssuer = issuanceServiceType === ServiceTypeIdentifiers.PIDIssuance,
    ) => {
        const logger = {
            setContext: vi.fn(),
            warn: vi.fn(),
            error: vi.fn(),
            debug: vi.fn(),
        };
        const chainValidation = {
            getTrustedCertificateEntries: vi
                .fn()
                .mockResolvedValue(trustedEntries),
            validateChain: vi.fn().mockResolvedValue({
                verified: true,
                pidIssuer,
                matchedEntity: issuanceServiceType
                    ? {
                          entity: { entityId: "issuer" },
                          issuanceServiceType,
                          matchMode: "leaf-pinned",
                      }
                    : null,
            }),
            discardedTrustListsDetail: vi.fn().mockResolvedValue(undefined),
        };
        const statusLists = new StatusListVerifierService(
            new TrustFetchService(outboundUrlPolicy, { publicUrl }),
        );
        return new MdocverifierService(
            chainValidation as never,
            statusLists,
            logger as never,
        );
    };

    const verify = async (
        service: MdocverifierService,
        status: StatusOptions,
        failClosed = true,
        signer?: SigningCertificate,
    ) => {
        const { vp, sessionTranscript } = await presentation(status, signer);
        return service.verify(
            vp,
            { protocol: "iso-18013-7", sessionTranscript },
            {
                trustListSource: { lotes: [], tenantId: "tenant-a" },
                policy: { revocation: { enabled: true, failClosed } },
            } as never,
            [[namespace, "given_name"]],
        );
    };

    /** Levels the verifier logged a failed verification with. */
    const failureLevels = (service: MdocverifierService) => {
        const { logger } = service as unknown as {
            logger: Record<"warn" | "error", ReturnType<typeof vi.fn>>;
        };
        return (["warn", "error"] as const).filter((level) =>
            logger[level].mock.calls.some(([message]) =>
                /^(mDOC verification|Certificate chain validation) failed/.test(
                    message,
                ),
            ),
        );
    };

    it("does not fetch a status list on a private address", async () => {
        const result = await verify(
            verifier(policy({ OUTBOUND_URL_ALLOW_HTTP: true })),
            statusListAt(`${loopbackIp}/status/1`),
        );

        expect(result.verified).toBe(false);
        expect(result.failureReason).toContain("private or loopback IP");
        expect(requests).toEqual([]);
    });

    it("fetches it when OUTBOUND_URL_ALLOW_PRIVATE_NETWORK is set", async () => {
        const result = await verify(
            verifier(
                policy({
                    OUTBOUND_URL_ALLOW_HTTP: true,
                    OUTBOUND_URL_ALLOW_PRIVATE_NETWORK: true,
                }),
            ),
            statusListAt(`${loopbackIp}/status/1`),
        );

        expect(result).toMatchObject({ verified: true });
        expect(requests).toEqual(["/status/1"]);
    });

    it("fetches a status list on EUDIPLO's own PUBLIC_URL", async () => {
        const result = await verify(
            verifier(policy(), `${loopbackIp}/`),
            statusListAt(`${loopbackIp}/status/1`),
        );

        expect(result).toMatchObject({ verified: true });
        expect(requests).toEqual(["/status/1"]);
    });

    it("serves the status list from the cache", async () => {
        const service = verifier(policy(), loopbackIp);

        await expect(
            verify(service, statusListAt(`${loopbackIp}/status/1`)),
        ).resolves.toMatchObject({ verified: true });
        await expect(
            verify(service, statusListAt(`${loopbackIp}/status/1`)),
        ).resolves.toMatchObject({ verified: true });
        expect(requests).toEqual(["/status/1"]);

        // Recorded for the tenant of the presentation.
        const statusLists = (
            service as unknown as {
                statusListVerifier: StatusListVerifierService;
            }
        ).statusListVerifier;
        expect(statusLists.getCacheStats("tenant-a").uris).toEqual([
            `${loopbackIp}/status/1`,
        ]);
        expect(statusLists.getCacheStats("tenant-b").uris).toEqual([]);
        statusLists.clearTenantCache("tenant-a");
        expect(statusLists.getCacheStats().uris).toEqual([]);
    });

    it("rejects a credential its status list revokes", async () => {
        const service = verifier(policy(), loopbackIp);
        const uri = `${loopbackIp}/status/revoked`;

        for (const failClosed of [true, false]) {
            const result = await verify(service, statusListAt(uri), failClosed);
            expect(result.verified).toBe(false);
            expect(result.failureReason).toContain("is not Valid");
            // A revocation, not an unavailable trust list.
            expect(result.failureType).toBe("credential_revoked");
        }
        expect(failureLevels(service)).toEqual(["warn"]);
    });

    describe("issuer certificate revocation", () => {
        const chainCheck = (service: MdocverifierService) =>
            (
                service as unknown as {
                    chainValidation: {
                        validateChain: ReturnType<typeof vi.fn>;
                    };
                }
            ).chainValidation.validateChain;

        it("checks the issuer chain's CRLs under the status check mode", async () => {
            const service = verifier(policy(), loopbackIp);

            await verify(
                service,
                statusListAt(`${loopbackIp}/status/1`),
                false,
            );

            expect(chainCheck(service)).toHaveBeenCalledWith(
                expect.any(Array),
                expect.anything(),
                expect.objectContaining({
                    revocation: { enabled: true, failClosed: false },
                }),
            );
        });

        it("fails closed on the issuer chain's CRLs by default", async () => {
            const service = verifier(policy(), loopbackIp);
            const { vp, sessionTranscript } = await presentation(
                statusListAt(`${loopbackIp}/status/1`),
            );

            await service.verify(
                vp,
                { protocol: "iso-18013-7", sessionTranscript },
                {
                    trustListSource: { lotes: [], tenantId: "tenant-a" },
                    policy: {},
                } as never,
                [[namespace, "given_name"]],
            );

            expect(chainCheck(service)).toHaveBeenCalledWith(
                expect.any(Array),
                expect.anything(),
                expect.objectContaining({
                    revocation: { enabled: true, failClosed: true },
                }),
            );
        });

        it("rejects an mDOC whose issuer certificate is revoked with certificate_revoked", async () => {
            const service = verifier(policy(), loopbackIp);
            chainCheck(service).mockResolvedValue({
                verified: false,
                matchedEntity: null,
                error: "certificate_revoked",
                errorDetails: 'Certificate revoked: subject="CN=Signer"',
            });

            const result = await verify(
                service,
                statusListAt(`${loopbackIp}/status/1`),
            );

            expect(result).toMatchObject({
                verified: false,
                failureType: "certificate_revoked",
                failureReason: expect.stringContaining("Certificate revoked"),
            });
            expect(failureLevels(service)).toEqual(["warn"]);
        });

        it("logs a trust list that cannot be loaded as an error", async () => {
            const service = verifier(policy(), loopbackIp);
            chainCheck(service).mockResolvedValue({
                verified: false,
                matchedEntity: null,
                error: "trust_list_unavailable",
                errorDetails: "No trust list could be loaded",
            });

            await expect(
                verify(service, statusListAt(`${loopbackIp}/status/1`)),
            ).resolves.toMatchObject({ failureType: "trust_list_unavailable" });
            expect(failureLevels(service)).toEqual(["error"]);
        });
    });

    it("rejects a credential its status list suspends", async () => {
        const service = verifier(policy(), loopbackIp);
        const uri = `${loopbackIp}/status/suspended`;

        for (const failClosed of [true, false]) {
            const result = await verify(service, statusListAt(uri), failClosed);
            expect(result.verified).toBe(false);
            expect(result.failureReason).toContain("is not Valid");
            expect(result.failureType).toBe("credential_suspended");
        }
    });

    // RP_PP_SM_Revocation_016b_UF of the RP conformance suite.
    it("rejects a status list that decompresses to more than 1 MiB before the library reads it", async () => {
        const service = verifier(policy(), loopbackIp);
        const uri = `${loopbackIp}/status/oversized`;
        const libraryDecompress = vi.spyOn(
            StatusList,
            "decompressStatusListFromBytes",
        );

        try {
            for (const failClosed of [true, false]) {
                const result = await verify(
                    service,
                    statusListAt(uri),
                    failClosed,
                );
                expect(result).toMatchObject({
                    verified: false,
                    failureType: "verification_error",
                    failureReason: expect.stringContaining(
                        "cannot be decompressed",
                    ),
                });
            }
            expect(libraryDecompress).not.toHaveBeenCalled();
        } finally {
            libraryDecompress.mockRestore();
        }
    });

    // RP_PP_SM_Revocation_023b_UF of the RP conformance suite (#1953).
    it.each([
        ["status list", "/status/repeated-label", statusListAt],
        ["identifier list", "/identifiers/repeated-label", identifierListAt],
    ] as const)(
        "rejects an mDOC whose %s repeats a protected header label, also in best-effort mode",
        async (_list, path, at) => {
            const service = verifier(policy(), loopbackIp);

            for (const failClosed of [true, false]) {
                const result = await verify(
                    service,
                    at(`${loopbackIp}${path}`),
                    failClosed,
                );
                expect(result).toMatchObject({
                    verified: false,
                    failureType: "verification_error",
                    failureReason: expect.stringContaining(
                        "protected header repeats the map key 1",
                    ),
                });
            }
        },
    );

    it("rejects a status list whose x5chain is only in the unprotected header", async () => {
        const result = await verify(
            verifier(policy(), loopbackIp),
            statusListAt(`${loopbackIp}/status/unprotected-x5chain`),
        );

        expect(result.verified).toBe(false);
        expect(result.failureReason).toContain("unprotected header");
        expect(requests).toEqual(["/status/unprotected-x5chain"]);
    });

    /**
     * With a trust list, @owf/mdoc checks the status list against the status
     * anchors of the entry whose issuance anchor the credential chain ends
     * at. Issuers here are listed as CAs, so that anchor is not the document
     * signer.
     */
    describe("status list signer paired with the issuer", () => {
        const keyAlgorithm = { name: "ECDSA", namedCurve: "P-256" };
        const signingAlgorithm = { name: "ECDSA", hash: "SHA-256" };
        let serial = 10;
        type Issued = SigningCertificate & {
            cert: x509.X509Certificate;
            keys: CryptoKeyPair;
        };

        async function keyPair(): Promise<CryptoKeyPair> {
            return (await crypto.subtle.generateKey(keyAlgorithm, true, [
                "sign",
                "verify",
            ])) as CryptoKeyPair;
        }

        async function issued(
            cert: x509.X509Certificate,
            keys: CryptoKeyPair,
        ): Promise<Issued> {
            return {
                cert,
                keys,
                certificate: new Uint8Array(cert.rawData),
                jwk: (await exportJWK(keys.privateKey)) as Record<
                    string,
                    unknown
                >,
            };
        }

        async function ca(
            name: string,
            {
                notBefore = new Date(Date.now() - 60_000),
                notAfter = new Date(Date.now() + 3_600_000),
            }: { notBefore?: Date; notAfter?: Date } = {},
        ): Promise<Issued> {
            const keys = await keyPair();
            const cert = await x509.X509CertificateGenerator.createSelfSigned({
                serialNumber: String(serial++),
                name: `C=DE, CN=${name}`,
                notBefore,
                notAfter,
                signingAlgorithm,
                keys,
                extensions: [
                    new x509.BasicConstraintsExtension(true, undefined, true),
                ],
            });
            return issued(cert, keys);
        }

        async function issuedBy(
            parent: Issued,
            name: string,
            {
                notBefore = new Date(Date.now() - 60_000),
                notAfter = new Date(Date.now() + 3_600_000),
            }: { notBefore?: Date; notAfter?: Date } = {},
        ): Promise<Issued> {
            const keys = await keyPair();
            const cert = await x509.X509CertificateGenerator.create({
                serialNumber: String(serial++),
                subject: `C=DE, CN=${name}`,
                issuer: parent.cert.subject,
                notBefore,
                notAfter,
                signingAlgorithm,
                publicKey: keys.publicKey,
                signingKey: parent.keys.privateKey,
            });
            return issued(cert, keys);
        }

        /** A CA certificate issued by `parent`. */
        async function intermediateCa(
            parent: Issued,
            name: string,
        ): Promise<Issued> {
            const keys = await keyPair();
            const cert = await x509.X509CertificateGenerator.create({
                serialNumber: String(serial++),
                subject: `C=DE, CN=${name}`,
                issuer: parent.cert.subject,
                notBefore: new Date(Date.now() - 60_000),
                notAfter: new Date(Date.now() + 3_600_000),
                signingAlgorithm,
                publicKey: keys.publicKey,
                signingKey: parent.keys.privateKey,
                extensions: [
                    new x509.BasicConstraintsExtension(true, undefined, true),
                ],
            });
            return issued(cert, keys);
        }

        let documentSigner: Issued;
        let issuerCa: Issued;
        let revocationCa: Issued;
        let otherCa: Issued;
        let otherRevocationCa: Issued;
        let entries: MdocTrustedCertificates[];

        beforeAll(async () => {
            issuerCa = await ca("PID Provider CA");
            revocationCa = await ca("PID Provider Status CA");
            otherCa = await ca("Other Provider CA");
            otherRevocationCa = await ca("Other Provider Status CA");
            documentSigner = await issuedBy(issuerCa, "PID Document Signer");
            entries = [
                {
                    issuance: [issuerCa.certificate],
                    status: [revocationCa.certificate],
                },
                {
                    issuance: [otherCa.certificate],
                    status: [otherRevocationCa.certificate],
                },
            ];

            published.set("/status/paired", {
                contentType: "application/statuslist+cwt",
                token: await signStatusListCwt(`${loopbackIp}/status/paired`, {
                    signer: await issuedBy(revocationCa, "PID Status Signer"),
                }),
            });
            published.set("/status/expired-signer", {
                contentType: "application/statuslist+cwt",
                token: await signStatusListCwt(
                    `${loopbackIp}/status/expired-signer`,
                    {
                        signer: await issuedBy(
                            revocationCa,
                            "Expired Status Signer",
                            {
                                notBefore: new Date(Date.now() - 7_200_000),
                                notAfter: new Date(Date.now() - 3_600_000),
                            },
                        ),
                    },
                ),
            });
            published.set("/status/future-signer", {
                contentType: "application/statuslist+cwt",
                token: await signStatusListCwt(
                    `${loopbackIp}/status/future-signer`,
                    {
                        signer: await issuedBy(
                            revocationCa,
                            "Future Status Signer",
                            {
                                notBefore: new Date(Date.now() + 3_600_000),
                                notAfter: new Date(Date.now() + 7_200_000),
                            },
                        ),
                    },
                ),
            });
            published.set("/status/issuer-signed", {
                contentType: "application/statuslist+cwt",
                token: await signStatusListCwt(
                    `${loopbackIp}/status/issuer-signed`,
                    {
                        signer: await issuedBy(
                            issuerCa,
                            "Issuer Status Signer",
                        ),
                    },
                ),
            });
            published.set("/status/other-issuer", {
                contentType: "application/statuslist+cwt",
                token: await signStatusListCwt(
                    `${loopbackIp}/status/other-issuer`,
                    {
                        signer: await issuedBy(
                            otherRevocationCa,
                            "Other Status Signer",
                        ),
                    },
                ),
            });
        });

        it("accepts a status list signed under the issuer's revocation CA", async () => {
            const result = await verify(
                verifier(policy(), loopbackIp, entries),
                statusListAt(`${loopbackIp}/status/paired`),
                true,
                documentSigner,
            );

            expect(result).toMatchObject({ verified: true });
            expect(requests).toEqual(["/status/paired"]);
        });

        it.each([
            ["expired", "expired-signer", "Certificate has expired"],
            ["not yet valid", "future-signer", "Certificate is not yet valid"],
        ])(
            "rejects a status list whose signer certificate is %s, also in best-effort mode",
            async (_validity, path, reason) => {
                const service = verifier(policy(), loopbackIp, entries);

                // The list was fetched, so it does not count as unavailable.
                for (const failClosed of [true, false]) {
                    const result = await verify(
                        service,
                        statusListAt(`${loopbackIp}/status/${path}`),
                        failClosed,
                        documentSigner,
                    );

                    expect(result).toMatchObject({
                        verified: false,
                        failureType: "certificate_expired",
                    });
                    expect(result.failureReason).toContain(reason);
                }
                expect(requests).toContain(`/status/${path}`);
            },
        );

        // The chain builder's work grows with the square of the chain's
        // length, and the issuer's status list host decides how long the
        // x5chain is.
        describe("with an x5chain of more than ten certificates", () => {
            /** Publish a status list signed `length` certificates below the revocation CA. */
            async function publishChainOf(length: number) {
                const { chain, signingKeys } = await chainBelow(
                    revocationCa,
                    length,
                );
                const path = `/status/chain-of-${length}`;
                published.set(path, {
                    contentType: "application/statuslist+cwt",
                    token: await signStatusListCwt(`${loopbackIp}${path}`, {
                        signer: await issued(chain[0], signingKeys),
                        intermediates: chain
                            .slice(1)
                            .map((cert) => new Uint8Array(cert.rawData)),
                    }),
                });
                return path;
            }

            it("accepts a status list whose x5chain holds ten certificates", async () => {
                const path = await publishChainOf(10);

                const result = await verify(
                    verifier(policy(), loopbackIp, entries),
                    statusListAt(`${loopbackIp}${path}`),
                    true,
                    documentSigner,
                );

                expect(result).toMatchObject({ verified: true });
            });

            it("rejects a status list whose x5chain holds eleven certificates with verification_error, also in best-effort mode", async () => {
                const path = await publishChainOf(11);
                const service = verifier(policy(), loopbackIp, entries);

                // The list was fetched, so it does not count as unavailable.
                for (const failClosed of [true, false]) {
                    const result = await verify(
                        service,
                        statusListAt(`${loopbackIp}${path}`),
                        failClosed,
                        documentSigner,
                    );

                    expect(result).toMatchObject({
                        verified: false,
                        failureType: "verification_error",
                    });
                    expect(result.failureReason).toContain(
                        "x5chain holds 11 certificates; at most 10 are accepted",
                    );
                }
            });
        });

        // Every trusted certificate is in the path builder's pool, and each
        // one with the issuer's subject costs a signature check; whoever
        // publishes a trust list decides how many there are.
        describe("with 100 trusted certificates sharing an issuer's subject", () => {
            const tooManyChecks =
                "Certificate path not found within 64 signature checks";
            const decoysOf = async (ca: Issued) =>
                (await sameSubjectCertificates(ca.cert.subject, 100)).map(
                    (cert) => new Uint8Array(cert.rawData),
                );

            it("rejects the credential with verification_error when they share its issuer CA's subject", async () => {
                const service = verifier(policy(), loopbackIp, [
                    {
                        issuance: [
                            ...(await decoysOf(issuerCa)),
                            issuerCa.certificate,
                        ],
                        status: [revocationCa.certificate],
                    },
                ]);

                const result = await verify(
                    service,
                    statusListAt(`${loopbackIp}/status/paired`),
                    true,
                    documentSigner,
                );

                expect(result).toMatchObject({
                    verified: false,
                    failureType: "verification_error",
                });
                expect(result.failureReason).toContain(tooManyChecks);
            });

            it("rejects a status list with verification_error when they share its revocation CA's subject, also in best-effort mode", async () => {
                const service = verifier(policy(), loopbackIp, [
                    {
                        issuance: [issuerCa.certificate],
                        status: [
                            ...(await decoysOf(revocationCa)),
                            revocationCa.certificate,
                        ],
                    },
                ]);

                for (const failClosed of [true, false]) {
                    const result = await verify(
                        service,
                        statusListAt(`${loopbackIp}/status/paired`),
                        failClosed,
                        documentSigner,
                    );

                    expect(result).toMatchObject({
                        verified: false,
                        failureType: "verification_error",
                    });
                    expect(result.failureReason).toContain(tooManyChecks);
                }
            });
        });

        it("rejects a status list signed under a listed revocation CA that has expired, also in best-effort mode", async () => {
            const expiredRevocationCa = await ca("Expired PID Status CA", {
                notBefore: new Date(Date.now() - 7_200_000),
                notAfter: new Date(Date.now() - 3_600_000),
            });
            published.set("/status/expired-anchor", {
                contentType: "application/statuslist+cwt",
                token: await signStatusListCwt(
                    `${loopbackIp}/status/expired-anchor`,
                    {
                        signer: await issuedBy(
                            expiredRevocationCa,
                            "PID Status Signer",
                        ),
                    },
                ),
            });
            const service = verifier(policy(), loopbackIp, [
                {
                    issuance: [issuerCa.certificate],
                    status: [expiredRevocationCa.certificate],
                },
            ]);

            for (const failClosed of [true, false]) {
                const result = await verify(
                    service,
                    statusListAt(`${loopbackIp}/status/expired-anchor`),
                    failClosed,
                    documentSigner,
                );

                expect(result).toMatchObject({
                    verified: false,
                    failureType: "certificate_expired",
                });
                expect(result.failureReason).toMatch(
                    /index=0\..*Certificate has expired/,
                );
            }
        });

        it("rejects a credential whose document signer certificate has expired", async () => {
            const expiredSigner = await issuedBy(
                issuerCa,
                "Expired Document Signer",
                {
                    notBefore: new Date(Date.now() - 7_200_000),
                    notAfter: new Date(Date.now() - 3_600_000),
                },
            );

            const result = await verify(
                verifier(policy(), loopbackIp, entries),
                statusListAt(`${loopbackIp}/status/paired`),
                true,
                expiredSigner,
            );

            expect(result).toMatchObject({
                verified: false,
                failureType: "certificate_expired",
            });
            expect(result.failureReason).toContain("Certificate has expired");
            expect(requests).toEqual([]);
        });

        it("rejects an expired self-signed issuer certificate without a trust list", async () => {
            // Without trust list entries the presented x5chain is the
            // anchor; its validity period is still checked.
            const expiredIssuer = await ca("Expired Self-signed Issuer", {
                notBefore: new Date(Date.now() - 7_200_000),
                notAfter: new Date(Date.now() - 3_600_000),
            });

            const result = await verify(
                verifier(policy(), loopbackIp),
                statusListAt(`${loopbackIp}/status/1`),
                true,
                expiredIssuer,
            );

            expect(result).toMatchObject({
                verified: false,
                failureType: "certificate_expired",
            });
            expect(result.failureReason).toContain("Certificate has expired");
            expect(requests).toEqual([]);
        });

        it("rejects a status list signed under another issuer's revocation CA", async () => {
            const service = verifier(policy(), loopbackIp, entries);
            const result = await verify(
                service,
                statusListAt(`${loopbackIp}/status/other-issuer`),
                true,
                documentSigner,
            );

            expect(result.verified).toBe(false);
            expect(failureLevels(service)).toEqual(["error"]);
            expect(result.failureReason).toContain("No trusted certificate");
            expect(requests).toEqual(["/status/other-issuer"]);
        });

        it("accepts a status list under the revocation CA of a second entity listing the issuer with the same type", async () => {
            const PID = "http://uri.etsi.org/19602/SvcType/PID/Issuance";
            // The first entity names another revocation CA; the second the
            // one that signed the list.
            const listedTwice = [
                {
                    serviceType: PID,
                    entry: {
                        issuance: [issuerCa.certificate],
                        status: [otherRevocationCa.certificate],
                    },
                    issuerSigns: false,
                },
                {
                    serviceType: PID,
                    entry: {
                        issuance: [issuerCa.certificate],
                        status: [revocationCa.certificate],
                    },
                    issuerSigns: false,
                },
            ];

            // The library takes the status signers of the first entry only.
            const unmerged = await verify(
                verifier(
                    policy(),
                    loopbackIp,
                    listedTwice.map(({ entry }) => entry),
                ),
                statusListAt(`${loopbackIp}/status/paired`),
                true,
                documentSigner,
            );
            expect(unmerged.verified).toBe(false);

            const merged = await verify(
                verifier(
                    policy(),
                    loopbackIp,
                    mergeEntriesSharingCertificate(listedTwice),
                ),
                statusListAt(`${loopbackIp}/status/paired`),
                true,
                documentSigner,
            );
            expect(merged).toMatchObject({ verified: true });
        });

        it("takes the status list signers of the entity listing the root above a listed intermediate, whatever the list order", async () => {
            // As for SD-JWT VC, the topmost listed CA ends the path: one
            // entity lists the intermediate, another the root above it.
            const intermediate = await intermediateCa(
                issuerCa,
                "PID Provider Intermediate CA",
            );
            const signer = await issuedBy(
                intermediate,
                "Intermediate Document Signer",
            );
            const listsIntermediate = {
                issuance: [intermediate.certificate],
                status: [otherRevocationCa.certificate],
            };
            const listsRoot = {
                issuance: [issuerCa.certificate],
                status: [revocationCa.certificate],
            };

            for (const order of [
                [listsIntermediate, listsRoot],
                [listsRoot, listsIntermediate],
            ]) {
                const service = verifier(policy(), loopbackIp, order);
                await expect(
                    verify(
                        service,
                        statusListAt(`${loopbackIp}/status/paired`),
                        true,
                        signer,
                    ),
                ).resolves.toMatchObject({ verified: true });
                await expect(
                    verify(
                        service,
                        statusListAt(`${loopbackIp}/status/other-issuer`),
                        true,
                        signer,
                    ),
                ).resolves.toMatchObject({ verified: false });
            }
        });

        it("takes the status list signers of the entity listing the CA above a pinned document signer, whatever the list order and the x5chain", async () => {
            // The mdoc library ends the path at the topmost listed
            // certificate, so unlike for SD-JWT VC the pin decides only when
            // no CA above it is listed.
            const root = await ca("Unlisted Root");
            const listedCa = await intermediateCa(root, "Listed CA");
            const signer = await issuedBy(listedCa, "Pinned Document Signer");
            const listsCa = {
                issuance: [listedCa.certificate],
                status: [revocationCa.certificate],
            };
            const pinsSigner = {
                issuance: [signer.certificate],
                status: [otherRevocationCa.certificate],
            };

            for (const order of [
                [listsCa, pinsSigner],
                [pinsSigner, listsCa],
            ]) {
                const service = verifier(policy(), loopbackIp, order);
                for (const intermediates of [
                    [],
                    [listedCa.certificate, root.certificate],
                ]) {
                    for (const [path, verified] of [
                        ["paired", true],
                        ["other-issuer", false],
                    ] as const) {
                        await expect(
                            verify(
                                service,
                                statusListAt(`${loopbackIp}/status/${path}`),
                                true,
                                { ...signer, intermediates },
                            ),
                        ).resolves.toMatchObject({ verified });
                    }
                }
            }
        });

        it("checks the path constraints up to a listed CA above a pinned document signer", async () => {
            const notCa = await issuedBy(issuerCa, "Not a CA");
            const signer = await issuedBy(notCa, "Pinned Document Signer");
            const pin = {
                issuance: [signer.certificate],
                status: [revocationCa.certificate],
            };
            const status = statusListAt(`${loopbackIp}/status/paired`);
            const presented = { ...signer, intermediates: [notCa.certificate] };

            await expect(
                verify(
                    verifier(policy(), loopbackIp, [pin]),
                    status,
                    true,
                    presented,
                ),
            ).resolves.toMatchObject({ verified: true });
            await expect(
                verify(
                    verifier(policy(), loopbackIp, [pin, entries[0]]),
                    status,
                    true,
                    presented,
                ),
            ).resolves.toMatchObject({
                verified: false,
                failureType: "no_trust_chain_to_root",
            });
        });

        it("rejects a status list under the issuer CA once another entity listing it names a revocation CA", async () => {
            const PID = "http://uri.etsi.org/19602/SvcType/PID/Issuance";
            // The first entity lists no revocation service, so its entry
            // falls back to the issuer CA; the second names a revocation CA.
            const merged = mergeEntriesSharingCertificate([
                {
                    serviceType: PID,
                    entry: {
                        issuance: [issuerCa.certificate],
                        status: [issuerCa.certificate],
                    },
                    issuerSigns: true,
                },
                {
                    serviceType: PID,
                    entry: {
                        issuance: [issuerCa.certificate],
                        status: [revocationCa.certificate],
                    },
                    issuerSigns: false,
                },
            ]);
            expect(merged).toEqual([
                {
                    issuance: [issuerCa.certificate],
                    status: [revocationCa.certificate],
                },
            ]);

            const result = await verify(
                verifier(policy(), loopbackIp, merged),
                statusListAt(`${loopbackIp}/status/issuer-signed`),
                true,
                documentSigner,
            );
            expect(result.verified).toBe(false);
            expect(result.failureReason).toContain("No trusted certificate");
            expect(requests).toEqual(["/status/issuer-signed"]);
        });

        it("leaves no status list signer when the only revocation certificates named for the issuer do not parse", async () => {
            const PID = "http://uri.etsi.org/19602/SvcType/PID/Issuance";
            // The second entity lists PID/Revocation services that did not
            // parse: they still exclude the issuer CA, so the check fails
            // closed, as for SD-JWT VCs.
            expect(
                mergeEntriesSharingCertificate([
                    {
                        serviceType: PID,
                        entry: {
                            issuance: [issuerCa.certificate],
                            status: [issuerCa.certificate],
                        },
                        issuerSigns: true,
                    },
                    {
                        serviceType: PID,
                        entry: { issuance: [issuerCa.certificate], status: [] },
                        issuerSigns: false,
                    },
                ]),
            ).toEqual([{ issuance: [issuerCa.certificate], status: [] }]);
        });

        it("rejects another issuer's status list for a pinned document signer", async () => {
            // The self-signed issuer certificate is listed itself, so the
            // credential chain ends at the document signer.
            const result = await verify(
                verifier(policy(), loopbackIp, [
                    {
                        issuance: [issuerCertificate],
                        status: [revocationCa.certificate],
                    },
                    {
                        issuance: [otherCa.certificate],
                        status: [otherRevocationCa.certificate],
                    },
                ]),
                statusListAt(`${loopbackIp}/status/other-issuer`),
            );

            expect(result.verified).toBe(false);
            expect(result.failureReason).toContain("No trusted certificate");
        });

        it("rejects every status list of an issuer without status signers", async () => {
            // No fallback to the issuance anchor: the issuer CA could
            // otherwise sign its own status lists.
            const result = await verify(
                verifier(policy(), loopbackIp, [
                    { issuance: [issuerCa.certificate], status: [] },
                ]),
                statusListAt(`${loopbackIp}/status/paired`),
                true,
                documentSigner,
            );

            expect(result.verified).toBe(false);
            expect(result.failureReason).toContain("Atleast one certificate");
            expect(requests).toEqual([]);
        });
    });

    describe("identifier lists", () => {
        const uri = () => `${loopbackIp}${identifierListPath}`;

        it("does not fetch an identifier list on a private address", async () => {
            const result = await verify(
                verifier(policy({ OUTBOUND_URL_ALLOW_HTTP: true })),
                identifierListAt(uri()),
            );

            expect(result.verified).toBe(false);
            expect(result.failureReason).toContain("private or loopback IP");
            expect(requests).toEqual([]);
        });

        it("checks an identifier list on EUDIPLO's own PUBLIC_URL", async () => {
            const service = verifier(policy(), loopbackIp);

            await expect(
                verify(service, identifierListAt(uri())),
            ).resolves.toMatchObject({ verified: true });
            await expect(
                verify(service, identifierListAt(uri(), revokedId)),
            ).resolves.toMatchObject({ verified: false });
            expect(requests).toEqual([identifierListPath, identifierListPath]);
        });

        it("rejects an identifier list that cannot be decoded, also in best-effort mode", async () => {
            const service = verifier(policy(), loopbackIp);
            const listUri = `${loopbackIp}${undecodableIdentifierListPath}`;

            for (const failClosed of [true, false]) {
                const result = await verify(
                    service,
                    identifierListAt(listUri),
                    failClosed,
                );
                expect(result.verified).toBe(false);
                expect(result.failureReason).not.toContain("ttl");
            }
        });

        it("rejects an identifier list whose ttl is not a positive number, also in best-effort mode", async () => {
            const service = verifier(policy(), loopbackIp);
            const listUri = `${loopbackIp}${negativeTtlIdentifierListPath}`;

            for (const failClosed of [true, false]) {
                await expect(
                    verify(service, identifierListAt(listUri), failClosed),
                ).resolves.toMatchObject({
                    verified: false,
                    failureType: "verification_error",
                    failureReason: expect.stringContaining(
                        "ttl that is not a positive number",
                    ),
                });
            }
        });
    });

    // RP_WS_SM_Revocation_005a_UF of the RP conformance suite, for mDOCs.
    describe("malformed status references", () => {
        // CBOR of the text strings "idx" and "uri", and of the integer 1.
        const IDX = [0x63, 0x69, 0x64, 0x78];
        const URI = [0x63, 0x75, 0x72, 0x69];

        /**
         * `vp` with `from` replaced by `to` of the same length. Neither
         * @owf/token-status-list nor the holder creates a malformed status
         * reference, so it is written into the presented bytes. That breaks
         * the MSO signature, but @owf/mdoc decodes the reference first.
         */
        const patched = (vp: string, from: number[], to: number[]) => {
            const bytes = Buffer.from(vp, "base64url");
            const at = bytes.indexOf(Buffer.from(from));
            expect(at).toBeGreaterThan(-1);
            Buffer.from(to).copy(bytes, at);
            return bytes.toString("base64url");
        };

        it.each([
            ["no idx", [...IDX, 0x01], [0x63, 0x69, 0x64, 0x79, 0x01]],
            ["no uri", URI, [0x63, 0x75, 0x72, 0x6a]],
            ["a negative idx", [...IDX, 0x01], [...IDX, 0x20]],
            ["a string idx", [...IDX, 0x01], [...IDX, 0x60]],
        ])("rejects a status list reference with %s", async (_, from, to) => {
            const service = verifier(policy(), loopbackIp);
            const { vp, sessionTranscript } = await presentation(
                statusListAt(`${loopbackIp}/status/1`),
            );

            for (const failClosed of [true, false]) {
                const result = await service.verify(
                    patched(vp, from, to),
                    { protocol: "iso-18013-7", sessionTranscript },
                    {
                        trustListSource: { lotes: [] },
                        policy: { revocation: { enabled: true, failClosed } },
                    } as never,
                    [[namespace, "given_name"]],
                );
                expect(result.verified).toBe(false);
                expect(result.failureReason).toContain(
                    "Error decoding StatusListInfo",
                );
            }
            expect(requests).toEqual([]);
        });

        it.each([
            ["a status list", statusListAt("not a uri")],
            ["an identifier list", identifierListAt("not a uri")],
        ])(
            "rejects %s uri that is not a URI without fetching it",
            async (_, status) => {
                const service = verifier(policy(), loopbackIp);
                const get = vi.spyOn(TrustFetchService.prototype, "get");

                try {
                    for (const failClosed of [true, false]) {
                        const result = await verify(
                            service,
                            status,
                            failClosed,
                        );
                        expect(result).toMatchObject({
                            verified: false,
                            failureType: "verification_error",
                            failureReason: expect.stringContaining(
                                "not an absolute URI",
                            ),
                        });
                    }
                    expect(get).not.toHaveBeenCalled();
                } finally {
                    get.mockRestore();
                }
            },
        );
    });

    describe("MSO status without a status list or identifier list", () => {
        it("rejects an empty one in strict and best-effort mode", async () => {
            const service = verifier(policy(), loopbackIp);

            for (const failClosed of [true, false]) {
                const result = await verify(
                    service,
                    Status.create({}) as never,
                    failClosed,
                );
                expect(result).toMatchObject({
                    verified: false,
                    failureType: "verification_error",
                    failureReason: "The MSO's status names no status mechanism",
                });
            }
        });

        it("rejects one with only another mechanism in strict mode only", async () => {
            const service = verifier(policy(), loopbackIp);
            const otherMechanism = () =>
                Status.fromEncodedStructure(
                    new Map([["other_mechanism", { id: 1 }]]),
                ) as never;

            await expect(
                verify(service, otherMechanism(), true),
            ).resolves.toMatchObject({
                verified: false,
                failureType: "verification_error",
                failureReason: expect.stringContaining(
                    "no supported status mechanism",
                ),
            });
            await expect(
                verify(service, otherMechanism(), false),
            ).resolves.toMatchObject({ verified: true });
        });
    });

    // RP_WS_SM_Revocation_008b_UF of the RP conformance suite: a PID valid
    // for more than 24 hours needs status information (ARF Annex 2 VCR_01).
    describe("PID without status", () => {
        const DAY_MS = 24 * 3_600_000;
        const PID = ServiceTypeIdentifiers.PIDIssuance;
        const EAA = ServiceTypeIdentifiers.EaaIssuance;
        const BEST_EFFORT_WARNING = expect.stringContaining(
            "accepting it in best-effort mode",
        );

        /** Verify an mDOC of an issuer the chain check reports as listed. */
        const verifyMdoc = async ({
            issuanceServiceType = PID,
            pidIssuer,
            validForMs = 30 * DAY_MS,
            status,
            enabled = true,
            failClosed = true,
        }: {
            issuanceServiceType?: string;
            pidIssuer?: boolean;
            validForMs?: number;
            status?: StatusOptions;
            enabled?: boolean;
            failClosed?: boolean;
        } = {}) => {
            const service = verifier(
                policy(),
                loopbackIp,
                [],
                issuanceServiceType,
                pidIssuer,
            );
            const { vp, sessionTranscript } = await presentation(
                status,
                undefined,
                validForMs,
            );
            const result = await service.verify(
                vp,
                { protocol: "iso-18013-7", sessionTranscript },
                {
                    trustListSource: { lotes: [] },
                    policy: { revocation: { enabled, failClosed } },
                } as never,
                [[namespace, "given_name"]],
            );
            const { logger } = service as unknown as {
                logger: { warn: ReturnType<typeof vi.fn> };
            };
            return { result, logger };
        };

        it("rejects a PID valid for 30 days in strict mode", async () => {
            const { result } = await verifyMdoc();

            expect(result).toMatchObject({
                verified: false,
                failureType: "verification_error",
                failureReason: expect.stringMatching(
                    /PID carries no status information/,
                ),
            });
        });

        it("accepts it with a warning in best-effort mode", async () => {
            const { result, logger } = await verifyMdoc({ failClosed: false });

            expect(result).toMatchObject({ verified: true });
            expect(logger.warn).toHaveBeenCalledWith(BEST_EFFORT_WARNING);
        });

        it("does not check it when the status check is disabled", async () => {
            const { result, logger } = await verifyMdoc({
                enabled: false,
                failClosed: false,
            });

            expect(result).toMatchObject({ verified: true });
            expect(logger.warn).not.toHaveBeenCalledWith(BEST_EFFORT_WARNING);
        });

        it("rejects an mDOC whose certificate is also listed as PID issuer", async () => {
            const { result } = await verifyMdoc({
                issuanceServiceType: EAA,
                pidIssuer: true,
            });

            expect(result).toMatchObject({
                verified: false,
                failureType: "verification_error",
            });
        });

        it("accepts a PID valid for 30 days with a status list", async () => {
            const { result } = await verifyMdoc({
                status: statusListAt(`${loopbackIp}/status/1`),
            });

            expect(result).toMatchObject({ verified: true });
        });

        it("accepts a PID valid for 24 hours", async () => {
            const { result } = await verifyMdoc({ validForMs: DAY_MS });

            expect(result).toMatchObject({ verified: true });
        });

        it("accepts an EAA valid for 30 days", async () => {
            const { result } = await verifyMdoc({ issuanceServiceType: EAA });

            expect(result).toMatchObject({ verified: true });
        });
    });

    describe("best-effort revocation", () => {
        it("treats a blocked status list as unavailable, as for SD-JWT VC", async () => {
            const blocked = verifier(policy({ OUTBOUND_URL_ALLOW_HTTP: true }));
            const uri = `${loopbackIp}/status/1`;

            // Strict mode: an unavailable list, not a revocation.
            await expect(
                verify(blocked, statusListAt(uri)),
            ).resolves.toMatchObject({
                verified: false,
                failureType: "trust_list_unavailable",
            });
            expect(failureLevels(blocked)).toEqual(["error"]);

            await expect(
                verify(blocked, statusListAt(uri), false),
            ).resolves.toMatchObject({ verified: true });
            expect(requests).toEqual([]);
        });

        it("treats a blocked identifier list as unavailable", async () => {
            await expect(
                verify(
                    verifier(policy({ OUTBOUND_URL_ALLOW_HTTP: true })),
                    identifierListAt(`${loopbackIp}/identifiers/1`),
                    false,
                ),
            ).resolves.toMatchObject({ verified: true });
            expect(requests).toEqual([]);
        });

        it("rejects a credential its identifier list revokes", async () => {
            // The error names the list's URI, which here reads like an
            // availability problem. The list was fetched, so neither mode
            // may treat it as unavailable.
            for (const failClosed of [true, false]) {
                const service = verifier(policy(), loopbackIp);
                const result = await verify(
                    service,
                    identifierListAt(
                        `${loopbackIp}${identifierListPath}`,
                        revokedId,
                    ),
                    failClosed,
                );

                expect(result.verified).toBe(false);
                expect(result.failureReason).toContain(
                    "found in the revoked identifier list",
                );
                expect(failureLevels(service)).toEqual(["warn"]);
                expect(result.failureType).toBe("credential_revoked");
            }
        });
    });
});
