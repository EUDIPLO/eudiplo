import type { Logger } from "@nestjs/common";
import * as x509 from "@peculiar/x509";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acceptedSequenceNumbersFake } from "../../../../test/trust/accepted-trust-list-sequence-numbers.fake.js";
import {
    chainBelow,
    chainCa,
    sameSubjectCertificates,
} from "../../../../test/trust/certificate-chain.fixture.js";
import { CrlValidationService } from "../../../crypto/key/cert/crl-validation.service.js";
import {
    bindSessionToLogContext,
    runWithLogContext,
} from "../../../platform/observability/log-context.js";
import { CertificatePathBuilder } from "../../../shared/utils/certificate-path.util.js";
import { CrlCertificatePathRevocation } from "../../../trust/adapters/crl-certificate-path-revocation.js";
import { CollectTrustedEntities } from "../../../trust/application/collect-trusted-entities.js";
import type {
    CertificatePathRevocation,
    CertificateRevocationStatus,
} from "../../../trust/ports/certificate-path-revocation.js";
import { TrustStoreService } from "../../../trust/trust-store.service.js";
import type { TrustListSource } from "../../../trust/types.js";
import { X509ValidationService } from "../../../trust/x509-validation.service.js";
import {
    ChainValidationPolicy,
    CredentialChainValidationService,
    PATH_REVOCATION_DEADLINE_MS,
} from "./credential-chain-validation.service.js";

/**
 * Never called: tests without `policy.revocation` check no revocation. The
 * verifier turns a failing check into a revocation error, which a policy with
 * `failClosed: false` only warns about, so a throw here could not fail a test.
 * Instead `afterEach` asserts that no check was made, and a stray check
 * resolves as revoked, which every policy rejects.
 */
const noCrlChecks = {
    checkRevocation: vi.fn<CertificatePathRevocation["checkRevocation"]>(
        async () => ({
            isValid: false,
            revokedAt: new Date(0),
            reason: "no revocation check expected",
        }),
    ),
} satisfies CertificatePathRevocation;

afterEach(() => {
    try {
        expect(noCrlChecks.checkRevocation).not.toHaveBeenCalled();
    } finally {
        noCrlChecks.checkRevocation.mockClear();
    }
});

/**
 * Regression tests for the trust-list fail-open bug.
 *
 * `getTrustStoreIfConfigured` used to swallow every load error (and stale-list
 * case) and return `null`, which `validateChain` treated identically to "no
 * trust list configured" — returning `verified: true`. A verifier that had
 * configured a LoTE trust list would then silently accept ANY credential
 * whenever the list was unreachable, unparseable, or stale. Verification must
 * instead fail closed.
 */

describe("CredentialChainValidationService — trust list availability", () => {
    const LOTE_SOURCE: TrustListSource = {
        lotes: [{ url: "https://trust.example/lote.jwt" }],
    } as TrustListSource;

    let trustStore: { getTrustStore: ReturnType<typeof vi.fn> };
    let x509v: Record<string, ReturnType<typeof vi.fn>>;
    let service: CredentialChainValidationService;
    let logger: Record<string, ReturnType<typeof vi.fn>>;

    beforeEach(() => {
        trustStore = { getTrustStore: vi.fn() };
        x509v = {
            parseX5c: vi.fn().mockReturnValue([{ subject: "leaf" }]),
        };
        logger = {
            setContext: vi.fn(),
            error: vi.fn(),
            warn: vi.fn(),
            debug: vi.fn(),
        };

        service = new CredentialChainValidationService(
            trustStore as any,
            x509v as any,
            logger as any,
            noCrlChecks,
        );
    });

    it("fails closed when a configured trust list cannot be loaded", async () => {
        trustStore.getTrustStore.mockRejectedValue(
            new Error("getaddrinfo ENOTFOUND trust.example"),
        );

        const result = await service.validateChain(["<cert>"], LOTE_SOURCE, {});

        expect(result.verified).toBe(false);
        expect(result.error).toBe("trust_list_unavailable");
    });

    it("fails closed when every configured trust list is past its NextUpdate", async () => {
        const loadVerified = vi.fn().mockResolvedValue({
            entities: [],
            nextUpdate: new Date(Date.now() - 86_400_000).toISOString(),
        });
        const store = new TrustStoreService(
            new CollectTrustedEntities(
                { loadVerified },
                acceptedSequenceNumbersFake(),
            ),
            {} as never,
            {} as never,
            {} as never,
            acceptedSequenceNumbersFake(),
        );
        vi.spyOn(
            (store as unknown as { logger: Logger }).logger,
            "warn",
        ).mockImplementation(() => {});
        const withRealStore = new CredentialChainValidationService(
            store,
            x509v as any,
            logger as any,
            noCrlChecks,
        );

        const result = await withRealStore.validateChain(
            ["<cert>"],
            {
                lotes: [
                    { url: "https://trust.example/lote.jwt" },
                    { url: "https://trust.example/second.jwt" },
                ],
            } as TrustListSource,
            {},
        );

        expect(result.verified).toBe(false);
        expect(result.error).toBe("trust_list_unavailable");
        expect(loadVerified).toHaveBeenCalledTimes(2);
    });

    it("skips trust validation (opt-out) when no trust list is configured", async () => {
        // No lotes configured → legitimate opt-out, preserve fail-open behavior.
        const result = await service.validateChain(["<cert>"], undefined, {});

        expect(result.verified).toBe(true);
        expect(trustStore.getTrustStore).not.toHaveBeenCalled();
    });

    it("does not throw from best-effort buffer loading when the trust list is unavailable", async () => {
        trustStore.getTrustStore.mockRejectedValue(new Error("boom"));

        // Non-authoritative anchor augmentation: returns [] rather than throwing.
        await expect(
            service.getTrustedCertificateEntries(LOTE_SOURCE),
        ).resolves.toEqual([]);
    });
});

/**
 * The status list of a presented credential must be signed under the
 * revocation service of the entity that issued the credential, or, if that
 * entity lists no revocation service, under the certificate its credential
 * chain matched. Any other signer could serve a list in which a revoked
 * credential is valid.
 */
describe("CredentialChainValidationService — status list signer", () => {
    const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
    const LOTE_SOURCE = {
        lotes: [{ url: "https://trust.example/lote.jwt" }],
    } as TrustListSource;
    const ISSUANCE = "http://uri.etsi.org/19602/SvcType/EAA/Issuance";
    const REVOCATION = "http://uri.etsi.org/19602/SvcType/EAA/Revocation";
    const PID_ISSUANCE = "http://uri.etsi.org/19602/SvcType/PID/Issuance";
    const PID_REVOCATION = "http://uri.etsi.org/19602/SvcType/PID/Revocation";
    const WALLET_ISSUANCE =
        "http://uri.etsi.org/19602/SvcType/WalletSolution/Issuance";
    const WALLET_REVOCATION =
        "http://uri.etsi.org/19602/SvcType/WalletSolution/Revocation";
    let serial = 1;

    type Cert = { cert: x509.X509Certificate; keys: CryptoKeyPair };

    const generateKeys = () =>
        crypto.subtle.generateKey(algorithm, true, [
            "sign",
            "verify",
        ]) as Promise<CryptoKeyPair>;

    async function selfSigned(name: string, ca: boolean): Promise<Cert> {
        const keys = await generateKeys();
        const cert = await x509.X509CertificateGenerator.createSelfSigned({
            serialNumber: String(serial++).padStart(2, "0"),
            name: `CN=${name}`,
            notBefore: new Date(Date.now() - 60_000),
            notAfter: new Date(Date.now() + 3_600_000),
            keys,
            signingAlgorithm: algorithm,
            extensions: ca
                ? [new x509.BasicConstraintsExtension(true, undefined, true)]
                : [],
        });
        return { cert, keys };
    }

    async function issuedBy(issuer: Cert, name: string): Promise<Cert> {
        const keys = await generateKeys();
        const cert = await x509.X509CertificateGenerator.create({
            serialNumber: String(serial++).padStart(2, "0"),
            subject: `CN=${name}`,
            issuer: issuer.cert.subject,
            notBefore: new Date(Date.now() - 60_000),
            notAfter: new Date(Date.now() + 3_600_000),
            publicKey: keys.publicKey,
            signingKey: issuer.keys.privateKey,
            signingAlgorithm: algorithm,
        });
        return { cert, keys };
    }

    const b64 = ({ cert }: Cert) =>
        Buffer.from(cert.rawData).toString("base64");

    function serviceWith(
        entities: {
            entityId: string;
            services: { serviceTypeIdentifier: string; cert: Cert }[];
        }[],
    ) {
        const store = {
            entities: entities.map((e) => ({
                entityId: e.entityId,
                services: e.services.map((s) => ({
                    serviceTypeIdentifier: s.serviceTypeIdentifier,
                    certValue: b64(s.cert),
                })),
            })),
            discarded: [],
        };
        return new CredentialChainValidationService(
            { getTrustStore: vi.fn().mockResolvedValue(store) } as any,
            new X509ValidationService(),
            {
                setContext: vi.fn(),
                error: vi.fn(),
                warn: vi.fn(),
                debug: vi.fn(),
            } as any,
            noCrlChecks,
        );
    }

    /** The entity the credential chain matched, as the SD-JWT VC verifier gets it. */
    async function credentialMatch(
        service: CredentialChainValidationService,
        x5c: string[],
        policy: ChainValidationPolicy = {},
    ) {
        const result = await service.validateChain(x5c, LOTE_SOURCE, policy);
        expect(result.verified).toBe(true);
        return result.matchedEntity;
    }

    // ETSI TS 119 602 §6.3.15: an outdated list is discarded on its own; the
    // issuers of the current lists are still trusted.
    describe("with an outdated trust list next to a current one", () => {
        const day = 86_400_000;
        const OUTDATED_URL = "https://trust.example/outdated.jwt";

        async function serviceWithLists() {
            const currentCa = await selfSigned("Current Issuer CA", true);
            const outdatedCa = await selfSigned("Outdated Issuer CA", true);
            const entity = (entityId: string, ca: Cert) => ({
                entityId,
                services: [
                    { serviceTypeIdentifier: ISSUANCE, certValue: b64(ca) },
                ],
            });
            const loadVerified = vi
                .fn()
                .mockResolvedValueOnce({
                    entities: [entity("current", currentCa)],
                    nextUpdate: new Date(Date.now() + day).toISOString(),
                    sequenceNumber: 1,
                })
                .mockResolvedValueOnce({
                    entities: [entity("outdated", outdatedCa)],
                    nextUpdate: new Date(Date.now() - day).toISOString(),
                    sequenceNumber: 1,
                });
            const store = new TrustStoreService(
                new CollectTrustedEntities(
                    { loadVerified },
                    acceptedSequenceNumbersFake(),
                ),
                {} as never,
                {} as never,
                {} as never,
                acceptedSequenceNumbersFake(),
            );
            vi.spyOn(
                (store as unknown as { logger: Logger }).logger,
                "warn",
            ).mockImplementation(() => {});
            const service = new CredentialChainValidationService(
                store,
                new X509ValidationService(),
                {
                    setContext: vi.fn(),
                    error: vi.fn(),
                    warn: vi.fn(),
                    debug: vi.fn(),
                } as any,
                noCrlChecks,
            );
            const source = {
                tenantId: "t",
                lotes: [
                    { url: "https://trust.example/current.jwt" },
                    { url: OUTDATED_URL },
                ],
            } as TrustListSource;
            return { service, source, currentCa, outdatedCa };
        }

        it("accepts a credential of an issuer in the current list", async () => {
            const { service, source, currentCa } = await serviceWithLists();
            const signer = await issuedBy(currentCa, "Credential");

            await expect(
                service.validateChain([b64(signer)], source, {}),
            ).resolves.toMatchObject({ verified: true });
        });

        it("rejects a credential of an issuer only in the outdated list, naming the list in the details", async () => {
            const { service, source, outdatedCa } = await serviceWithLists();
            const signer = await issuedBy(outdatedCa, "Credential");

            const result = await service.validateChain(
                [b64(signer)],
                source,
                {},
            );

            expect(result.verified).toBe(false);
            expect(result.error).not.toBe("trust_list_unavailable");
            expect(result.errorDetails).toContain(
                `Discarded outdated trust lists (their issuers are not trusted): ${OUTDATED_URL}`,
            );
        });

        it("names a Trusted List that could not be loaded as unavailable", async () => {
            const { outdatedCa } = await serviceWithLists();
            const nextUpdate = new Date(Date.now() + day).toISOString();
            const pointer = (url: string) => ({
                format: "trusted-list" as const,
                url,
                signingCertificates: ["signer"],
            });
            const loadVerified = vi
                .fn()
                .mockResolvedValueOnce({
                    entities: [],
                    nextUpdate,
                    sequenceNumber: 1,
                    pointers: [
                        pointer("https://tl.example/de.xml"),
                        pointer("https://tl.example/fr.xml"),
                    ],
                })
                .mockRejectedValueOnce(new Error("unreachable"))
                .mockResolvedValueOnce({
                    entities: [],
                    nextUpdate,
                    sequenceNumber: 1,
                });
            const store = new TrustStoreService(
                new CollectTrustedEntities(
                    { loadVerified },
                    acceptedSequenceNumbersFake(),
                ),
                {} as never,
                {} as never,
                {} as never,
                acceptedSequenceNumbersFake(),
            );
            vi.spyOn(
                (store as unknown as { logger: Logger }).logger,
                "warn",
            ).mockImplementation(() => {});
            const service = new CredentialChainValidationService(
                store,
                new X509ValidationService(),
                {
                    setContext: vi.fn(),
                    error: vi.fn(),
                    warn: vi.fn(),
                    debug: vi.fn(),
                } as any,
                noCrlChecks,
            );
            const signer = await issuedBy(outdatedCa, "Credential");

            const result = await service.validateChain(
                [b64(signer)],
                {
                    tenantId: "t",
                    lotes: [pointer("https://tl.example/lotl.xml")],
                },
                {},
            );

            expect(result.verified).toBe(false);
            expect(result.errorDetails).toContain(
                'Discarded outdated or unavailable trust lists (their issuers are not trusted): https://tl.example/de.xml (could not be loaded: "unreachable")',
            );
        });

        it("names the discarded lists for verifiers that check anchors themselves", async () => {
            const { service, source } = await serviceWithLists();

            await expect(
                service.discardedTrustListsDetail(source),
            ).resolves.toContain(OUTDATED_URL);
        });
    });

    describe("entity without a revocation service", () => {
        let issuerCa: Cert;
        let otherCa: Cert;
        let service: CredentialChainValidationService;

        beforeEach(async () => {
            issuerCa = await selfSigned("Issuer CA", true);
            otherCa = await selfSigned("Other Issuer CA", true);
            service = serviceWith([
                {
                    entityId: "issuer",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                    ],
                },
                {
                    entityId: "other",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: otherCa },
                    ],
                },
            ]);
        });

        it("accepts a status list signed under the matched issuance CA", async () => {
            const credentialSigner = await issuedBy(issuerCa, "Credential");
            const statusSigner = await issuedBy(issuerCa, "Status List");
            const matched = await credentialMatch(service, [
                b64(credentialSigner),
            ]);

            await expect(
                service.checkStatusListSignature(
                    [b64(statusSigner)],
                    matched,
                    LOTE_SOURCE,
                ),
            ).resolves.toMatchObject({ verified: true });
        });

        it("rejects a status list signed by an untrusted key", async () => {
            const credentialSigner = await issuedBy(issuerCa, "Credential");
            const matched = await credentialMatch(service, [
                b64(credentialSigner),
            ]);
            const attacker = await selfSigned("Attacker", false);

            await expect(
                service.checkStatusListSignature(
                    [b64(attacker)],
                    matched,
                    LOTE_SOURCE,
                ),
            ).resolves.toMatchObject({ verified: false });
        });

        it("rejects a status list signed under another trusted issuer", async () => {
            const credentialSigner = await issuedBy(issuerCa, "Credential");
            const matched = await credentialMatch(service, [
                b64(credentialSigner),
            ]);
            const otherSigner = await issuedBy(otherCa, "Other Status List");

            await expect(
                service.checkStatusListSignature(
                    [b64(otherSigner)],
                    matched,
                    LOTE_SOURCE,
                ),
            ).resolves.toMatchObject({ verified: false });
        });

        it("rejects a status list without x5c", async () => {
            const credentialSigner = await issuedBy(issuerCa, "Credential");
            const matched = await credentialMatch(service, [
                b64(credentialSigner),
            ]);

            await expect(
                service.checkStatusListSignature(
                    undefined,
                    matched,
                    LOTE_SOURCE,
                ),
            ).resolves.toMatchObject({ verified: false });
        });

        // The SD-JWT VC verifier turns these into the failure code of the
        // session, as the mDOC verifier does for its status lists.
        describe("checkStatusListSignature", () => {
            it("names no reason for an accepted status list", async () => {
                const matched = await credentialMatch(service, [
                    b64(await issuedBy(issuerCa, "Credential")),
                ]);

                await expect(
                    service.checkStatusListSignature(
                        [b64(await issuedBy(issuerCa, "Status List"))],
                        matched,
                        LOTE_SOURCE,
                    ),
                ).resolves.toEqual({ verified: true });
            });

            it("reports a status list under another trusted issuer as no_trusted_entity_match", async () => {
                const matched = await credentialMatch(service, [
                    b64(await issuedBy(issuerCa, "Credential")),
                ]);

                await expect(
                    service.checkStatusListSignature(
                        [b64(await issuedBy(otherCa, "Other Status List"))],
                        matched,
                        LOTE_SOURCE,
                    ),
                ).resolves.toMatchObject({
                    verified: false,
                    error: "no_trusted_entity_match",
                    errorDetails: expect.stringMatching(
                        /^Status list is not signed under a .* certificate of TrustedEntity issuer /,
                    ),
                });
            });

            it("passes the chain error through for a status list whose x5c cannot be parsed", async () => {
                const matched = await credentialMatch(service, [
                    b64(await issuedBy(issuerCa, "Credential")),
                ]);

                await expect(
                    service.checkStatusListSignature(
                        ["not a certificate"],
                        matched,
                        LOTE_SOURCE,
                    ),
                ).resolves.toMatchObject({
                    verified: false,
                    error: "invalid_x5c",
                    errorDetails: expect.stringMatching(
                        /^Status list chain validation failed for TrustedEntity issuer: /,
                    ),
                });
            });

            it("reports a status list without x5c without a chain error", async () => {
                const matched = await credentialMatch(service, [
                    b64(await issuedBy(issuerCa, "Credential")),
                ]);

                const result = await service.checkStatusListSignature(
                    undefined,
                    matched,
                    LOTE_SOURCE,
                );

                expect(result).toEqual({
                    verified: false,
                    errorDetails:
                        "Status list JWT missing x5c, but credential had x5c trust chain",
                });
            });
        });
    });

    describe("entity with a pinned issuance certificate", () => {
        it("accepts a status list signed with the pinned certificate only", async () => {
            const pinned = await selfSigned("Pinned Issuer", false);
            const service = serviceWith([
                {
                    entityId: "issuer",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: pinned },
                    ],
                },
            ]);
            const matched = await credentialMatch(service, [b64(pinned)]);
            const other = await selfSigned("Other", false);

            await expect(
                service.checkStatusListSignature(
                    [b64(pinned)],
                    matched,
                    LOTE_SOURCE,
                ),
            ).resolves.toMatchObject({ verified: true });
            await expect(
                service.checkStatusListSignature(
                    [b64(other)],
                    matched,
                    LOTE_SOURCE,
                ),
            ).resolves.toMatchObject({ verified: false });
        });
    });

    describe("entity with a revocation service other than EAA/Revocation", () => {
        it("requires the status list to chain to that revocation service", async () => {
            const issuerCa = await selfSigned("PID Provider CA", true);
            const revocationCa = await selfSigned("PID Revocation CA", true);
            const service = serviceWith([
                {
                    entityId: "pid-provider",
                    services: [
                        { serviceTypeIdentifier: PID_ISSUANCE, cert: issuerCa },
                        {
                            serviceTypeIdentifier: PID_REVOCATION,
                            cert: revocationCa,
                        },
                    ],
                },
            ]);
            const matched = await credentialMatch(service, [
                b64(await issuedBy(issuerCa, "PID")),
            ]);

            await expect(
                service.checkStatusListSignature(
                    [b64(await issuedBy(revocationCa, "Status List"))],
                    matched,
                    LOTE_SOURCE,
                ),
            ).resolves.toMatchObject({ verified: true });
            await expect(
                service.checkStatusListSignature(
                    [b64(await selfSigned("Attacker", false))],
                    matched,
                    LOTE_SOURCE,
                ),
            ).resolves.toMatchObject({ verified: false });
        });
    });

    // ARF Annex 2 VCR_01: a credential under a certificate listed with a PID
    // issuance service is a PID, whichever service the chain matched first.
    describe("PID issuer", () => {
        it.each<[string, string[][], boolean]>([
            ["a PID issuer", [[PID_ISSUANCE]], true],
            ["an EAA issuer", [[ISSUANCE]], false],
            [
                "an EAA and, later, a PID issuer",
                [[ISSUANCE, PID_ISSUANCE]],
                true,
            ],
            [
                "an EAA issuer in one entity and a PID issuer in a later one",
                [[ISSUANCE], [PID_ISSUANCE]],
                true,
            ],
        ])("reports a CA listed as %s", async (_, entities, pidIssuer) => {
            const ca = await selfSigned("Issuer CA", true);
            const service = serviceWith(
                entities.map((types, i) => ({
                    entityId: `issuer-${i}`,
                    services: types.map((serviceTypeIdentifier) => ({
                        serviceTypeIdentifier,
                        cert: ca,
                    })),
                })),
            );

            const result = await service.validateChain(
                [b64(await issuedBy(ca, "Credential"))],
                LOTE_SOURCE,
            );

            expect(result).toMatchObject({
                verified: true,
                pidIssuer,
                // The first match still decides the status list signers.
                matchedEntity: { issuanceServiceType: entities[0][0] },
            });
        });
    });

    describe("CA listed as EAA issuer and, as another certificate with the same key, as PID issuer", () => {
        let eaaCopy: Cert;
        let pidCopy: Cert;
        let service: CredentialChainValidationService;

        beforeEach(async () => {
            // Two self-signed roots with the same subject and key: a path
            // can end at either.
            const keys = await generateKeys();
            const root = (
                serialNumber: string,
                notAfter = Date.now() + 3_600_000,
            ) =>
                x509.X509CertificateGenerator.createSelfSigned({
                    serialNumber,
                    name: "CN=Provider CA",
                    notBefore: new Date(Date.now() - 7_200_000),
                    notAfter: new Date(notAfter),
                    keys,
                    signingAlgorithm: algorithm,
                    extensions: [
                        new x509.BasicConstraintsExtension(
                            true,
                            undefined,
                            true,
                        ),
                    ],
                });
            eaaCopy = { cert: await root("a1"), keys };
            // Expired: the listing still makes the issuer a PID provider.
            pidCopy = { cert: await root("a2", Date.now() - 3_600_000), keys };
            service = serviceWith([
                {
                    entityId: "eaa-list-entry",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: eaaCopy },
                    ],
                },
                {
                    entityId: "pid-list-entry",
                    services: [
                        { serviceTypeIdentifier: PID_ISSUANCE, cert: pidCopy },
                    ],
                },
            ]);
        });

        it.each([
            ["only the leaf", false],
            ["the EAA copy after the leaf", true],
        ])(
            "reports a PID issuer when the chain carries %s",
            async (_, withCopy) => {
                const leaf = await issuedBy(eaaCopy, "PID");

                const result = await service.validateChain(
                    [b64(leaf), ...(withCopy ? [b64(eaaCopy)] : [])],
                    LOTE_SOURCE,
                );

                expect(result).toMatchObject({
                    verified: true,
                    pidIssuer: true,
                    matchedEntity: { issuanceServiceType: ISSUANCE },
                });
            },
        );
    });

    it("reports a pinned end-entity certificate listed as EAA and as PID issuer", async () => {
        const pinned = await selfSigned("Document Signer", false);
        const service = serviceWith([
            {
                entityId: "issuer",
                services: [
                    { serviceTypeIdentifier: ISSUANCE, cert: pinned },
                    { serviceTypeIdentifier: PID_ISSUANCE, cert: pinned },
                ],
            },
        ]);

        const result = await service.validateChain([b64(pinned)], LOTE_SOURCE);

        expect(result).toMatchObject({
            verified: true,
            pidIssuer: true,
            matchedEntity: { issuanceServiceType: ISSUANCE },
        });
    });

    it("is not thrown off by a PID certificate that does not parse", async () => {
        const eaaCa = await selfSigned("EAA Issuer CA", true);
        const unparseable = {
            cert: { rawData: new Uint8Array(3) },
        } as unknown as Cert;
        const service = serviceWith([
            {
                entityId: "eaa-provider",
                services: [{ serviceTypeIdentifier: ISSUANCE, cert: eaaCa }],
            },
            {
                entityId: "pid-provider",
                services: [
                    { serviceTypeIdentifier: PID_ISSUANCE, cert: unparseable },
                ],
            },
        ]);

        const result = await service.validateChain(
            [b64(await issuedBy(eaaCa, "Credential"))],
            LOTE_SOURCE,
        );

        expect(result).toMatchObject({ verified: true, pidIssuer: false });
    });

    it("does not report a CA listed as EAA issuer when another CA of the entity is a PID issuer", async () => {
        const eaaCa = await selfSigned("EAA Issuer CA", true);
        const pidCa = await selfSigned("PID Issuer CA", true);
        const service = serviceWith([
            {
                entityId: "multi-role-provider",
                services: [
                    { serviceTypeIdentifier: ISSUANCE, cert: eaaCa },
                    { serviceTypeIdentifier: PID_ISSUANCE, cert: pidCa },
                ],
            },
        ]);

        const result = await service.validateChain(
            [b64(await issuedBy(eaaCa, "Credential"))],
            LOTE_SOURCE,
        );

        expect(result).toMatchObject({
            verified: true,
            pidIssuer: false,
            matchedEntity: { issuanceServiceType: ISSUANCE },
        });
    });

    describe("entity that also lists a wallet solution", () => {
        let pidCa: Cert;
        let pidRevocationCa: Cert;
        let walletCa: Cert;
        let walletRevocationCa: Cert;
        let service: CredentialChainValidationService;

        beforeEach(async () => {
            pidCa = await selfSigned("PID Provider CA", true);
            pidRevocationCa = await selfSigned("PID Revocation CA", true);
            walletCa = await selfSigned("Wallet Provider CA", true);
            walletRevocationCa = await selfSigned("Wallet Revocation CA", true);
            service = serviceWith([
                {
                    entityId: "pid-and-wallet-provider",
                    services: [
                        {
                            serviceTypeIdentifier: WALLET_ISSUANCE,
                            cert: walletCa,
                        },
                        {
                            serviceTypeIdentifier: WALLET_REVOCATION,
                            cert: walletRevocationCa,
                        },
                        { serviceTypeIdentifier: PID_ISSUANCE, cert: pidCa },
                        {
                            serviceTypeIdentifier: PID_REVOCATION,
                            cert: pidRevocationCa,
                        },
                    ],
                },
            ]);
        });

        it("rejects a credential under its WalletSolution/Issuance certificate", async () => {
            const result = await service.validateChain(
                [b64(await issuedBy(walletCa, "Credential"))],
                LOTE_SOURCE,
            );

            expect(result.verified).toBe(false);
            expect(result.error).toBe("no_trusted_entity_match");
        });

        it("accepts a PID/Revocation signer for a PID credential, not a WalletSolution/Revocation signer", async () => {
            const matched = await credentialMatch(service, [
                b64(await issuedBy(pidCa, "PID")),
            ]);
            expect(matched?.issuanceServiceType).toBe(PID_ISSUANCE);

            await expect(
                service.checkStatusListSignature(
                    [b64(await issuedBy(pidRevocationCa, "Status List"))],
                    matched,
                    LOTE_SOURCE,
                ),
            ).resolves.toMatchObject({ verified: true });
            await expect(
                service.checkStatusListSignature(
                    [b64(await issuedBy(walletRevocationCa, "Status List"))],
                    matched,
                    LOTE_SOURCE,
                ),
            ).resolves.toMatchObject({ verified: false });
        });

        it("requires the issuance certificate when only another profile's revocation service is listed", async () => {
            const onlyWalletRevocation = serviceWith([
                {
                    entityId: "pid-provider",
                    services: [
                        { serviceTypeIdentifier: PID_ISSUANCE, cert: pidCa },
                        {
                            serviceTypeIdentifier: WALLET_REVOCATION,
                            cert: walletRevocationCa,
                        },
                    ],
                },
            ]);
            const matched = await credentialMatch(onlyWalletRevocation, [
                b64(await issuedBy(pidCa, "PID")),
            ]);

            await expect(
                onlyWalletRevocation.checkStatusListSignature(
                    [b64(await issuedBy(walletRevocationCa, "Status List"))],
                    matched,
                    LOTE_SOURCE,
                ),
            ).resolves.toMatchObject({ verified: false });
            await expect(
                onlyWalletRevocation.checkStatusListSignature(
                    [b64(await issuedBy(pidCa, "Status List"))],
                    matched,
                    LOTE_SOURCE,
                ),
            ).resolves.toMatchObject({ verified: true });
        });

        it("gives the mdoc library one entry per credential issuer service with its paired status signers", async () => {
            const eaaCa = await selfSigned("EAA Provider CA", true);
            const withEaa = serviceWith([
                {
                    entityId: "pid-and-wallet-provider",
                    services: [
                        {
                            serviceTypeIdentifier: WALLET_ISSUANCE,
                            cert: walletCa,
                        },
                        {
                            serviceTypeIdentifier: WALLET_REVOCATION,
                            cert: walletRevocationCa,
                        },
                        { serviceTypeIdentifier: PID_ISSUANCE, cert: pidCa },
                        {
                            serviceTypeIdentifier: PID_REVOCATION,
                            cert: pidRevocationCa,
                        },
                    ],
                },
                {
                    entityId: "eaa-provider",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: eaaCa },
                    ],
                },
            ]);
            const der = ({ cert }: Cert) => new Uint8Array(cert.rawData);

            await expect(
                withEaa.getTrustedCertificateEntries(LOTE_SOURCE),
            ).resolves.toEqual([
                { issuance: [der(pidCa)], status: [der(pidRevocationCa)] },
                { issuance: [der(eaaCa)], status: [der(eaaCa)] },
            ]);
        });

        it("shares one status array between the mdoc entries of a service type", async () => {
            const secondPidCa = await selfSigned("Second PID CA", true);
            const entries = await serviceWith([
                {
                    entityId: "pid-provider",
                    services: [
                        { serviceTypeIdentifier: PID_ISSUANCE, cert: pidCa },
                        {
                            serviceTypeIdentifier: PID_ISSUANCE,
                            cert: secondPidCa,
                        },
                        {
                            serviceTypeIdentifier: PID_REVOCATION,
                            cert: pidRevocationCa,
                        },
                    ],
                },
            ]).getTrustedCertificateEntries(LOTE_SOURCE);

            expect(entries).toHaveLength(2);
            expect(entries[0].status).toEqual([
                new Uint8Array(pidRevocationCa.cert.rawData),
            ]);
            expect(entries[1].status).toBe(entries[0].status);
        });

        it("drops mdoc entries and status signers whose certificate does not parse", async () => {
            const warn = vi.fn();
            const withBrokenCerts = new CredentialChainValidationService(
                {
                    getTrustStore: vi.fn().mockResolvedValue({
                        entities: [
                            {
                                entityId: "broken-revocation",
                                services: [
                                    {
                                        serviceTypeIdentifier: PID_ISSUANCE,
                                        certValue: b64(pidCa),
                                    },
                                    {
                                        serviceTypeIdentifier: PID_REVOCATION,
                                        certValue: "not a certificate",
                                    },
                                ],
                            },
                            {
                                entityId: "broken-issuance",
                                services: [
                                    {
                                        serviceTypeIdentifier: ISSUANCE,
                                        certValue: "not a certificate",
                                    },
                                ],
                            },
                        ],
                    }),
                } as any,
                new X509ValidationService(),
                {
                    setContext: vi.fn(),
                    error: vi.fn(),
                    warn,
                    debug: vi.fn(),
                } as any,
                noCrlChecks,
            );

            // No status signer is left for the PID entry: the mdoc library
            // then rejects its status lists instead of trusting another
            // certificate.
            await expect(
                withBrokenCerts.getTrustedCertificateEntries(LOTE_SOURCE),
            ).resolves.toEqual([
                { issuance: [new Uint8Array(pidCa.cert.rawData)], status: [] },
            ]);
            expect(warn).toHaveBeenCalledTimes(2);
        });

        it("drops a trust-list certificate encoded as hex instead of base64", async () => {
            // ETSI TS 119 602 lists carry base64 DER; other encodings are not
            // guessed at.
            const warn = vi.fn();
            const service = new CredentialChainValidationService(
                {
                    getTrustStore: vi.fn().mockResolvedValue({
                        entities: [
                            {
                                entityId: "hex-issuance",
                                services: [
                                    {
                                        serviceTypeIdentifier: ISSUANCE,
                                        certValue: Buffer.from(
                                            b64(pidCa),
                                            "base64",
                                        ).toString("hex"),
                                    },
                                ],
                            },
                        ],
                    }),
                } as any,
                new X509ValidationService(),
                {
                    setContext: vi.fn(),
                    error: vi.fn(),
                    warn,
                    debug: vi.fn(),
                } as any,
                noCrlChecks,
            );

            await expect(
                service.getTrustedCertificateEntries(LOTE_SOURCE),
            ).resolves.toEqual([]);
            expect(warn).toHaveBeenCalledTimes(1);
        });
    });

    describe("entity with a pinned issuance certificate in pathEnd mode", () => {
        it("accepts a status list whose path ends at the pinned certificate only", async () => {
            const pinned = await selfSigned("Pinned Issuer", false);
            const service = serviceWith([
                {
                    entityId: "issuer",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: pinned },
                    ],
                },
            ]);
            const policy = { pinnedCertMode: "pathEnd" as const };
            const matched = await credentialMatch(
                service,
                [b64(pinned)],
                policy,
            );
            expect(matched?.matchMode).toBe("pathEnd-pinned");

            await expect(
                service.checkStatusListSignature(
                    [b64(pinned)],
                    matched,
                    LOTE_SOURCE,
                    policy,
                ),
            ).resolves.toMatchObject({ verified: true });
            await expect(
                service.checkStatusListSignature(
                    [b64(await selfSigned("Attacker", false))],
                    matched,
                    LOTE_SOURCE,
                    policy,
                ),
            ).resolves.toMatchObject({ verified: false });
        });

        it("rejects a credential and a status list issued by the pinned certificate, which is no CA", async () => {
            const pinned = await selfSigned("Pinned Issuer", false);
            const service = serviceWith([
                {
                    entityId: "issuer",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: pinned },
                    ],
                },
            ]);
            const policy = { pinnedCertMode: "pathEnd" as const };

            const result = await service.validateChain(
                [b64(await issuedBy(pinned, "Credential"))],
                LOTE_SOURCE,
                policy,
            );

            expect(result).toMatchObject({
                verified: false,
                error: "certificate_path_invalid",
            });
            expect(result.errorDetails).toContain("is not a CA");

            const matched = await credentialMatch(
                service,
                [b64(pinned)],
                policy,
            );
            await expect(
                service.checkStatusListSignature(
                    [b64(await issuedBy(pinned, "Status List"))],
                    matched,
                    LOTE_SOURCE,
                    policy,
                ),
            ).resolves.toMatchObject({ verified: false });
        });
    });

    describe("RFC 5280 path constraints", () => {
        async function issuedWith(
            issuer: Cert,
            name: string,
            extensions: x509.Extension[],
        ): Promise<Cert> {
            const keys = await generateKeys();
            const cert = await x509.X509CertificateGenerator.create({
                serialNumber: String(serial++).padStart(2, "0"),
                subject: `CN=${name}`,
                issuer: issuer.cert.subject,
                notBefore: new Date(Date.now() - 60_000),
                notAfter: new Date(Date.now() + 3_600_000),
                publicKey: keys.publicKey,
                signingKey: issuer.keys.privateKey,
                signingAlgorithm: algorithm,
                extensions,
            });
            return { cert, keys };
        }

        it("rejects a signer issued under an intermediate without cA, as in RP_WS_SM_IssuerIntegrity_034a_UF", async () => {
            const anchor = await selfSigned("CA-PP-I", true);
            const service = serviceWith([
                {
                    entityId: "PP-I",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: anchor },
                    ],
                },
            ]);
            const notCa = await issuedWith(anchor, "Not a CA", [
                new x509.BasicConstraintsExtension(false, undefined, true),
                new x509.KeyUsagesExtension(
                    x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign,
                    true,
                ),
            ]);
            const signer = await issuedBy(notCa, "Signer");

            const result = await service.validateChain(
                [b64(signer), b64(notCa)],
                LOTE_SOURCE,
            );

            expect(result).toMatchObject({
                verified: false,
                matchedEntity: null,
                error: "certificate_path_invalid",
            });
            expect(result.errorDetails).toContain('subject="CN=Not a CA"');
        });

        it("rejects a signer with an unknown critical extension, as in RP_WS_SM_IssuerIntegrity_037a_UF", async () => {
            const anchor = await selfSigned("CA-PP-A", true);
            const service = serviceWith([
                {
                    entityId: "PP-A",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: anchor },
                    ],
                },
            ]);
            const signer = await issuedWith(anchor, "Signer", [
                new x509.Extension(
                    "1.3.6.1.4.1.55555.1.1",
                    true,
                    new Uint8Array([0x05, 0x00]),
                ),
            ]);

            const result = await service.validateChain(
                [b64(signer)],
                LOTE_SOURCE,
            );

            expect(result).toMatchObject({
                verified: false,
                error: "certificate_path_invalid",
            });
            expect(result.errorDetails).toContain(
                "unsupported critical extension 1.3.6.1.4.1.55555.1.1",
            );
        });

        it("checks only the signing certificate when it is pinned", async () => {
            const notCa = await selfSigned("Not a CA", false);
            const pinned = await issuedBy(notCa, "Pinned Signer");
            const service = serviceWith([
                {
                    entityId: "issuer",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: pinned },
                    ],
                },
            ]);

            const result = await service.validateChain(
                [b64(pinned), b64(notCa)],
                LOTE_SOURCE,
            );

            expect(result.verified).toBe(true);
            expect(result.matchedEntity?.matchMode).toBe("leaf-pinned");
        });

        it("checks the status list path up to the revocation CA it matched, also when another entity pins its signer", async () => {
            const issuerCa = await selfSigned("Issuer CA", true);
            const revocationCa = await selfSigned("Revocation CA", true);
            const notCa = await issuedWith(revocationCa, "Not a CA", [
                new x509.BasicConstraintsExtension(false, undefined, true),
            ]);
            const statusSigner = await issuedBy(notCa, "Status List");
            const service = serviceWith([
                // Listed first: pins the status list signer, so the status
                // list's path matches this entity before the issuer's.
                {
                    entityId: "other",
                    services: [
                        {
                            serviceTypeIdentifier: REVOCATION,
                            cert: statusSigner,
                        },
                    ],
                },
                {
                    entityId: "issuer",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                        {
                            serviceTypeIdentifier: REVOCATION,
                            cert: revocationCa,
                        },
                    ],
                },
            ]);
            const matched = await credentialMatch(service, [
                b64(await issuedBy(issuerCa, "Credential")),
            ]);
            expect(matched?.entity.entityId).toBe("issuer");

            await expect(
                service.checkStatusListSignature(
                    [b64(statusSigner), b64(notCa)],
                    matched,
                    LOTE_SOURCE,
                ),
            ).resolves.toMatchObject({
                verified: false,
                error: "certificate_path_invalid",
                errorDetails: expect.stringContaining(
                    "Certificate path constraint",
                ),
            });
        });
    });

    describe("listed intermediate CA below a root the trust list does not name", () => {
        /** A CA certificate issued by `issuer`, valid by default. */
        async function intermediate(issuer: Cert, name: string): Promise<Cert> {
            const keys = await generateKeys();
            const cert = await x509.X509CertificateGenerator.create({
                serialNumber: String(serial++).padStart(2, "0"),
                subject: `CN=${name}`,
                issuer: issuer.cert.subject,
                notBefore: new Date(Date.now() - 60_000),
                notAfter: new Date(Date.now() + 3_600_000),
                publicKey: keys.publicKey,
                signingKey: issuer.keys.privateKey,
                signingAlgorithm: algorithm,
                extensions: [
                    new x509.BasicConstraintsExtension(true, undefined, true),
                ],
            });
            return { cert, keys };
        }

        it("accepts a credential whose x5c goes on past the listed intermediate to the root", async () => {
            const root = await selfSigned("Unlisted Root", true);
            const issuerCa = await intermediate(root, "Issuer CA");
            const service = serviceWith([
                {
                    entityId: "issuer",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                    ],
                },
            ]);
            const signer = await issuedBy(issuerCa, "Signer");

            const result = await service.validateChain(
                [b64(signer), b64(issuerCa), b64(root)],
                LOTE_SOURCE,
            );

            expect(result).toMatchObject({
                verified: true,
                matchedEntity: {
                    entity: { entityId: "issuer" },
                    matchMode: "ca",
                },
            });
            expect(result.path?.map((cert) => cert.subject)).toEqual([
                "CN=Signer",
                "CN=Issuer CA",
            ]);
        });

        it("does not check the validity period of the root above the listed intermediate", async () => {
            const keys = await generateKeys();
            const expiredRoot = {
                keys,
                cert: await x509.X509CertificateGenerator.createSelfSigned({
                    serialNumber: String(serial++).padStart(2, "0"),
                    name: "CN=Expired Root",
                    notBefore: new Date(Date.now() - 7_200_000),
                    notAfter: new Date(Date.now() - 3_600_000),
                    keys,
                    signingAlgorithm: algorithm,
                    extensions: [
                        new x509.BasicConstraintsExtension(
                            true,
                            undefined,
                            true,
                        ),
                    ],
                }),
            };
            const issuerCa = await intermediate(expiredRoot, "Issuer CA");
            const service = serviceWith([
                {
                    entityId: "issuer",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                    ],
                },
            ]);

            const result = await service.validateChain(
                [
                    b64(await issuedBy(issuerCa, "Signer")),
                    b64(issuerCa),
                    b64(expiredRoot),
                ],
                LOTE_SOURCE,
            );

            expect(result.verified).toBe(true);
        });

        it("still ends the path at a listed root above a listed intermediate", async () => {
            const root = await selfSigned("Listed Root", true);
            const issuerCa = await intermediate(root, "Issuer CA");
            const service = serviceWith([
                {
                    entityId: "intermediate",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                    ],
                },
                {
                    entityId: "root",
                    services: [{ serviceTypeIdentifier: ISSUANCE, cert: root }],
                },
            ]);

            const result = await service.validateChain(
                [b64(await issuedBy(issuerCa, "Signer")), b64(issuerCa)],
                LOTE_SOURCE,
            );

            expect(result.matchedEntity?.entity.entityId).toBe("root");
            expect(result.path).toHaveLength(3);
        });

        it("does not end the path at a listed certificate of another service type", async () => {
            const root = await selfSigned("Unlisted Root", true);
            const walletCa = await intermediate(root, "Wallet CA");
            const service = serviceWith([
                {
                    entityId: "wallet-provider",
                    services: [
                        {
                            serviceTypeIdentifier: WALLET_ISSUANCE,
                            cert: walletCa,
                        },
                    ],
                },
            ]);

            const result = await service.validateChain(
                [
                    b64(await issuedBy(walletCa, "Credential")),
                    b64(walletCa),
                    b64(root),
                ],
                LOTE_SOURCE,
            );

            expect(result).toMatchObject({
                verified: false,
                error: "no_trusted_entity_match",
            });
        });

        it("accepts a status list whose x5c goes on past the listed revocation CA", async () => {
            const root = await selfSigned("Unlisted Root", true);
            const issuerCa = await intermediate(root, "Issuer CA");
            const revocationCa = await intermediate(root, "Revocation CA");
            const service = serviceWith([
                {
                    entityId: "issuer",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                        {
                            serviceTypeIdentifier: REVOCATION,
                            cert: revocationCa,
                        },
                    ],
                },
            ]);
            const matched = await credentialMatch(service, [
                b64(await issuedBy(issuerCa, "Signer")),
                b64(issuerCa),
                b64(root),
            ]);

            await expect(
                service.checkStatusListSignature(
                    [
                        b64(await issuedBy(revocationCa, "Status List")),
                        b64(revocationCa),
                        b64(root),
                    ],
                    matched,
                    LOTE_SOURCE,
                ),
            ).resolves.toMatchObject({ verified: true });
        });

        it("classifies the issuer as PID issuer when the PID-listed intermediate is followed by the root", async () => {
            const root = await selfSigned("Unlisted Root", true);
            const issuerCa = await intermediate(root, "Issuer CA");
            const service = serviceWith([
                {
                    entityId: "eaa-provider",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                    ],
                },
                {
                    entityId: "pid-provider",
                    services: [
                        { serviceTypeIdentifier: PID_ISSUANCE, cert: issuerCa },
                    ],
                },
            ]);

            const result = await service.validateChain(
                [
                    b64(await issuedBy(issuerCa, "Signer")),
                    b64(issuerCa),
                    b64(root),
                ],
                LOTE_SOURCE,
            );

            expect(result).toMatchObject({
                verified: true,
                matchedEntity: { issuanceServiceType: ISSUANCE },
                pidIssuer: true,
            });
        });

        // The path goes past the listed CA, so only the pin matches it as
        // built. Cutting it at the CA must not turn that into a match of the
        // CA because the trust list names it first.
        describe("with the signing certificate pinned as well", () => {
            let root: Cert;
            let issuerCa: Cert;
            let signer: Cert;
            let x5c: string[];

            beforeEach(async () => {
                root = await selfSigned("Unlisted Root", true);
                issuerCa = await intermediate(root, "Issuer CA");
                signer = await issuedBy(issuerCa, "Signer");
                x5c = [b64(signer), b64(issuerCa), b64(root)];
            });

            const orders = [
                { order: "CA listed first", caFirst: true },
                { order: "pin listed first", caFirst: false },
            ];

            for (const { order, caFirst } of orders) {
                it(`matches the pin within one entity (${order})`, async () => {
                    const services = [
                        { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                        { serviceTypeIdentifier: ISSUANCE, cert: signer },
                    ];
                    const service = serviceWith([
                        {
                            entityId: "issuer",
                            services: caFirst ? services : services.reverse(),
                        },
                    ]);

                    const matched = await credentialMatch(service, x5c);

                    expect(matched?.matchMode).toBe("leaf-pinned");
                    expect(matched?.issuanceCert.equal(signer.cert)).toBe(true);
                    // The entity lists no revocation service, so the matched
                    // certificate signs the status list, not another one
                    // under the CA.
                    await expect(
                        service.checkStatusListSignature(
                            x5c,
                            matched,
                            LOTE_SOURCE,
                        ),
                    ).resolves.toMatchObject({ verified: true });
                    await expect(
                        service.checkStatusListSignature(
                            [
                                b64(await issuedBy(issuerCa, "Other Signer")),
                                b64(issuerCa),
                                b64(root),
                            ],
                            matched,
                            LOTE_SOURCE,
                        ),
                    ).resolves.toMatchObject({ verified: false });
                });

                it(`takes the status list signers of the entity that pins it (${order})`, async () => {
                    const caRevocation = await selfSigned(
                        "CA Revocation",
                        true,
                    );
                    const pinRevocation = await selfSigned(
                        "Pin Revocation",
                        true,
                    );
                    const entity = (
                        entityId: string,
                        issuance: Cert,
                        revocation: Cert,
                    ) => ({
                        entityId,
                        services: [
                            { serviceTypeIdentifier: ISSUANCE, cert: issuance },
                            {
                                serviceTypeIdentifier: REVOCATION,
                                cert: revocation,
                            },
                        ],
                    });
                    const entities = [
                        entity("lists-ca", issuerCa, caRevocation),
                        entity("pins-signer", signer, pinRevocation),
                    ];
                    const service = serviceWith(
                        caFirst ? entities : entities.reverse(),
                    );

                    const matched = await credentialMatch(service, x5c);

                    expect(matched).toMatchObject({
                        entity: { entityId: "pins-signer" },
                        matchMode: "leaf-pinned",
                    });
                    for (const [revocationCa, verified] of [
                        [pinRevocation, true],
                        [caRevocation, false],
                    ] as const) {
                        await expect(
                            service.checkStatusListSignature(
                                [b64(await issuedBy(revocationCa, "Status"))],
                                matched,
                                LOTE_SOURCE,
                            ),
                        ).resolves.toMatchObject({ verified });
                    }
                });

                it(`checks the path constraints of the pinned certificate only (${order})`, async () => {
                    const notCa = await issuedBy(issuerCa, "Not a CA");
                    const pinned = await issuedBy(notCa, "Pinned Signer");
                    const services = [
                        { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                        { serviceTypeIdentifier: ISSUANCE, cert: pinned },
                    ];
                    const service = serviceWith([
                        {
                            entityId: "issuer",
                            services: caFirst ? services : services.reverse(),
                        },
                    ]);

                    await expect(
                        service.validateChain(
                            [b64(pinned), b64(notCa), b64(issuerCa), b64(root)],
                            LOTE_SOURCE,
                        ),
                    ).resolves.toMatchObject({
                        verified: true,
                        matchedEntity: { matchMode: "leaf-pinned" },
                    });
                });

                it(`accepts a status list whose pinned signer has an issuer that is no CA (${order})`, async () => {
                    const revocationCa = await intermediate(
                        root,
                        "Revocation CA",
                    );
                    const notCa = await issuedBy(revocationCa, "Not a CA");
                    const statusSigner = await issuedBy(notCa, "Status List");
                    const revocation = [
                        {
                            serviceTypeIdentifier: REVOCATION,
                            cert: revocationCa,
                        },
                        {
                            serviceTypeIdentifier: REVOCATION,
                            cert: statusSigner,
                        },
                    ];
                    const service = serviceWith([
                        {
                            entityId: "issuer",
                            services: [
                                {
                                    serviceTypeIdentifier: ISSUANCE,
                                    cert: issuerCa,
                                },
                                ...(caFirst
                                    ? revocation
                                    : revocation.reverse()),
                            ],
                        },
                    ]);
                    const matched = await credentialMatch(
                        service,
                        x5c.slice(0, 2),
                    );

                    await expect(
                        service.checkStatusListSignature(
                            [
                                b64(statusSigner),
                                b64(notCa),
                                b64(revocationCa),
                                b64(root),
                            ],
                            matched,
                            LOTE_SOURCE,
                        ),
                    ).resolves.toMatchObject({ verified: true });
                });

                it(`keeps the PID rules and takes the pin's signers when the CA is listed as PID issuer (${order})`, async () => {
                    const pidRevocation = await selfSigned("PID Status", true);
                    const eaaRevocation = await selfSigned("EAA Status", true);
                    const issuance = [
                        { serviceTypeIdentifier: PID_ISSUANCE, cert: issuerCa },
                        { serviceTypeIdentifier: ISSUANCE, cert: signer },
                    ];
                    const service = serviceWith([
                        {
                            entityId: "issuer",
                            services: [
                                ...(caFirst ? issuance : issuance.reverse()),
                                {
                                    serviceTypeIdentifier: PID_REVOCATION,
                                    cert: pidRevocation,
                                },
                                {
                                    serviceTypeIdentifier: REVOCATION,
                                    cert: eaaRevocation,
                                },
                            ],
                        },
                    ]);

                    const result = await service.validateChain(
                        x5c,
                        LOTE_SOURCE,
                    );

                    expect(result).toMatchObject({
                        verified: true,
                        matchedEntity: { issuanceServiceType: ISSUANCE },
                        pidIssuer: true,
                    });
                    for (const [revocationCa, verified] of [
                        [eaaRevocation, true],
                        [pidRevocation, false],
                    ] as const) {
                        await expect(
                            service.checkStatusListSignature(
                                [b64(await issuedBy(revocationCa, "Status"))],
                                result.matchedEntity,
                                LOTE_SOURCE,
                            ),
                        ).resolves.toMatchObject({ verified });
                    }
                });

                it(`does not match the pinned signing certificate in pathEnd mode (${order})`, async () => {
                    const services = [
                        { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                        { serviceTypeIdentifier: ISSUANCE, cert: signer },
                    ];
                    const service = serviceWith([
                        {
                            entityId: "issuer",
                            services: caFirst ? services : services.reverse(),
                        },
                    ]);

                    await expect(
                        credentialMatch(service, x5c, {
                            pinnedCertMode: "pathEnd",
                        }),
                    ).resolves.toMatchObject({ matchMode: "ca" });
                });
            }

            it("counts as PID issuer when only listed certificates connect the pin to the PID issuer CA", async () => {
                const eaaCa = await intermediate(issuerCa, "EAA CA");
                const pinned = await issuedBy(eaaCa, "Pinned Signer");
                const service = serviceWith([
                    {
                        entityId: "issuer",
                        services: [
                            {
                                serviceTypeIdentifier: PID_ISSUANCE,
                                cert: issuerCa,
                            },
                            { serviceTypeIdentifier: ISSUANCE, cert: eaaCa },
                            { serviceTypeIdentifier: ISSUANCE, cert: pinned },
                        ],
                    },
                ]);

                await expect(
                    service.validateChain(
                        [b64(pinned), b64(root)],
                        LOTE_SOURCE,
                    ),
                ).resolves.toMatchObject({
                    verified: true,
                    matchedEntity: {
                        matchMode: "leaf-pinned",
                        issuanceServiceType: ISSUANCE,
                    },
                    pidIssuer: true,
                });
            });

            it("matches the pin when only the trust list continues the path, with a root of another service type", async () => {
                const service = serviceWith([
                    {
                        entityId: "issuer",
                        services: [
                            { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                            { serviceTypeIdentifier: ISSUANCE, cert: signer },
                            { serviceTypeIdentifier: REVOCATION, cert: root },
                        ],
                    },
                ]);

                await expect(
                    credentialMatch(service, x5c.slice(0, 2)),
                ).resolves.toMatchObject({ matchMode: "leaf-pinned" });
            });

            it("takes the status list signers of every entity that pins it", async () => {
                const revocationCa = await selfSigned("Second Status", true);
                const service = serviceWith([
                    {
                        entityId: "lists-ca",
                        services: [
                            { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                        ],
                    },
                    {
                        entityId: "pins-first",
                        services: [
                            { serviceTypeIdentifier: ISSUANCE, cert: signer },
                        ],
                    },
                    {
                        entityId: "pins-second",
                        services: [
                            { serviceTypeIdentifier: ISSUANCE, cert: signer },
                            {
                                serviceTypeIdentifier: REVOCATION,
                                cert: revocationCa,
                            },
                        ],
                    },
                ]);
                const matched = await credentialMatch(service, x5c);

                expect(matched?.entity.entityId).toBe("pins-first");
                await expect(
                    service.checkStatusListSignature(
                        [b64(await issuedBy(revocationCa, "Status"))],
                        matched,
                        LOTE_SOURCE,
                    ),
                ).resolves.toMatchObject({ verified: true });
            });

            it("matches the topmost listed CA when the signing certificate is a listed CA itself", async () => {
                const signingCa = await intermediate(issuerCa, "Signing CA");
                const service = serviceWith([
                    {
                        entityId: "lists-signer",
                        services: [
                            {
                                serviceTypeIdentifier: ISSUANCE,
                                cert: signingCa,
                            },
                        ],
                    },
                    {
                        entityId: "lists-ca",
                        services: [
                            { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                        ],
                    },
                ]);

                await expect(
                    credentialMatch(service, [
                        b64(signingCa),
                        b64(issuerCa),
                        b64(root),
                    ]),
                ).resolves.toMatchObject({ entity: { entityId: "lists-ca" } });
            });

            it("matches the first listed when the path ends at the listed CA", async () => {
                const services = [
                    { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                    { serviceTypeIdentifier: ISSUANCE, cert: signer },
                ];
                const withoutRoot = x5c.slice(0, 2);

                await expect(
                    credentialMatch(
                        serviceWith([{ entityId: "issuer", services }]),
                        withoutRoot,
                    ),
                ).resolves.toMatchObject({ matchMode: "ca" });
                await expect(
                    credentialMatch(
                        serviceWith([
                            {
                                entityId: "issuer",
                                services: [...services].reverse(),
                            },
                        ]),
                        withoutRoot,
                    ),
                ).resolves.toMatchObject({ matchMode: "leaf-pinned" });
            });

            it("still checks a status list against its signer CA when another entity pins the status list's signer", async () => {
                const revocationCa = await intermediate(root, "Revocation CA");
                const statusSigner = await issuedBy(revocationCa, "Status");
                const service = serviceWith([
                    {
                        entityId: "issuer",
                        services: [
                            { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                            {
                                serviceTypeIdentifier: REVOCATION,
                                cert: revocationCa,
                            },
                        ],
                    },
                    {
                        entityId: "other",
                        services: [
                            {
                                serviceTypeIdentifier: REVOCATION,
                                cert: statusSigner,
                            },
                        ],
                    },
                ]);
                const matched = await credentialMatch(service, x5c);

                await expect(
                    service.checkStatusListSignature(
                        [b64(statusSigner), b64(revocationCa), b64(root)],
                        matched,
                        LOTE_SOURCE,
                    ),
                ).resolves.toMatchObject({ verified: true });
            });
        });

        it("matches the listed CA although a later entity lists a certificate that does not parse", async () => {
            const root = await selfSigned("Unlisted Root", true);
            const issuerCa = await intermediate(root, "Issuer CA");
            const unparseable = {
                cert: { rawData: new Uint8Array(3) },
            } as unknown as Cert;
            const service = serviceWith([
                {
                    entityId: "issuer",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                    ],
                },
                {
                    entityId: "broken",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: unparseable },
                    ],
                },
            ]);

            await expect(
                credentialMatch(service, [
                    b64(await issuedBy(issuerCa, "Signer")),
                    b64(issuerCa),
                    b64(root),
                ]),
            ).resolves.toMatchObject({ matchMode: "ca" });
        });

        it("ends the path at the listed CA in pathEnd mode, also below a pinned certificate that is no CA", async () => {
            const notCaRoot = await selfSigned("Pinned Root", false);
            const issuerCa = await intermediate(notCaRoot, "Issuer CA");
            const service = serviceWith([
                {
                    entityId: "pins-root",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: notCaRoot },
                    ],
                },
                {
                    entityId: "lists-ca",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                    ],
                },
            ]);

            await expect(
                credentialMatch(
                    service,
                    [
                        b64(await issuedBy(issuerCa, "Signer")),
                        b64(issuerCa),
                        b64(notCaRoot),
                    ],
                    { pinnedCertMode: "pathEnd" },
                ),
            ).resolves.toMatchObject({
                entity: { entityId: "lists-ca" },
                matchMode: "ca",
            });
        });
    });

    describe("issuance certificate listed by more than one entity", () => {
        let issuerCa: Cert;
        let firstRevocationCa: Cert;
        let secondRevocationCa: Cert;
        let eaaRevocationCa: Cert;
        let service: CredentialChainValidationService;

        beforeEach(async () => {
            issuerCa = await selfSigned("Shared Issuer CA", true);
            firstRevocationCa = await selfSigned("First Revocation CA", true);
            secondRevocationCa = await selfSigned("Second Revocation CA", true);
            eaaRevocationCa = await selfSigned("EAA Revocation CA", true);
            service = serviceWith([
                {
                    entityId: "first",
                    services: [
                        { serviceTypeIdentifier: PID_ISSUANCE, cert: issuerCa },
                        {
                            serviceTypeIdentifier: PID_REVOCATION,
                            cert: firstRevocationCa,
                        },
                    ],
                },
                {
                    entityId: "second",
                    services: [
                        { serviceTypeIdentifier: PID_ISSUANCE, cert: issuerCa },
                        {
                            serviceTypeIdentifier: PID_REVOCATION,
                            cert: secondRevocationCa,
                        },
                    ],
                },
                {
                    entityId: "eaa",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                        {
                            serviceTypeIdentifier: REVOCATION,
                            cert: eaaRevocationCa,
                        },
                    ],
                },
            ]);
        });

        it("matches the first entity and names the others with the same service type", async () => {
            const matched = await credentialMatch(service, [
                b64(await issuedBy(issuerCa, "PID")),
            ]);

            expect(matched?.entity.entityId).toBe("first");
            expect(
                matched?.alsoListedBy?.map((entity) => entity.entityId),
            ).toEqual(["second"]);
        });

        it("accepts a status list under the revocation CA of either entity of the same service type", async () => {
            const matched = await credentialMatch(service, [
                b64(await issuedBy(issuerCa, "PID")),
            ]);

            for (const revocationCa of [
                firstRevocationCa,
                secondRevocationCa,
            ]) {
                await expect(
                    service.checkStatusListSignature(
                        [b64(await issuedBy(revocationCa, "Status List"))],
                        matched,
                        LOTE_SOURCE,
                    ),
                ).resolves.toMatchObject({ verified: true });
            }
        });

        it("rejects a status list under the revocation CA of an entity that lists the certificate with another type", async () => {
            const matched = await credentialMatch(service, [
                b64(await issuedBy(issuerCa, "PID")),
            ]);

            await expect(
                service.checkStatusListSignature(
                    [b64(await issuedBy(eaaRevocationCa, "Status List"))],
                    matched,
                    LOTE_SOURCE,
                ),
            ).resolves.toMatchObject({
                verified: false,
                error: "no_trusted_entity_match",
            });
        });

        it("merges the mdoc entries of one certificate and service type, not those of another type", async () => {
            const der = ({ cert }: Cert) => new Uint8Array(cert.rawData);

            await expect(
                service.getTrustedCertificateEntries(LOTE_SOURCE),
            ).resolves.toEqual([
                {
                    issuance: [der(issuerCa)],
                    status: [der(firstRevocationCa), der(secondRevocationCa)],
                },
                { issuance: [der(issuerCa)], status: [der(eaaRevocationCa)] },
            ]);
        });

        it("adds the issuance certificate once when neither entity lists a revocation service", async () => {
            const entries = await serviceWith([
                {
                    entityId: "first",
                    services: [
                        { serviceTypeIdentifier: PID_ISSUANCE, cert: issuerCa },
                    ],
                },
                {
                    entityId: "second",
                    services: [
                        { serviceTypeIdentifier: PID_ISSUANCE, cert: issuerCa },
                    ],
                },
            ]).getTrustedCertificateEntries(LOTE_SOURCE);

            expect(entries).toEqual([
                {
                    issuance: [new Uint8Array(issuerCa.cert.rawData)],
                    status: [new Uint8Array(issuerCa.cert.rawData)],
                },
            ]);
        });

        describe("pinned instead of a CA", () => {
            it("accepts a status list under the revocation CA of the second entity that pins it", async () => {
                const pinned = await selfSigned("Pinned Issuer", false);
                const firstRevocationCa = await selfSigned(
                    "First Revocation CA",
                    true,
                );
                const secondRevocationCa = await selfSigned(
                    "Second Revocation CA",
                    true,
                );
                const service = serviceWith(
                    [firstRevocationCa, secondRevocationCa].map(
                        (revocationCa, index) => ({
                            entityId: `issuer-${index + 1}`,
                            services: [
                                {
                                    serviceTypeIdentifier: ISSUANCE,
                                    cert: pinned,
                                },
                                {
                                    serviceTypeIdentifier: REVOCATION,
                                    cert: revocationCa,
                                },
                            ],
                        }),
                    ),
                );
                const matched = await credentialMatch(service, [b64(pinned)]);
                expect(matched?.matchMode).toBe("leaf-pinned");
                expect(matched?.entity.entityId).toBe("issuer-1");
                expect(
                    matched?.alsoListedBy?.map((entity) => entity.entityId),
                ).toEqual(["issuer-2"]);

                await expect(
                    service.checkStatusListSignature(
                        [
                            b64(
                                await issuedBy(
                                    secondRevocationCa,
                                    "Status List",
                                ),
                            ),
                        ],
                        matched,
                        LOTE_SOURCE,
                    ),
                ).resolves.toMatchObject({ verified: true });
                // Revocation services are listed, so the pinned certificate
                // itself does not sign.
                await expect(
                    service.checkStatusListSignature(
                        [b64(pinned)],
                        matched,
                        LOTE_SOURCE,
                    ),
                ).resolves.toMatchObject({
                    verified: false,
                    error: "no_trusted_entity_match",
                });
            });
        });

        describe("when only one of the entities lists a revocation service", () => {
            // Either entity may come first in the trust list.
            const orders = [
                ["without revocation service first", true],
                ["with revocation service first", false],
            ] as const;
            const mixed = (issuerOnlyFirst: boolean) => {
                const issuerOnly = {
                    entityId: "issuer-only",
                    services: [
                        { serviceTypeIdentifier: PID_ISSUANCE, cert: issuerCa },
                    ],
                };
                const withRevocation = {
                    entityId: "with-revocation",
                    services: [
                        { serviceTypeIdentifier: PID_ISSUANCE, cert: issuerCa },
                        {
                            serviceTypeIdentifier: PID_REVOCATION,
                            cert: secondRevocationCa,
                        },
                    ],
                };
                return serviceWith(
                    issuerOnlyFirst
                        ? [issuerOnly, withRevocation]
                        : [withRevocation, issuerOnly],
                );
            };

            for (const [order, issuerOnlyFirst] of orders) {
                it(`rejects a status list signed under the issuance certificate (${order})`, async () => {
                    const service = mixed(issuerOnlyFirst);
                    const matched = await credentialMatch(service, [
                        b64(await issuedBy(issuerCa, "PID")),
                    ]);

                    await expect(
                        service.checkStatusListSignature(
                            [b64(await issuedBy(issuerCa, "Status List"))],
                            matched,
                            LOTE_SOURCE,
                        ),
                    ).resolves.toMatchObject({
                        verified: false,
                        error: "no_trusted_entity_match",
                    });
                    await expect(
                        service.checkStatusListSignature(
                            [
                                b64(
                                    await issuedBy(
                                        secondRevocationCa,
                                        "Status List",
                                    ),
                                ),
                            ],
                            matched,
                            LOTE_SOURCE,
                        ),
                    ).resolves.toMatchObject({ verified: true });
                });

                it(`gives the merged mdoc entry only the revocation certificate (${order})`, async () => {
                    await expect(
                        mixed(issuerOnlyFirst).getTrustedCertificateEntries(
                            LOTE_SOURCE,
                        ),
                    ).resolves.toEqual([
                        {
                            issuance: [new Uint8Array(issuerCa.cert.rawData)],
                            status: [
                                new Uint8Array(secondRevocationCa.cert.rawData),
                            ],
                        },
                    ]);
                });
            }
        });
    });

    describe("entity with an EAA/Revocation service", () => {
        let issuerCa: Cert;
        let revocationCa: Cert;
        let otherRevocationCa: Cert;
        const entities = () => [
            {
                // Both entities share one name: entities are told apart by
                // certificate, not by entityId.
                entityId: "Club",
                services: [
                    { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                    { serviceTypeIdentifier: REVOCATION, cert: revocationCa },
                ],
            },
            {
                entityId: "Club",
                services: [
                    {
                        serviceTypeIdentifier: REVOCATION,
                        cert: otherRevocationCa,
                    },
                ],
            },
        ];

        beforeEach(async () => {
            issuerCa = await selfSigned("Issuer CA", true);
            revocationCa = await selfSigned("Revocation CA", true);
            otherRevocationCa = await selfSigned("Other Revocation CA", true);
        });

        it("accepts only a status list signed under its own revocation certificate", async () => {
            const service = serviceWith(entities());
            const matched = await credentialMatch(service, [
                b64(await issuedBy(issuerCa, "Credential")),
            ]);

            await expect(
                service.checkStatusListSignature(
                    [b64(await issuedBy(revocationCa, "Status List"))],
                    matched,
                    LOTE_SOURCE,
                ),
            ).resolves.toMatchObject({ verified: true });
            await expect(
                service.checkStatusListSignature(
                    [b64(await issuedBy(issuerCa, "Status List"))],
                    matched,
                    LOTE_SOURCE,
                ),
            ).resolves.toMatchObject({ verified: false });
            await expect(
                service.checkStatusListSignature(
                    [b64(await issuedBy(otherRevocationCa, "Status List"))],
                    matched,
                    LOTE_SOURCE,
                ),
            ).resolves.toMatchObject({ verified: false });
        });

        it("accepts a pinned revocation certificate as leaf, not as the issuer of the status list signer", async () => {
            const pinnedRevocation = await selfSigned(
                "Pinned Revocation",
                false,
            );
            const service = serviceWith([
                {
                    entityId: "Club",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                        {
                            serviceTypeIdentifier: REVOCATION,
                            cert: pinnedRevocation,
                        },
                    ],
                },
            ]);
            const matched = await credentialMatch(service, [
                b64(await issuedBy(issuerCa, "Credential")),
            ]);
            const below = [
                b64(await issuedBy(pinnedRevocation, "Status List")),
            ];

            await expect(
                service.checkStatusListSignature(
                    [b64(pinnedRevocation)],
                    matched,
                    LOTE_SOURCE,
                ),
            ).resolves.toMatchObject({ verified: true });
            await expect(
                service.checkStatusListSignature(below, matched, LOTE_SOURCE),
            ).resolves.toMatchObject({ verified: false });
            // In pathEnd mode the path ends at the pinned certificate, but a
            // certificate that is no CA issues no certificates.
            await expect(
                service.checkStatusListSignature(below, matched, LOTE_SOURCE, {
                    pinnedCertMode: "pathEnd",
                }),
            ).resolves.toMatchObject({ verified: false });
        });
    });

    /**
     * Two key chains imported with the same private key each get their own
     * self-signed root with the same subject. A leaf signed with that key
     * verifies under both roots, so the path must end at the root of the
     * service type being checked (the demo tenant's attestation and status
     * list key chains shared a key).
     */
    describe("issuance and revocation CAs with the same subject and key", () => {
        async function selfSignedWith(
            keys: CryptoKeyPair,
            name: string,
        ): Promise<Cert> {
            const cert = await x509.X509CertificateGenerator.createSelfSigned({
                serialNumber: String(serial++).padStart(2, "0"),
                name: `CN=${name}`,
                notBefore: new Date(Date.now() - 60_000),
                notAfter: new Date(Date.now() + 3_600_000),
                keys,
                signingAlgorithm: algorithm,
                extensions: [
                    new x509.BasicConstraintsExtension(true, undefined, true),
                ],
            });
            return { cert, keys };
        }

        let issuanceRoot: Cert;
        let revocationRoot: Cert;

        beforeEach(async () => {
            const sharedKey = await generateKeys();
            issuanceRoot = await selfSignedWith(
                sharedKey,
                "Demo Tenant Root CA",
            );
            revocationRoot = await selfSignedWith(
                sharedKey,
                "Demo Tenant Root CA",
            );
        });

        for (const order of ["issuance first", "revocation first"] as const) {
            it(`accepts the status list and the credential (${order})`, async () => {
                const services = [
                    { serviceTypeIdentifier: PID_ISSUANCE, cert: issuanceRoot },
                    {
                        serviceTypeIdentifier: PID_REVOCATION,
                        cert: revocationRoot,
                    },
                ];
                const service = serviceWith([
                    {
                        entityId: "PID Provider",
                        services:
                            order === "issuance first"
                                ? services
                                : [...services].reverse(),
                    },
                ]);

                const credentialResult = await service.validateChain(
                    [b64(await issuedBy(issuanceRoot, "Demo Tenant"))],
                    LOTE_SOURCE,
                );
                expect(credentialResult.verified).toBe(true);
                expect(credentialResult.path?.at(-1)?.serialNumber).toBe(
                    issuanceRoot.cert.serialNumber,
                );

                await expect(
                    service.checkStatusListSignature(
                        [b64(await issuedBy(revocationRoot, "Demo Tenant"))],
                        credentialResult.matchedEntity,
                        LOTE_SOURCE,
                    ),
                ).resolves.toMatchObject({ verified: true });
            });
        }

        function withOtherEntity(otherRoot: Cert) {
            // The other entity is listed first, so its root is the first
            // candidate with the right subject.
            return serviceWith([
                {
                    entityId: "Other",
                    services: [
                        {
                            serviceTypeIdentifier: PID_REVOCATION,
                            cert: otherRoot,
                        },
                    ],
                },
                {
                    entityId: "PID Provider",
                    services: [
                        {
                            serviceTypeIdentifier: PID_ISSUANCE,
                            cert: issuanceRoot,
                        },
                        {
                            serviceTypeIdentifier: PID_REVOCATION,
                            cert: revocationRoot,
                        },
                    ],
                },
            ]);
        }

        it("prefers the matched entity's revocation root over another entity's root with the same subject and key", async () => {
            const otherRoot = await selfSignedWith(
                issuanceRoot.keys,
                "Demo Tenant Root CA",
            );
            const service = withOtherEntity(otherRoot);
            const matched = await credentialMatch(service, [
                b64(await issuedBy(issuanceRoot, "Demo Tenant")),
            ]);

            await expect(
                service.checkStatusListSignature(
                    [b64(await issuedBy(revocationRoot, "Demo Tenant"))],
                    matched,
                    LOTE_SOURCE,
                ),
            ).resolves.toMatchObject({ verified: true });
        });

        it("rejects a status list signed under another entity's root with the same subject", async () => {
            const otherRoot = await selfSigned("Demo Tenant Root CA", true);
            const service = withOtherEntity(otherRoot);
            const matched = await credentialMatch(service, [
                b64(await issuedBy(issuanceRoot, "Demo Tenant")),
            ]);

            await expect(
                service.checkStatusListSignature(
                    [b64(await issuedBy(otherRoot, "Demo Tenant"))],
                    matched,
                    LOTE_SOURCE,
                ),
            ).resolves.toMatchObject({ verified: false });
        });
    });

    // Every listed certificate is in the path builder's pool, and each one
    // with the issuer's subject costs a signature check; whoever publishes a
    // list decides how many there are.
    describe("with 100 listed certificates sharing an issuer's subject", () => {
        const tooManyChecks =
            "Certificate path not found within 64 signature checks";

        afterEach(() => {
            vi.restoreAllMocks();
        });

        /** `ca` listed as `serviceType` after 100 certificates with its subject. */
        async function crowded(ca: Cert, serviceType: string) {
            const decoys = await sameSubjectCertificates(ca.cert.subject, 100);
            return [
                ...decoys.map((cert) => ({
                    serviceTypeIdentifier: serviceType,
                    cert: { cert, keys: ca.keys },
                })),
                { serviceTypeIdentifier: serviceType, cert: ca },
            ];
        }

        it("rejects a credential with chain_build_failed after 64 signature checks", async () => {
            const issuerCa = await chainCa("CN=Crowded Issuer CA");
            const service = serviceWith([
                {
                    entityId: "issuer",
                    services: await crowded(issuerCa, ISSUANCE),
                },
            ]);
            const { x5c } = await chainBelow(issuerCa, 1);
            const verify = vi.spyOn(x509.X509Certificate.prototype, "verify");

            await expect(
                service.validateChain(x5c, LOTE_SOURCE),
            ).resolves.toMatchObject({
                verified: false,
                matchedEntity: null,
                error: "chain_build_failed",
                errorDetails: expect.stringContaining(
                    `Error: ${tooManyChecks}`,
                ),
            });
            expect(verify).toHaveBeenCalledTimes(64);
        });

        // Classifying the issuer builds the path again with the PID-listed
        // certificates first; a credential that cannot be classified must
        // not be spared the rules for PIDs.
        it("rejects a credential whose PID classification takes more than 64 signature checks", async () => {
            const issuerCa = await chainCa("CN=Crowded Issuer CA");
            const service = serviceWith([
                {
                    entityId: "pid lookalikes",
                    services: (await crowded(issuerCa, PID_ISSUANCE)).slice(
                        0,
                        -1,
                    ),
                },
                {
                    entityId: "issuer",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                    ],
                },
            ]);
            // The CA in x5c ends the path for the match within two checks.
            const { x5c } = await chainBelow(issuerCa, 1);

            await expect(
                service.validateChain(
                    [
                        ...x5c,
                        Buffer.from(issuerCa.cert.rawData).toString("base64"),
                    ],
                    LOTE_SOURCE,
                ),
            ).resolves.toMatchObject({
                verified: false,
                error: "chain_build_failed",
                errorDetails: expect.stringContaining(
                    `Error: ${tooManyChecks}`,
                ),
            });
        });

        it("rejects a status list after 64 signature checks", async () => {
            const issuerCa = await chainCa("CN=Issuer CA");
            const revocationCa = await chainCa("CN=Crowded Revocation CA");
            const service = serviceWith([
                {
                    entityId: "issuer",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                        ...(await crowded(revocationCa, REVOCATION)),
                    ],
                },
            ]);
            const matched = await credentialMatch(
                service,
                (await chainBelow(issuerCa, 1)).x5c,
            );
            const { x5c } = await chainBelow(revocationCa, 1);
            const verify = vi.spyOn(x509.X509Certificate.prototype, "verify");

            await expect(
                service.checkStatusListSignature(x5c, matched, LOTE_SOURCE),
            ).resolves.toMatchObject({ verified: false });
            expect(verify).toHaveBeenCalledTimes(64);
        });
    });

    // The chain builder's work grows with the square of the chain's length.
    // The wallet decides how long a credential's x5c is, the issuer's status
    // list host how long a status list's is.
    describe("x5c of more than ten certificates", () => {
        const tooLong = "x5c holds 11 certificates; at most 10 are accepted";
        let issuerCa: Cert;
        let service: CredentialChainValidationService;

        beforeEach(async () => {
            issuerCa = await chainCa("CN=Length Issuer CA");
            service = serviceWith([
                {
                    entityId: "issuer",
                    services: [
                        { serviceTypeIdentifier: ISSUANCE, cert: issuerCa },
                    ],
                },
            ]);
        });

        afterEach(() => {
            vi.restoreAllMocks();
        });

        it("accepts a credential whose x5c holds ten certificates", async () => {
            const { x5c } = await chainBelow(issuerCa, 10);

            await expect(credentialMatch(service, x5c)).resolves.not.toBeNull();
        });

        it("rejects a credential whose x5c holds eleven certificates as invalid_x5c, without building", async () => {
            const { x5c } = await chainBelow(issuerCa, 11);
            const build = vi.spyOn(CertificatePathBuilder.prototype, "build");

            await expect(
                service.validateChain(x5c, LOTE_SOURCE),
            ).resolves.toEqual({
                verified: false,
                matchedEntity: null,
                error: "invalid_x5c",
                errorDetails: tooLong,
            });
            expect(build).not.toHaveBeenCalled();
        });

        it("rejects a credential whose x5c holds eleven certificates also without a trust list", async () => {
            const { x5c } = await chainBelow(issuerCa, 11);

            await expect(
                service.validateChain(x5c, undefined),
            ).resolves.toEqual({
                verified: false,
                matchedEntity: null,
                error: "invalid_x5c",
                errorDetails: tooLong,
            });
        });

        it("still names a certificate that cannot be parsed", async () => {
            await expect(
                service.validateChain(["not a certificate"], LOTE_SOURCE),
            ).resolves.toMatchObject({
                verified: false,
                error: "invalid_x5c",
                errorDetails: expect.stringMatching(
                    /^Failed to parse x5c chain: /,
                ),
            });
        });

        it("rejects a status list whose x5c holds eleven certificates, without building", async () => {
            const matched = await credentialMatch(
                service,
                (await chainBelow(issuerCa, 1)).x5c,
            );
            const { x5c } = await chainBelow(issuerCa, 11);
            const build = vi.spyOn(CertificatePathBuilder.prototype, "build");

            await expect(
                service.checkStatusListSignature(x5c, matched, LOTE_SOURCE),
            ).resolves.toMatchObject({ verified: false });
            expect(build).not.toHaveBeenCalled();
        });
    });
});

describe("CredentialChainValidationService — CRL of the issuer path", () => {
    const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
    const ISSUANCE = "http://uri.etsi.org/19602/SvcType/PID/Issuance";
    const LOTE_SOURCE = {
        lotes: [{ url: "https://trust.example/lote.jwt" }],
    } as TrustListSource;
    const CRL_URL = "http://crl.example/root.crl";
    const INTERMEDIATE_CRL_URL = "http://crl.example/intermediate.crl";
    const strict = { revocation: { enabled: true, failClosed: true } };
    const bestEffort = { revocation: { enabled: true, failClosed: false } };
    let serial = 1;

    type Cert = { cert: x509.X509Certificate; keys: CryptoKeyPair };

    const generateKeys = () =>
        crypto.subtle.generateKey(algorithm, true, [
            "sign",
            "verify",
        ]) as Promise<CryptoKeyPair>;

    async function rootCa(name: string): Promise<Cert> {
        const keys = await generateKeys();
        const cert = await x509.X509CertificateGenerator.createSelfSigned({
            serialNumber: String(serial++).padStart(2, "0"),
            name: `CN=${name}`,
            notBefore: new Date(Date.now() - 60_000),
            notAfter: new Date(Date.now() + 3_600_000),
            keys,
            signingAlgorithm: algorithm,
            extensions: [
                new x509.BasicConstraintsExtension(true, undefined, true),
            ],
        });
        return { cert, keys };
    }

    /** A certificate `issuer` issued, naming `crlUrl` as its CRL distribution point. */
    async function issuedBy(
        issuer: Cert,
        name: string,
        {
            crlUrl,
            ca = false,
            notAfter = new Date(Date.now() + 3_600_000),
        }: { crlUrl?: string; ca?: boolean; notAfter?: Date } = {},
    ): Promise<Cert> {
        const keys = await generateKeys();
        const extensions: x509.Extension[] = [];
        if (ca) {
            extensions.push(
                new x509.BasicConstraintsExtension(true, undefined, true),
            );
        }
        if (crlUrl) {
            extensions.push(new x509.CRLDistributionPointsExtension([crlUrl]));
        }
        const cert = await x509.X509CertificateGenerator.create({
            serialNumber: String(serial++).padStart(2, "0"),
            subject: `CN=${name}`,
            issuer: issuer.cert.subject,
            notBefore: new Date(Date.now() - 7_200_000),
            notAfter,
            publicKey: keys.publicKey,
            signingKey: issuer.keys.privateKey,
            signingAlgorithm: algorithm,
            extensions,
        });
        return { cert, keys };
    }

    /**
     * A CA certificate with subject and key of `ca`, issued by `issuer`.
     * Anyone can create one: it takes only the public key of `ca`.
     */
    async function lookalikeOf(ca: Cert, issuer: Cert): Promise<Cert> {
        const cert = await x509.X509CertificateGenerator.create({
            serialNumber: String(serial++).padStart(2, "0"),
            subject: ca.cert.subject,
            issuer: issuer.cert.subject,
            notBefore: new Date(Date.now() - 60_000),
            notAfter: new Date(Date.now() + 3_600_000),
            publicKey: ca.cert.publicKey,
            signingKey: issuer.keys.privateKey,
            signingAlgorithm: algorithm,
            extensions: [
                new x509.BasicConstraintsExtension(true, undefined, true),
                await x509.SubjectKeyIdentifierExtension.create(
                    ca.cert.publicKey,
                ),
            ],
        });
        return { cert, keys: ca.keys };
    }

    const b64 = ({ cert }: Cert) =>
        Buffer.from(cert.rawData).toString("base64");

    /**
     * A service whose trust list lists `listed` in one entity and that
     * checks the certificates of a path with `revocation`.
     */
    function serviceListing(
        listed: Cert | Cert[],
        revocation: CertificatePathRevocation,
    ) {
        return serviceListingEntities(
            [[listed].flat().map((cert) => ({ cert }))],
            revocation,
        );
    }

    /** As {@link serviceListing}, with one entity per list of services. */
    function serviceListingEntities(
        entities: Array<Array<{ cert: Cert; type?: string }>>,
        revocation: CertificatePathRevocation,
    ) {
        const warn = vi.fn();
        const service = new CredentialChainValidationService(
            {
                getTrustStore: vi.fn().mockResolvedValue({
                    entities: entities.map((services, index) => ({
                        entityId: `pid-provider-${index}`,
                        services: services.map(({ cert, type = ISSUANCE }) => ({
                            serviceTypeIdentifier: type,
                            certValue: b64(cert),
                        })),
                    })),
                    discarded: [],
                }),
            } as any,
            new X509ValidationService(),
            {
                setContext: vi.fn(),
                error: vi.fn(),
                warn,
                debug: vi.fn(),
            } as any,
            revocation,
        );
        return { service, warn };
    }

    let root: Cert;

    beforeEach(async () => {
        root = await rootCa("PID Provider Root CA");
    });

    describe("with a fake revocation check", () => {
        const notRevoked: CertificateRevocationStatus = { isValid: true };
        const revokedAt = new Date("2026-01-02T03:04:05.000Z");

        /**
         * A revocation check that answers with the status `statuses` gives
         * for a certificate, a promise that never settles for `"pending"`,
         * and {@link notRevoked} for any other certificate. `pending`
         * resolves once a check that never settles has started.
         */
        function revocationOf(
            statuses: Array<[Cert, CertificateRevocationStatus | "pending"]>,
        ) {
            const bySerial = new Map(
                statuses.map(([{ cert }, status]) => [
                    cert.serialNumber,
                    status,
                ]),
            );
            let started!: () => void;
            const pending = new Promise<void>((resolve) => {
                started = resolve;
            });
            const checkRevocation = vi.fn(
                (
                    cert: x509.X509Certificate,
                    _issuer: x509.X509Certificate,
                ): Promise<CertificateRevocationStatus> => {
                    const status =
                        bySerial.get(cert.serialNumber) ?? notRevoked;
                    if (status !== "pending") return Promise.resolve(status);
                    started();
                    return new Promise(() => {});
                },
            );
            return { checkRevocation, pending };
        }

        it("accepts a signing certificate that is not revoked, checked against its CA", async () => {
            const signer = await issuedBy(root, "PID Signer", {
                crlUrl: CRL_URL,
            });
            const revocation = revocationOf([]);
            const { service } = serviceListing(root, revocation);

            await expect(
                service.validateChain([b64(signer)], LOTE_SOURCE, strict),
            ).resolves.toMatchObject({ verified: true });
            expect(revocation.checkRevocation).toHaveBeenCalledTimes(1);
            const [cert, issuer] = revocation.checkRevocation.mock.calls[0];
            expect(cert.equal(signer.cert)).toBe(true);
            expect(issuer.equal(root.cert)).toBe(true);
        });

        it("rejects a revoked signing certificate in every mode", async () => {
            const signer = await issuedBy(root, "PID Signer", {
                crlUrl: CRL_URL,
            });
            const { service } = serviceListing(
                root,
                revocationOf([
                    [
                        signer,
                        { isValid: false, revokedAt, reason: "keyCompromise" },
                    ],
                ]),
            );

            for (const policy of [strict, bestEffort]) {
                await expect(
                    service.validateChain([b64(signer)], LOTE_SOURCE, policy),
                ).resolves.toMatchObject({
                    verified: false,
                    matchedEntity: null,
                    error: "certificate_revoked",
                    errorDetails: `Certificate revoked: subject="CN=PID Signer", serialNumber=${signer.cert.serialNumber}, revokedAt=${revokedAt.toISOString()}, reason=keyCompromise`,
                });
            }
        });

        it("checks no certificate at or above a listed intermediate CA when the x5c goes on to its root", async () => {
            // The intermediate is listed and marked revoked; it must not be
            // checked, as the path ends there.
            const intermediate = await issuedBy(root, "PID Intermediate CA", {
                crlUrl: CRL_URL,
                ca: true,
            });
            const signer = await issuedBy(intermediate, "PID Signer", {
                crlUrl: INTERMEDIATE_CRL_URL,
            });
            const revocation = revocationOf([
                [intermediate, { isValid: false, revokedAt }],
            ]);
            const { service } = serviceListing(intermediate, revocation);

            await expect(
                service.validateChain(
                    [b64(signer), b64(intermediate), b64(root)],
                    LOTE_SOURCE,
                    strict,
                ),
            ).resolves.toMatchObject({ verified: true });
            expect(revocation.checkRevocation).toHaveBeenCalledTimes(1);
            const [cert, issuer] = revocation.checkRevocation.mock.calls[0];
            expect(cert.equal(signer.cert)).toBe(true);
            expect(issuer.equal(intermediate.cert)).toBe(true);
        });

        it("lets the list order alone decide whether a pinned signing certificate below a listed CA is checked", async () => {
            const intermediate = await issuedBy(root, "PID Intermediate CA", {
                ca: true,
            });
            const signer = await issuedBy(intermediate, "PID Signer", {
                crlUrl: INTERMEDIATE_CRL_URL,
            });
            const pastCa = [b64(signer), b64(intermediate), b64(root)];

            for (const { listed, revoked } of [
                { listed: [intermediate, signer], revoked: true },
                { listed: [signer, intermediate], revoked: false },
            ]) {
                // The unsigned x5chain of an mDOC can be cut or continued.
                for (const x5c of [
                    pastCa.slice(0, 1),
                    pastCa.slice(0, 2),
                    pastCa,
                ]) {
                    const { service } = serviceListing(
                        listed,
                        revocationOf([[signer, { isValid: false, revokedAt }]]),
                    );
                    await expect(
                        service.validateChain(x5c, LOTE_SOURCE, strict),
                    ).resolves.toMatchObject(
                        revoked
                            ? { verified: false, error: "certificate_revoked" }
                            : { verified: true },
                    );
                }
            }
        });

        it("checks a pinned signing certificate below the listed CA also when the chain carries a look-alike of that CA", async () => {
            const otherRoot = await rootCa("Other Root CA");
            const intermediate = await issuedBy(root, "PID Intermediate CA", {
                ca: true,
            });
            const direct = await issuedBy(root, "PID Signer", {
                crlUrl: CRL_URL,
            });
            const below = await issuedBy(intermediate, "PID Signer 2", {
                crlUrl: INTERMEDIATE_CRL_URL,
            });
            const lookalike = await lookalikeOf(root, otherRoot);

            for (const [signer, ...chain] of [
                [direct, lookalike],
                [direct, lookalike, otherRoot],
                [below, intermediate, lookalike, otherRoot],
            ]) {
                const revocation = revocationOf([
                    [signer, { isValid: false, revokedAt }],
                ]);
                const { service } = serviceListing([root, signer], revocation);
                for (const policy of [strict, bestEffort]) {
                    await expect(
                        service.validateChain(
                            [signer, ...chain].map(b64),
                            LOTE_SOURCE,
                            policy,
                        ),
                    ).resolves.toMatchObject({
                        verified: false,
                        error: "certificate_revoked",
                    });
                }
            }
        });

        it("leaves a pinned signing certificate to the trust list when the chain does not lead to the listed CA", async () => {
            // Nobody can tell this from a pin that has nothing to do with
            // the listed CA: the list does not name the intermediate.
            const otherRoot = await rootCa("Other Root CA");
            const intermediate = await issuedBy(root, "PID Intermediate CA", {
                ca: true,
            });
            const signer = await issuedBy(intermediate, "PID Signer", {
                crlUrl: INTERMEDIATE_CRL_URL,
            });
            const lookalike = await lookalikeOf(intermediate, otherRoot);
            const revoked = {
                verified: false,
                error: "certificate_revoked",
            };
            const pinned = {
                verified: true,
                matchedEntity: { matchMode: "leaf-pinned" },
            };

            for (const { x5c, expected, checks } of [
                // The signing certificate and the intermediate
                { x5c: [signer, intermediate], expected: revoked, checks: 2 },
                { x5c: [signer], expected: pinned, checks: 0 },
                {
                    x5c: [signer, lookalike, otherRoot],
                    expected: pinned,
                    checks: 0,
                },
            ]) {
                const revocation = revocationOf([
                    [signer, { isValid: false, revokedAt }],
                ]);
                const { service } = serviceListing([root, signer], revocation);
                await expect(
                    service.validateChain(x5c.map(b64), LOTE_SOURCE, strict),
                ).resolves.toMatchObject(expected);
                expect(revocation.checkRevocation).toHaveBeenCalledTimes(
                    checks,
                );
            }
        });

        it("keeps the pin as the match when a look-alike of the listed CA adds a CRL check that passes", async () => {
            const otherRoot = await rootCa("Other Root CA");
            const signer = await issuedBy(root, "PID Signer", {
                crlUrl: CRL_URL,
            });
            const lookalike = await lookalikeOf(root, otherRoot);
            const revocation = revocationOf([]);
            const { service } = serviceListing([root, signer], revocation);

            const result = await service.validateChain(
                [signer, lookalike, otherRoot].map(b64),
                LOTE_SOURCE,
                strict,
            );

            expect(result).toMatchObject({
                verified: true,
                matchedEntity: { matchMode: "leaf-pinned" },
            });
            expect(result).not.toHaveProperty("matchedWith");
            expect(revocation.checkRevocation).toHaveBeenCalledTimes(1);
            const [cert, issuer] = revocation.checkRevocation.mock.calls[0];
            expect(cert.equal(signer.cert)).toBe(true);
            expect(issuer.equal(root.cert)).toBe(true);
        });

        it("checks a listed intermediate below a listed root also when the chain carries a look-alike of the root", async () => {
            const otherRoot = await rootCa("Other Root CA");
            const intermediate = await issuedBy(root, "PID Intermediate CA", {
                crlUrl: CRL_URL,
                ca: true,
            });
            const signer = await issuedBy(intermediate, "PID Signer", {
                crlUrl: INTERMEDIATE_CRL_URL,
            });
            const lookalike = await lookalikeOf(root, otherRoot);
            const { service } = serviceListing(
                [root, intermediate],
                revocationOf([[intermediate, { isValid: false, revokedAt }]]),
            );

            await expect(
                service.validateChain(
                    [signer, intermediate, lookalike, otherRoot].map(b64),
                    LOTE_SOURCE,
                    strict,
                ),
            ).resolves.toMatchObject({
                verified: false,
                error: "certificate_revoked",
                errorDetails: expect.stringContaining(
                    'subject="CN=PID Intermediate CA"',
                ),
            });
        });

        it("checks both the presented and the listed copy of an intermediate when the chain goes past the listed CA", async () => {
            // With the listed CAs first, the path ends at the self-signed
            // copy; the presented path leads through the intermediate.
            const topRoot = await rootCa("Top Root CA");
            const listedCa = await issuedBy(topRoot, "PID Provider CA", {
                ca: true,
            });
            const intermediate = await issuedBy(
                listedCa,
                "PID Intermediate CA",
                { crlUrl: CRL_URL, ca: true },
            );
            const copy = await lookalikeOf(intermediate, intermediate);
            const signer = await issuedBy(intermediate, "PID Signer", {
                crlUrl: INTERMEDIATE_CRL_URL,
            });
            const revocation = revocationOf([]);
            const { service } = serviceListing([listedCa, copy], revocation);

            await expect(
                service.validateChain(
                    [signer, intermediate, topRoot].map(b64),
                    LOTE_SOURCE,
                    strict,
                ),
            ).resolves.toMatchObject({ verified: true });
            const pairs = revocation.checkRevocation.mock.calls.map(
                ([cert, issuer]) => [cert.serialNumber, issuer.serialNumber],
            );
            expect(pairs).toEqual(
                [
                    [signer, intermediate],
                    [intermediate, listedCa],
                    [signer, copy],
                ].map((pair) => pair.map(({ cert }) => cert.serialNumber)),
            );
        });

        it("checks only the presented path when it ends at the listed CA", async () => {
            // The list still names the revoked predecessor of the presented
            // intermediate, with the same subject and key.
            const intermediate = await issuedBy(root, "PID Intermediate CA", {
                crlUrl: CRL_URL,
                ca: true,
            });
            const predecessor = await lookalikeOf(intermediate, root);
            const signer = await issuedBy(intermediate, "PID Signer", {
                crlUrl: INTERMEDIATE_CRL_URL,
            });
            const revocation = revocationOf([
                [predecessor, { isValid: false, revokedAt }],
            ]);
            const { service } = serviceListing([root, predecessor], revocation);

            await expect(
                service.validateChain(
                    [signer, intermediate].map(b64),
                    LOTE_SOURCE,
                    strict,
                ),
            ).resolves.toMatchObject({ verified: true });
            expect(revocation.checkRevocation).toHaveBeenCalledTimes(2);
        });

        it("checks a pinned signing certificate also when the chain leads past its CA to a CA listed after it", async () => {
            // The holder of any certificate under the other CA can issue a
            // look-alike of the unlisted root: the path builder does not
            // require that an issuer is a CA.
            const otherCa = await rootCa("Other Provider CA");
            const otherSigner = await issuedBy(otherCa, "Other Signer");
            const listedCa = await issuedBy(root, "PID Provider CA", {
                ca: true,
            });
            const signer = await issuedBy(listedCa, "PID Signer", {
                crlUrl: CRL_URL,
            });
            const lookalike = await lookalikeOf(root, otherSigner);
            const { service } = serviceListing(
                [listedCa, signer, otherCa],
                revocationOf([[signer, { isValid: false, revokedAt }]]),
            );

            await expect(
                service.validateChain(
                    [signer, lookalike, otherSigner].map(b64),
                    LOTE_SOURCE,
                    strict,
                ),
            ).resolves.toMatchObject({
                verified: false,
                error: "certificate_revoked",
            });
        });

        it("takes the order across entities to decide whether a pinned signing certificate is checked", async () => {
            const signer = await issuedBy(root, "PID Signer", {
                crlUrl: CRL_URL,
            });
            const lookalike = await lookalikeOf(
                root,
                await rootCa("Other Root CA"),
            );

            for (const { entities, verified } of [
                { entities: [root, signer], verified: false },
                { entities: [signer, root], verified: true },
            ]) {
                const revocation = revocationOf([
                    [signer, { isValid: false, revokedAt }],
                ]);
                const { service } = serviceListingEntities(
                    entities.map((cert) => [{ cert }]),
                    revocation,
                );
                await expect(
                    service.validateChain(
                        [signer, lookalike].map(b64),
                        LOTE_SOURCE,
                        strict,
                    ),
                ).resolves.toMatchObject({ verified });
                expect(revocation.checkRevocation).toHaveBeenCalledTimes(
                    verified ? 0 : 1,
                );
            }
        });

        it("does not check a pinned signing certificate for a CA listed only with another service type", async () => {
            const signer = await issuedBy(root, "PID Signer", {
                crlUrl: CRL_URL,
            });
            const revocation = revocationOf([
                [signer, { isValid: false, revokedAt }],
            ]);
            const { service } = serviceListingEntities(
                [
                    [
                        {
                            cert: root,
                            type: "http://uri.etsi.org/19602/SvcType/PID/Revocation",
                        },
                        { cert: signer },
                    ],
                ],
                revocation,
            );

            await expect(
                service.validateChain([b64(signer)], LOTE_SOURCE, strict),
            ).resolves.toMatchObject({
                verified: true,
                matchedEntity: { matchMode: "leaf-pinned" },
            });
            expect(revocation.checkRevocation).not.toHaveBeenCalled();
        });

        it("checks only the signing certificate when a certificate that is no CA leads to the listed CA", async () => {
            // The presenter holds the key of a signing certificate under the
            // listed CA and issues a copy of the unlisted intermediate with
            // it; the CRLs such certificates name must not be fetched.
            const intermediate = await issuedBy(root, "PID Intermediate CA", {
                ca: true,
            });
            const signer = await issuedBy(intermediate, "PID Signer", {
                crlUrl: INTERMEDIATE_CRL_URL,
            });
            const otherSigner = await issuedBy(root, "Other Signer", {
                crlUrl: CRL_URL,
            });
            const copy = await lookalikeOf(intermediate, otherSigner);
            const lookalike = await lookalikeOf(
                root,
                await rootCa("Other Root CA"),
            );
            const revocation = revocationOf([]);
            const { service } = serviceListing([root, signer], revocation);

            await expect(
                service.validateChain(
                    [signer, copy, otherSigner, lookalike].map(b64),
                    LOTE_SOURCE,
                    strict,
                ),
            ).resolves.toMatchObject({ verified: true });
            expect(
                revocation.checkRevocation.mock.calls.map(
                    ([cert]) => cert.subject,
                ),
            ).toEqual(["CN=PID Signer"]);
        });

        it("rejects a chain whose certificates make the path past the listed CA circular, in every mode", async () => {
            // The list names an intermediate but not its root, so presented
            // certificates continue the path past it: a look-alike of that
            // root, issued by a CA of the presenter that has the
            // intermediate's name and, with its own root, issued itself.
            const intermediate = await issuedBy(root, "PID Intermediate CA", {
                ca: true,
            });
            const signer = await issuedBy(intermediate, "PID Signer", {
                crlUrl: INTERMEDIATE_CRL_URL,
            });
            const attackerRoot = await rootCa("PID Provider Root CA");
            const attackerIntermediate = await issuedBy(
                attackerRoot,
                "PID Intermediate CA",
                { ca: true },
            );
            const rootLookalike = await lookalikeOf(root, attackerIntermediate);
            const attackerRootLookalike = await lookalikeOf(
                attackerRoot,
                attackerIntermediate,
            );
            const otherRoot = await rootCa("Other Root CA");
            const lookalike = await lookalikeOf(intermediate, otherRoot);
            const { service } = serviceListing(
                [intermediate, signer],
                revocationOf([[signer, { isValid: false, revokedAt }]]),
            );

            const x5c = [
                signer,
                lookalike,
                otherRoot,
                rootLookalike,
                attackerIntermediate,
                attackerRootLookalike,
            ].map(b64);

            // The path as built is not circular, only the second one.
            await expect(
                service.validateChain(x5c, LOTE_SOURCE),
            ).resolves.toMatchObject({ verified: true });
            for (const policy of [strict, bestEffort]) {
                await expect(
                    service.validateChain(x5c, LOTE_SOURCE, policy),
                ).resolves.toMatchObject({
                    verified: false,
                    error: "chain_build_failed",
                    errorDetails: expect.stringContaining(
                        "Circular dependency",
                    ),
                });
            }
        });

        it("checks each certificate below the listed one against the next", async () => {
            const intermediate = await issuedBy(root, "PID Intermediate CA", {
                crlUrl: CRL_URL,
                ca: true,
            });
            const signer = await issuedBy(intermediate, "PID Signer", {
                crlUrl: INTERMEDIATE_CRL_URL,
            });
            const revocation = revocationOf([
                [intermediate, { isValid: false, revokedAt }],
            ]);
            const { service } = serviceListing(root, revocation);

            await expect(
                service.validateChain(
                    [b64(signer), b64(intermediate)],
                    LOTE_SOURCE,
                    strict,
                ),
            ).resolves.toMatchObject({
                verified: false,
                error: "certificate_revoked",
                errorDetails: expect.stringContaining(
                    'subject="CN=PID Intermediate CA"',
                ),
            });
            const pairs = revocation.checkRevocation.mock.calls.map(
                ([cert, issuer]) => [cert.subject, issuer.subject],
            );
            expect(pairs).toEqual(
                expect.arrayContaining([
                    ["CN=PID Signer", "CN=PID Intermediate CA"],
                    ["CN=PID Intermediate CA", "CN=PID Provider Root CA"],
                ]),
            );
            expect(pairs).toHaveLength(2);
        });

        it("rejects a credential whose revocation cannot be checked only when failing closed", async () => {
            const signer = await issuedBy(root, "PID Signer", {
                crlUrl: CRL_URL,
            });
            const unavailable = revocationOf([
                [signer, { isValid: false, error: `${CRL_URL} unreachable` }],
            ]);

            await expect(
                serviceListing(root, unavailable).service.validateChain(
                    [b64(signer)],
                    LOTE_SOURCE,
                    strict,
                ),
            ).resolves.toMatchObject({
                verified: false,
                error: "certificate_revocation_unavailable",
                errorDetails: `Revocation of the issuer certificate path could not be checked: subject="CN=PID Signer": ${CRL_URL} unreachable`,
            });

            const { service, warn } = serviceListing(root, unavailable);
            const note = vi.fn();
            await runWithLogContext(async () => {
                bindSessionToLogContext({ id: "s1", tenantId: "t1" }, note);
                await expect(
                    service.validateChain(
                        [b64(signer)],
                        LOTE_SOURCE,
                        bestEffort,
                    ),
                ).resolves.toMatchObject({ verified: true });
            });
            expect(note).toHaveBeenCalledExactlyOnceWith(
                expect.stringContaining("accepted in best-effort mode"),
            );
            expect(warn).toHaveBeenCalledWith(
                expect.stringContaining(
                    "accepting the credential in best-effort",
                ),
            );
        });

        it("treats a rejected check as unavailable, never as a pass", async () => {
            const signer = await issuedBy(root, "PID Signer", {
                crlUrl: CRL_URL,
            });
            const rejecting: CertificatePathRevocation = {
                checkRevocation: () => Promise.reject(new Error("boom")),
            };

            await expect(
                serviceListing(root, rejecting).service.validateChain(
                    [b64(signer)],
                    LOTE_SOURCE,
                    strict,
                ),
            ).resolves.toMatchObject({
                verified: false,
                error: "certificate_revocation_unavailable",
                errorDetails: `Revocation of the issuer certificate path could not be checked: subject="CN=PID Signer": revocation check failed: boom`,
            });

            const { service, warn } = serviceListing(root, rejecting);
            await expect(
                service.validateChain([b64(signer)], LOTE_SOURCE, bestEffort),
            ).resolves.toMatchObject({ verified: true });
            expect(warn).toHaveBeenCalledWith(
                expect.stringContaining("revocation check failed: boom"),
            );
        });

        it("still reports a revoked certificate next to a rejected check", async () => {
            const intermediate = await issuedBy(root, "PID Intermediate CA", {
                crlUrl: CRL_URL,
                ca: true,
            });
            const signer = await issuedBy(intermediate, "PID Signer", {
                crlUrl: INTERMEDIATE_CRL_URL,
            });
            const revoked = revocationOf([
                [intermediate, { isValid: false, revokedAt }],
            ]);
            const { service } = serviceListing(root, {
                checkRevocation: (cert, issuer) =>
                    cert.subject === "CN=PID Signer"
                        ? Promise.reject(new Error("boom"))
                        : revoked.checkRevocation(cert, issuer),
            });

            for (const policy of [strict, bestEffort]) {
                await expect(
                    service.validateChain(
                        [b64(signer), b64(intermediate)],
                        LOTE_SOURCE,
                        policy,
                    ),
                ).resolves.toMatchObject({
                    verified: false,
                    error: "certificate_revoked",
                });
            }
        });

        it("treats a status without revocation date or error as unavailable", async () => {
            const signer = await issuedBy(root, "PID Signer", {
                crlUrl: CRL_URL,
            });
            const { service } = serviceListing(
                root,
                revocationOf([[signer, { isValid: false }]]),
            );

            await expect(
                service.validateChain([b64(signer)], LOTE_SOURCE, strict),
            ).resolves.toMatchObject({
                error: "certificate_revocation_unavailable",
                errorDetails: expect.stringContaining(
                    "no CRL could be checked",
                ),
            });
        });

        it("checks nothing with the revocation check disabled", async () => {
            const signer = await issuedBy(root, "PID Signer", {
                crlUrl: CRL_URL,
            });
            const revocation = revocationOf([
                [signer, { isValid: false, revokedAt }],
            ]);
            const { service } = serviceListing(root, revocation);

            for (const policy of [
                {},
                { revocation: { enabled: false, failClosed: false } },
            ]) {
                await expect(
                    service.validateChain([b64(signer)], LOTE_SOURCE, policy),
                ).resolves.toMatchObject({ verified: true });
            }
            expect(revocation.checkRevocation).not.toHaveBeenCalled();
        });

        it("leaves a pinned signing certificate to the trust list", async () => {
            const signer = await issuedBy(root, "Pinned PID Signer", {
                crlUrl: CRL_URL,
            });
            const revocation = revocationOf([
                [signer, { isValid: false, revokedAt }],
            ]);
            const { service } = serviceListing(signer, revocation);

            await expect(
                service.validateChain([b64(signer)], LOTE_SOURCE, strict),
            ).resolves.toMatchObject({
                verified: true,
                matchedEntity: expect.objectContaining({
                    matchMode: "leaf-pinned",
                }),
            });
            expect(revocation.checkRevocation).not.toHaveBeenCalled();
        });

        it("leaves a certificate pinned as path end to the trust list", async () => {
            // A pinned certificate is no CA, so a path that ends at it after
            // other certificates breaks the path constraints; it is the only
            // certificate of the path, and nothing is checked.
            const pinned = await issuedBy(root, "Pinned PID Signer", {
                crlUrl: CRL_URL,
            });
            const revocation = revocationOf([
                [pinned, { isValid: false, revokedAt }],
            ]);
            const { service } = serviceListing(pinned, revocation);

            await expect(
                service.validateChain([b64(pinned)], LOTE_SOURCE, {
                    ...strict,
                    pinnedCertMode: "pathEnd",
                }),
            ).resolves.toMatchObject({
                verified: true,
                matchedEntity: expect.objectContaining({
                    matchMode: "pathEnd-pinned",
                }),
            });
            expect(revocation.checkRevocation).not.toHaveBeenCalled();
        });

        it("checks nothing for a chain that matches no trusted entity", async () => {
            const untrusted = await rootCa("Untrusted Root CA");
            const signer = await issuedBy(untrusted, "Untrusted Signer", {
                crlUrl: CRL_URL,
            });
            const revocation = revocationOf([]);
            const { service } = serviceListing(root, revocation);

            await expect(
                service.validateChain(
                    [b64(signer), b64(untrusted)],
                    LOTE_SOURCE,
                    strict,
                ),
            ).resolves.toMatchObject({
                verified: false,
                error: "no_trusted_entity_match",
            });
            expect(revocation.checkRevocation).not.toHaveBeenCalled();
        });

        it("checks nothing for a path with an expired certificate", async () => {
            const signer = await issuedBy(root, "Expired PID Signer", {
                crlUrl: CRL_URL,
                notAfter: new Date(Date.now() - 3_600_000),
            });
            const revocation = revocationOf([]);
            const { service } = serviceListing(root, revocation);

            await expect(
                service.validateChain([b64(signer)], LOTE_SOURCE, strict),
            ).resolves.toMatchObject({
                verified: false,
                error: "certificate_expired",
            });
            expect(revocation.checkRevocation).not.toHaveBeenCalled();
        });

        it("reports a revoked certificate before one that could not be checked", async () => {
            const intermediate = await issuedBy(root, "PID Intermediate CA", {
                crlUrl: CRL_URL,
                ca: true,
            });
            const signer = await issuedBy(intermediate, "PID Signer", {
                crlUrl: INTERMEDIATE_CRL_URL,
            });
            const { service } = serviceListing(
                root,
                revocationOf([
                    [signer, { isValid: false, error: "unreachable" }],
                    [intermediate, { isValid: false, revokedAt }],
                ]),
            );

            await expect(
                service.validateChain(
                    [b64(signer), b64(intermediate)],
                    LOTE_SOURCE,
                    strict,
                ),
            ).resolves.toMatchObject({
                verified: false,
                error: "certificate_revoked",
                errorDetails: expect.stringContaining(
                    'subject="CN=PID Intermediate CA"',
                ),
            });
        });

        describe(`deadline of ${PATH_REVOCATION_DEADLINE_MS / 1000} s`, () => {
            afterEach(() => {
                vi.useRealTimers();
            });

            it("treats a check that has not finished as unavailable", async () => {
                vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
                const signer = await issuedBy(root, "PID Signer", {
                    crlUrl: CRL_URL,
                });
                const revocation = revocationOf([[signer, "pending"]]);
                const { service } = serviceListing(root, revocation);

                const result = service.validateChain(
                    [b64(signer)],
                    LOTE_SOURCE,
                    strict,
                );
                await revocation.pending;
                await vi.advanceTimersByTimeAsync(PATH_REVOCATION_DEADLINE_MS);

                await expect(result).resolves.toMatchObject({
                    verified: false,
                    error: "certificate_revocation_unavailable",
                    errorDetails: expect.stringContaining(
                        `did not finish within ${PATH_REVOCATION_DEADLINE_MS / 1000} s`,
                    ),
                });
            });

            it("still reports a revocation found before the deadline", async () => {
                vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
                const intermediate = await issuedBy(
                    root,
                    "PID Intermediate CA",
                    { crlUrl: CRL_URL, ca: true },
                );
                const signer = await issuedBy(intermediate, "PID Signer", {
                    crlUrl: INTERMEDIATE_CRL_URL,
                });
                const revocation = revocationOf([
                    [signer, "pending"],
                    [intermediate, { isValid: false, revokedAt }],
                ]);
                const { service } = serviceListing(root, revocation);

                const result = service.validateChain(
                    [b64(signer), b64(intermediate)],
                    LOTE_SOURCE,
                    strict,
                );
                await revocation.pending;
                await vi.advanceTimersByTimeAsync(PATH_REVOCATION_DEADLINE_MS);

                await expect(result).resolves.toMatchObject({
                    verified: false,
                    error: "certificate_revoked",
                    errorDetails: expect.stringContaining(
                        'subject="CN=PID Intermediate CA"',
                    ),
                });
            });
        });
    });

    /**
     * The path checked by {@link CrlValidationService}, with CRLs served
     * from memory by a stand-in for the outbound URL policy. A URL without
     * a CRL fails as an unreachable host.
     */
    describe("with the CRL validation service", () => {
        /** A current CRL of `issuer` that revokes `revoked`, for `reason`. */
        async function crlOf(
            issuer: Cert,
            revoked: Cert[] = [],
            reason = x509.X509CrlReason.keyCompromise,
        ) {
            const crl = await x509.X509CrlGenerator.create({
                issuer: issuer.cert.subject,
                thisUpdate: new Date(Date.now() - 1_000),
                nextUpdate: new Date(Date.now() + 3_600_000),
                entries: revoked.map(({ cert }) => ({
                    serialNumber: cert.serialNumber,
                    revocationDate: new Date(Date.now() - 1_000),
                    reason,
                })),
                signingAlgorithm: algorithm,
                signingKey: issuer.keys.privateKey,
            });
            return new Uint8Array(crl.rawData);
        }

        function serviceWithCrls(
            listed: Cert,
            crls: Record<string, Uint8Array>,
        ) {
            const getFollowingRedirects = vi.fn(async (url: string) => {
                const bytes = crls[url];
                if (!bytes) throw new Error(`getaddrinfo ENOTFOUND ${url}`);
                return { status: 200, bytes };
            });
            const { service } = serviceListing(
                listed,
                new CrlCertificatePathRevocation(
                    new CrlValidationService({ getFollowingRedirects } as any),
                ),
            );
            return { service, getFollowingRedirects };
        }

        it("accepts a signing certificate its CA's CRL does not list", async () => {
            const signer = await issuedBy(root, "PID Signer", {
                crlUrl: CRL_URL,
            });
            const other = await issuedBy(root, "Other Signer");
            const { service, getFollowingRedirects } = serviceWithCrls(root, {
                [CRL_URL]: await crlOf(root, [other]),
            });

            await expect(
                service.validateChain([b64(signer)], LOTE_SOURCE, strict),
            ).resolves.toMatchObject({ verified: true });
            expect(getFollowingRedirects).toHaveBeenCalledWith(
                CRL_URL,
                expect.anything(),
            );
        });

        it("rejects a signing certificate below a revoked intermediate CA", async () => {
            const intermediate = await issuedBy(root, "PID Intermediate CA", {
                crlUrl: CRL_URL,
                ca: true,
            });
            const signer = await issuedBy(intermediate, "PID Signer", {
                crlUrl: INTERMEDIATE_CRL_URL,
            });
            const { service } = serviceWithCrls(root, {
                [CRL_URL]: await crlOf(root, [intermediate]),
                [INTERMEDIATE_CRL_URL]: await crlOf(intermediate),
            });

            await expect(
                service.validateChain(
                    [b64(signer), b64(intermediate)],
                    LOTE_SOURCE,
                    strict,
                ),
            ).resolves.toMatchObject({
                verified: false,
                error: "certificate_revoked",
                errorDetails: expect.stringMatching(
                    /subject="CN=PID Intermediate CA".*, reason=keyCompromise$/,
                ),
            });
        });

        it.each([
            ["strict", strict],
            ["best_effort", bestEffort],
        ])(
            "rejects a signing certificate on hold under %s, naming the reason",
            async (_mode, policy) => {
                const signer = await issuedBy(root, "PID Signer", {
                    crlUrl: CRL_URL,
                });
                const { service } = serviceWithCrls(root, {
                    [CRL_URL]: await crlOf(
                        root,
                        [signer],
                        x509.X509CrlReason.certificateHold,
                    ),
                });

                await expect(
                    service.validateChain([b64(signer)], LOTE_SOURCE, policy),
                ).resolves.toMatchObject({
                    verified: false,
                    error: "certificate_revoked",
                    errorDetails: expect.stringMatching(
                        /subject="CN=PID Signer".*, reason=certificateHold$/,
                    ),
                });
            },
        );

        it("does not fetch a CRL for a certificate without a CRL distribution point", async () => {
            const signer = await issuedBy(root, "PID Signer");
            const { service, getFollowingRedirects } = serviceWithCrls(
                root,
                {},
            );

            await expect(
                service.validateChain([b64(signer)], LOTE_SOURCE, strict),
            ).resolves.toMatchObject({ verified: true });
            expect(getFollowingRedirects).not.toHaveBeenCalled();
        });

        it("treats a CRL not signed by the path's issuer as unavailable", async () => {
            const signer = await issuedBy(root, "PID Signer", {
                crlUrl: CRL_URL,
            });
            const impostor = await rootCa("PID Provider Root CA");
            const { service } = serviceWithCrls(root, {
                [CRL_URL]: await crlOf(impostor),
            });

            await expect(
                service.validateChain([b64(signer)], LOTE_SOURCE, strict),
            ).resolves.toMatchObject({
                verified: false,
                error: "certificate_revocation_unavailable",
                errorDetails: expect.stringContaining(
                    'subject="CN=PID Signer"',
                ),
            });
        });
    });
});
