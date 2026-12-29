import { type Logger, UnauthorizedException } from "@nestjs/common";
import { ES256 } from "@owf/crypto";
import {
    CoseKey,
    IdentifierList,
    IdentifierListCwt,
    SignatureAlgorithm,
} from "@owf/mdoc";
import * as x509 from "@peculiar/x509";
import { base64url, exportJWK } from "jose";
import type { MetricService } from "nestjs-otel";
import { describe, expect, it, vi } from "vitest";
import { notesOf } from "../../test/shared/session-notes.js";
import { acceptedSequenceNumbersFake } from "../../test/trust/accepted-trust-list-sequence-numbers.fake.js";
import {
    certificateFailure,
    currentPeriod,
    outsideStates,
    periodsOutside,
} from "../../test/trust/attestation-certificate-periods.fixture.js";
import {
    type ConstraintBreak,
    chainBelow,
    chainCa,
    constraintBreakingChain,
    constraintBreaks,
    sameSubjectCertificates,
} from "../../test/trust/certificate-chain.fixture.js";
import type { ValidityPeriod } from "../shared/utils/certificate-validity.util.js";
import { mdocContext } from "../verifier/presentations/mdoc-context.js";
import { CollectTrustedEntities } from "./application/collect-trusted-entities.js";
import { AttestationStatusRejected } from "./domain/attestation-status-rejected.js";
import { OutdatedTrustListsError } from "./domain/trust-list-freshness.js";
import { RevocationListUnavailableError } from "./revocation-policy.util.js";
import {
    InvalidStatusListTokenError,
    StatusListIndexOutOfRange,
    StatusListVerifierService,
} from "./status-list-verifier.service.js";
import { TrustStoreService } from "./trust-store.service.js";
import {
    RevocationCheckMode,
    ServiceTypeIdentifiers,
    type TrustListRef,
} from "./types.js";
import { WalletAttestationService } from "./wallet-attestation.service.js";
import {
    MatchedTrustedEntity,
    X509ValidationService,
} from "./x509-validation.service.js";

describe("WalletAttestationService trust requirements", () => {
    function createService() {
        return Object.assign(
            Object.create(WalletAttestationService.prototype),
            {
                getIssuer: () => ({ verifyWalletAttestation: vi.fn() }),
                settings: { cryptoToleranceSeconds: 0 },
            },
        ) as WalletAttestationService;
    }

    const attestation = {
        clientAttestationJwt: "signed-attestation",
        clientAttestationPopJwt: "signed-pop",
    };

    it.each([
        ["missing", undefined, true, vi.fn()],
        [
            "signature",
            attestation,
            false,
            vi.fn().mockRejectedValue(new Error("expired")),
        ],
        ["provider", attestation, false, vi.fn()],
    ])(
        "counts a refusal by the failed check: %s",
        async (check, sent, required, verifySignature) => {
            const add = vi.fn();
            const service = Object.assign(createService(), {
                checks: { add },
                getIssuer: () => ({ verifyWalletAttestation: verifySignature }),
            });
            await expect(
                service.verifyWalletAttestation(
                    "tenant",
                    sent,
                    "https://as.example",
                    required,
                    [],
                    RevocationCheckMode.Strict,
                ),
            ).rejects.toThrow(UnauthorizedException);
            expect(add).toHaveBeenCalledExactlyOnceWith(1, {
                tenant_id: "tenant",
                result: "refused",
                failed_check: check,
            });
        },
    );

    it("counts with the metric the dashboard queries", () => {
        const counter = { add: vi.fn() };
        const getCounter = vi.fn(() => counter);
        const unused = {} as never;
        const service = new WalletAttestationService(
            unused,
            unused,
            unused,
            unused,
            unused,
            { cryptoToleranceSeconds: 0 },
            { getCounter } as unknown as MetricService,
        );
        expect(getCounter).toHaveBeenCalledExactlyOnceWith(
            "eudiplo_wallet_attestation_checks",
            expect.anything(),
        );
        expect(service).toHaveProperty("checks", counter);
    });

    it("does not count a request without an optional attestation", async () => {
        const add = vi.fn();
        await Object.assign(createService(), {
            checks: { add },
        }).verifyWalletAttestation(
            "tenant",
            undefined,
            "https://as.example",
            false,
            [],
            RevocationCheckMode.Strict,
        );
        expect(add).not.toHaveBeenCalled();
    });

    it("allows an absent optional attestation", async () => {
        await expect(
            createService().verifyWalletAttestation(
                "tenant",
                undefined,
                "https://as.example",
                false,
                [],
                RevocationCheckMode.Strict,
            ),
        ).resolves.toBeUndefined();
    });

    it("rejects an absent required attestation", async () => {
        await expect(
            createService().verifyWalletAttestation(
                "tenant",
                undefined,
                "https://as.example",
                true,
                [],
                RevocationCheckMode.Strict,
            ),
        ).rejects.toThrow("required but not provided");
    });

    it.each([true, false])(
        "requires provider trust for a presented attestation (required=%s)",
        async (required) => {
            await expect(
                createService().verifyWalletAttestation(
                    "tenant",
                    {
                        clientAttestationJwt: "signed-attestation",
                        clientAttestationPopJwt: "signed-pop",
                    },
                    "https://as.example",
                    required,
                    [],
                    RevocationCheckMode.Strict,
                ),
            ).rejects.toThrow("No wallet provider trust lists configured");
        },
    );

    describe("returns the status entry of an accepted attestation with its x5c", () => {
        const entry = { uri: "https://wp.example/wia", idx: 1337 };
        const attestationJwt = [
            Buffer.from(
                JSON.stringify({ alg: "ES256", x5c: ["leaf", "ca"] }),
            ).toString("base64url"),
            Buffer.from(
                JSON.stringify({
                    client_status: { status: { status_list: entry } },
                }),
            ).toString("base64url"),
            "c2ln",
        ].join(".");

        function accepting(fetchError?: Error) {
            return Object.assign(
                Object.create(WalletAttestationService.prototype),
                {
                    getIssuer: () => ({ verifyWalletAttestation: vi.fn() }),
                    settings: { cryptoToleranceSeconds: 0 },
                    logger: { debug: vi.fn(), warn: vi.fn() },
                    validateWalletSolutionCertificate: vi.fn(async () => ({
                        matchedEntity: null,
                        trustStore: null,
                        certificates: ["leaf", "ca"],
                    })),
                    statusListVerifierService: {
                        getAttestationStatusEntries:
                            StatusListVerifierService.prototype
                                .getAttestationStatusEntries,
                        getAttestationIdentifierListEntries:
                            StatusListVerifierService.prototype
                                .getAttestationIdentifierListEntries,
                        getStatusListJwt: vi.fn(async () => {
                            if (fetchError) throw fetchError;
                            return "status-list-jwt";
                        }),
                        getStatusFromStatusListJwt: vi.fn(() => ({
                            isValid: true,
                            description: "VALID",
                        })),
                    },
                    verifyRevocationListSignature: vi.fn(async () => true),
                },
            ) as WalletAttestationService;
        }

        const verify = (
            service: WalletAttestationService,
            mode: RevocationCheckMode,
            jwt = attestationJwt,
        ) =>
            service.verifyWalletAttestation(
                "tenant",
                { clientAttestationJwt: jwt, clientAttestationPopJwt: "pop" },
                "https://as.example",
                true,
                [{ trustListId: "providers" }],
                mode,
            );

        it.each([
            ["strict, after the check", RevocationCheckMode.Strict, undefined],
            [
                "disabled, without a check",
                RevocationCheckMode.Disabled,
                undefined,
            ],
            [
                "best_effort, when the list cannot be fetched",
                RevocationCheckMode.BestEffort,
                new RevocationListUnavailableError("timeout"),
            ],
        ])("%s", async (_case, mode, fetchError) => {
            await expect(verify(accepting(fetchError), mode)).resolves.toEqual({
                statusList: entry,
                certificates: ["leaf", "ca"],
            });
        });

        it.each([RevocationCheckMode.BestEffort, RevocationCheckMode.Disabled])(
            "%s returns nothing for an attestation without status entry",
            async (mode) => {
                const withoutStatus = `${attestationJwt.split(".")[0]}.e30.c2ln`;
                await expect(
                    verify(accepting(), mode, withoutStatus),
                ).resolves.toBeUndefined();
            },
        );

        it.each([
            ["accepted", "", attestationJwt],
            ["refused", "status", `${attestationJwt.split(".")[0]}.e30.c2ln`],
        ])("counts an attestation as %s (%s)", async (result, check, jwt) => {
            const add = vi.fn();
            const service = Object.assign(accepting(), { checks: { add } });
            await verify(service, RevocationCheckMode.Strict, jwt).catch(
                () => undefined,
            );
            expect(add).toHaveBeenCalledExactlyOnceWith(1, {
                tenant_id: "tenant",
                result,
                failed_check: check,
            });
        });

        it("strict rejects an attestation without status entry", async () => {
            const withoutStatus = `${attestationJwt.split(".")[0]}.e30.c2ln`;
            await expect(
                verify(accepting(), RevocationCheckMode.Strict, withoutStatus),
            ).rejects.toThrow(
                new UnauthorizedException(
                    "Wallet attestation names no status entry: a status_list or identifier_list in client_status.status or status is required",
                ),
            );
        });
    });
});

// The built-in token endpoint returns the message as error_description, so
// it reaches the wallet. Server-side reasons name trust list URLs, including
// INTERNAL_URL for managed lists, and are only the cause, which callers log.
describe("WalletAttestationService error messages for the wallet", () => {
    const internalListUrl =
        "http://eudiplo-internal:3000/issuers/tenant/trust-list/wallets";
    const attestationJwt = `${Buffer.from(
        JSON.stringify({ alg: "ES256", x5c: ["MII"] }),
    ).toString("base64url")}.e30.c2ln`;

    function createService(options: {
        verifyAttestation?: () => Promise<void>;
        getTrustStore?: () => Promise<unknown>;
    }) {
        return Object.assign(
            Object.create(WalletAttestationService.prototype),
            {
                getIssuer: () => ({
                    verifyWalletAttestation:
                        options.verifyAttestation ?? vi.fn(),
                }),
                settings: { cryptoToleranceSeconds: 0 },
                logger: { debug: vi.fn() },
                trustStoreService: {
                    getTrustStore:
                        options.getTrustStore ??
                        (() => Promise.reject(new Error("not reached"))),
                },
            },
        ) as WalletAttestationService;
    }

    function verify(
        service: WalletAttestationService,
        trustLists: TrustListRef[] = [
            { url: internalListUrl, verifierX509Der: "MII" },
        ],
    ): Promise<Error | undefined> {
        return service
            .verifyWalletAttestation(
                "tenant",
                {
                    clientAttestationJwt: attestationJwt,
                    clientAttestationPopJwt: "pop",
                },
                "https://as.example",
                true,
                trustLists,
                RevocationCheckMode.Disabled,
            )
            .then(
                () => undefined,
                (error: Error) => error,
            );
    }

    it.each([
        `Failed to fetch trust list from ${internalListUrl}: connect ECONNREFUSED 10.0.0.7:3000`,
        `Trust list JWT verification failed for ${internalListUrl}: signature verification failed`,
    ])(
        "answers a fixed message when a trust list cannot be loaded (%s)",
        async (reason) => {
            const service = createService({
                getTrustStore: () => Promise.reject(new Error(reason)),
            });

            const error = await verify(service);

            expect(error).toBeInstanceOf(UnauthorizedException);
            expect(error?.message).toBe(
                "Wallet provider trust lists could not be loaded",
            );
            expect((error?.cause as Error).message).toBe(reason);
        },
    );

    it("counts a trust list that cannot be loaded as a failed provider check", async () => {
        const add = vi.fn();
        await verify(
            Object.assign(
                createService({
                    getTrustStore: () => Promise.reject(new Error("timeout")),
                }),
                { checks: { add } },
            ),
        );
        expect(add).toHaveBeenCalledExactlyOnceWith(1, {
            tenant_id: "tenant",
            result: "refused",
            failed_check: "provider",
        });
    });

    it("answers a fixed message for other server-side errors and keeps the reason as cause", async () => {
        const service = createService({});

        // A reference without verification material names its URL.
        const error = await verify(service, [{ url: internalListUrl }]);

        expect(error).toBeInstanceOf(UnauthorizedException);
        expect(error?.message).toBe("Wallet attestation verification failed");
        expect((error?.cause as Error).message).toContain(internalListUrl);
    });

    it("keeps the reason when the attestation the wallet sent is invalid", async () => {
        const service = createService({
            verifyAttestation: () =>
                Promise.reject(new Error("Client attestation jwt has expired")),
        });

        const error = await verify(service);

        expect(error).toBeInstanceOf(UnauthorizedException);
        expect(error?.message).toBe(
            "Wallet attestation verification failed: Client attestation jwt has expired",
        );
    });

    it("keeps the reason when every trust list is outdated", async () => {
        const service = createService({
            getTrustStore: () =>
                Promise.reject(
                    new OutdatedTrustListsError([
                        { list: internalListUrl, nextUpdate: null },
                    ]),
                ),
        });

        const error = await verify(service);

        expect(error).toBeInstanceOf(UnauthorizedException);
        expect(error?.message).toBe(
            "Wallet attestation verification failed: No configured trust list is current: each has no valid NextUpdate or one that has passed, no valid LoTESequenceNumber, or a lower one than a list accepted before",
        );
    });
});

describe("WalletAttestationService status list signature", () => {
    const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
    const b64url = (input: string | ArrayBuffer) =>
        Buffer.from(
            typeof input === "string" ? input : new Uint8Array(input),
        ).toString("base64url");

    /** Status list JWT whose x5c holds a genuine certificate for the signing key. */
    async function signedStatusList() {
        const keys = (await crypto.subtle.generateKey(algorithm, true, [
            "sign",
            "verify",
        ])) as CryptoKeyPair;
        const cert = await x509.X509CertificateGenerator.createSelfSigned({
            serialNumber: "01",
            name: "CN=Status List Signer",
            notBefore: new Date(Date.now() - 60_000),
            notAfter: new Date(Date.now() + 3_600_000),
            keys,
            signingAlgorithm: algorithm,
        });
        const header = b64url(
            JSON.stringify({
                alg: "ES256",
                typ: "statuslist+jwt",
                x5c: [Buffer.from(cert.rawData).toString("base64")],
            }),
        );
        const payload = (lst: string) =>
            b64url(JSON.stringify({ status_list: { bits: 1, lst } }));
        const data = `${header}.${payload("AA")}`;
        const signature = b64url(
            await crypto.subtle.sign(
                algorithm,
                keys.privateKey,
                new TextEncoder().encode(data),
            ),
        );
        return {
            jwt: `${data}.${signature}`,
            forgedJwt: `${header}.${payload("AQ")}.${signature}`,
        };
    }

    function verifyRevocationListSignature(
        jwt: string,
        cryptoImpl: unknown = ES256,
    ): Promise<boolean> {
        const service = Object.assign(
            Object.create(WalletAttestationService.prototype),
            {
                logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
                cryptoImplementationService: {
                    getCryptoFromJwk: () => cryptoImpl,
                },
            },
        );
        return service.verifyRevocationListSignature(
            { type: "statusList", jwt },
            null,
            null,
        );
    }

    it("accepts a correctly signed status list", async () => {
        const { jwt } = await signedStatusList();

        await expect(verifyRevocationListSignature(jwt)).resolves.toBe(true);
    });

    it("rejects a forged payload signed for a genuine x5c", async () => {
        const { forgedJwt } = await signedStatusList();

        await expect(verifyRevocationListSignature(forgedJwt)).resolves.toBe(
            false,
        );
    });

    it("rejects an identifier list without x5chain also without a matched provider", async () => {
        const keys = (await crypto.subtle.generateKey(algorithm, true, [
            "sign",
            "verify",
        ])) as CryptoKeyPair;
        const service = Object.assign(
            Object.create(WalletAttestationService.prototype),
            { logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() } },
        );

        await expect(
            service.verifyRevocationListSignature(
                await signIdentifierList(keys, []),
                null,
                null,
            ),
        ).resolves.toBe(false);
    });

    it("rejects the status list when the signature cannot be checked", async () => {
        const { jwt } = await signedStatusList();
        const throwingCrypto = {
            getVerifier: async () => async () => {
                throw new Error("unsupported key");
            },
        };

        await expect(
            verifyRevocationListSignature(jwt, throwingCrypto),
        ).resolves.toBe(false);
    });
});

// Certificates and status list JWTs of wallet providers, generated per test.
const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
const b64url = (input: string | ArrayBuffer) =>
    Buffer.from(
        typeof input === "string" ? input : new Uint8Array(input),
    ).toString("base64url");
const der = (cert: x509.X509Certificate) =>
    Buffer.from(cert.rawData).toString("base64");

async function keys() {
    return (await crypto.subtle.generateKey(algorithm, true, [
        "sign",
        "verify",
    ])) as CryptoKeyPair;
}

async function ca(
    name: string,
    period: ValidityPeriod = currentPeriod(),
    caKeys?: CryptoKeyPair,
    serialNumber = "01",
) {
    const ownKeys = caKeys ?? (await keys());
    const cert = await x509.X509CertificateGenerator.createSelfSigned({
        serialNumber,
        name: `CN=${name}`,
        ...period,
        keys: ownKeys,
        signingAlgorithm: algorithm,
        extensions: [new x509.BasicConstraintsExtension(true, undefined, true)],
    });
    return { cert, keys: ownKeys };
}

/** A certificate `issuer` issued, a CA one if `isCa`. */
async function issued(
    subject: string,
    issuer: Awaited<ReturnType<typeof ca>>,
    period: ValidityPeriod = currentPeriod(),
    isCa = false,
) {
    const subjectKeys = await keys();
    const cert = await x509.X509CertificateGenerator.create({
        serialNumber: "02",
        subject,
        issuer: issuer.cert.subject,
        ...period,
        publicKey: subjectKeys.publicKey,
        signingKey: issuer.keys.privateKey,
        signingAlgorithm: algorithm,
        extensions: isCa
            ? [new x509.BasicConstraintsExtension(true, 0, true)]
            : [],
    });
    return { cert, keys: subjectKeys };
}

/** Status list JWT signed with `signerKeys`, with `chain` as its x5c. */
async function signStatusList(
    signerKeys: CryptoKeyPair,
    chain: x509.X509Certificate[],
) {
    const data = `${b64url(
        JSON.stringify({
            alg: "ES256",
            typ: "statuslist+jwt",
            x5c: chain.map(der),
        }),
    )}.${b64url(JSON.stringify({ status_list: { bits: 1, lst: "AA" } }))}`;
    const signature = b64url(
        await crypto.subtle.sign(
            algorithm,
            signerKeys.privateKey,
            new TextEncoder().encode(data),
        ),
    );
    return `${data}.${signature}`;
}

/**
 * Status list JWT signed by a leaf certificate that `issuer` issued, valid
 * for `period`, with `intermediates` after it in x5c.
 */
async function statusListUnder(
    issuer: Awaited<ReturnType<typeof ca>>,
    period: ValidityPeriod = currentPeriod(),
    intermediates: x509.X509Certificate[] = [],
) {
    const leaf = await issued("CN=Status List Signer", issuer, period);
    return signStatusList(leaf.keys, [leaf.cert, ...intermediates]);
}

/**
 * Identifier list CWT signed with `signerKeys`, with `chain` in its
 * protected x5chain header, as the service holds it after fetching.
 */
async function signIdentifierList(
    signerKeys: CryptoKeyPair,
    chain: x509.X509Certificate[],
    uri = "https://wp.example/ids",
) {
    const protectedHeaders = new Map<number, unknown>([
        [1, SignatureAlgorithm.ES256],
    ]);
    if (chain.length > 0) {
        protectedHeaders.set(
            33,
            chain.map((cert) => new Uint8Array(cert.rawData)),
        );
    }
    const now = Math.floor(Date.now() / 1000);
    const token = await new IdentifierListCwt({
        payload: {
            uri,
            issuedAt: new Date((now - 60) * 1000),
            expirationTime: new Date((now + 3600) * 1000),
            identifierList: IdentifierList.create({ identifiers: [] }),
        },
        protectedHeaders,
    }).signAndEncode(
        {
            signingKey: CoseKey.fromJwk(
                (await exportJWK(signerKeys.privateKey)) as Record<
                    string,
                    unknown
                >,
            ),
            algorithm: SignatureAlgorithm.ES256,
        },
        { sign: mdocContext.cose.sign1.sign },
    );
    return {
        type: "identifierList" as const,
        list: {
            token,
            cwt: IdentifierListCwt.fromToken(token),
            identifiers: new Set<string>(),
        },
    };
}

describe("WalletAttestationService status list signer", () => {
    /** Verify with the provider CA and `otherCa` both in the trust store. */
    async function verify(
        list: string | Awaited<ReturnType<typeof signIdentifierList>>,
        providerCa: x509.X509Certificate,
        otherCa: x509.X509Certificate,
    ) {
        const issuanceThumbprint = Buffer.from(
            await providerCa.getThumbprint("SHA-256"),
        ).toString("hex");
        const matchedEntity: MatchedTrustedEntity = {
            entity: { entityId: "provider", services: [] },
            issuanceCert: providerCa,
            issuanceThumbprint,
            issuanceIsCa: true,
            issuanceServiceType: ServiceTypeIdentifiers.WalletSolutionIssuance,
            matchMode: "ca",
        };
        const service = Object.assign(
            Object.create(WalletAttestationService.prototype),
            {
                logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
                cryptoImplementationService: {
                    getCryptoFromJwk: () => ES256,
                },
                x509ValidationService: new X509ValidationService(),
            },
        );
        return service.verifyRevocationListSignature(
            typeof list === "string" ? { type: "statusList", jwt: list } : list,
            matchedEntity,
            {
                entities: [
                    {
                        services: [
                            { certValue: der(providerCa) },
                            { certValue: der(otherCa) },
                        ],
                    },
                ],
            },
        );
    }

    it("accepts a status list chained to the provider's attestation CA", async () => {
        const providerCa = await ca("Provider CA");
        const otherCa = await ca("Other Provider CA");

        await expect(
            verify(
                await statusListUnder(providerCa),
                providerCa.cert,
                otherCa.cert,
            ),
        ).resolves.toBe(true);
    });

    describe("of an identifier list", () => {
        it("accepts one chained to the provider's attestation CA", async () => {
            const providerCa = await ca("Provider CA");
            const otherCa = await ca("Other Provider CA");
            const leaf = await issued("CN=Identifier List Signer", providerCa);

            await expect(
                verify(
                    await signIdentifierList(leaf.keys, [leaf.cert]),
                    providerCa.cert,
                    otherCa.cert,
                ),
            ).resolves.toBe(true);
        });

        it("rejects one chained to another provider's CA", async () => {
            const providerCa = await ca("Provider CA");
            const otherCa = await ca("Other Provider CA");
            const leaf = await issued("CN=Identifier List Signer", otherCa);

            await expect(
                verify(
                    await signIdentifierList(leaf.keys, [leaf.cert]),
                    providerCa.cert,
                    otherCa.cert,
                ),
            ).resolves.toBe(false);
        });

        it("rejects one signed with another key than its certificate's", async () => {
            const providerCa = await ca("Provider CA");
            const otherCa = await ca("Other Provider CA");
            const leaf = await issued("CN=Identifier List Signer", providerCa);

            await expect(
                verify(
                    await signIdentifierList(await keys(), [leaf.cert]),
                    providerCa.cert,
                    otherCa.cert,
                ),
            ).resolves.toBe(false);
        });

        it("rejects one without x5chain", async () => {
            const providerCa = await ca("Provider CA");
            const otherCa = await ca("Other Provider CA");

            await expect(
                verify(
                    await signIdentifierList(await keys(), []),
                    providerCa.cert,
                    otherCa.cert,
                ),
            ).resolves.toBe(false);
        });
    });

    /**
     * A provider whose attestation and revocation CAs share subject and key
     * (two key chains imported with one private key): a leaf signed with
     * that key verifies under both, so the path must end at the revocation
     * CA the check expects, whatever the order in the trust store.
     */
    for (const order of [
        "attestation CA first",
        "revocation CA first",
    ] as const) {
        it(`accepts a status list under a revocation CA that shares subject and key with the attestation CA (${order})`, async () => {
            const attestationCa = await ca("Provider Root CA");
            const revocationCert =
                await x509.X509CertificateGenerator.createSelfSigned({
                    serialNumber: "03",
                    name: "CN=Provider Root CA",
                    notBefore: new Date(Date.now() - 60_000),
                    notAfter: new Date(Date.now() + 3_600_000),
                    keys: attestationCa.keys,
                    signingAlgorithm: algorithm,
                    extensions: [
                        new x509.BasicConstraintsExtension(
                            true,
                            undefined,
                            true,
                        ),
                    ],
                });
            const revocationCa = {
                cert: revocationCert,
                keys: attestationCa.keys,
            };
            const thumb = async (cert: x509.X509Certificate) =>
                Buffer.from(await cert.getThumbprint("SHA-256")).toString(
                    "hex",
                );
            const services = [
                {
                    serviceTypeIdentifier:
                        ServiceTypeIdentifiers.WalletSolutionIssuance,
                    certValue: der(attestationCa.cert),
                },
                {
                    serviceTypeIdentifier:
                        ServiceTypeIdentifiers.WalletSolutionRevocation,
                    certValue: der(revocationCa.cert),
                },
            ];
            const matchedEntity: MatchedTrustedEntity = {
                entity: { entityId: "provider", services },
                issuanceCert: attestationCa.cert,
                issuanceThumbprint: await thumb(attestationCa.cert),
                issuanceIsCa: true,
                issuanceServiceType:
                    ServiceTypeIdentifiers.WalletSolutionIssuance,
                matchMode: "ca",
            };
            const service = Object.assign(
                Object.create(WalletAttestationService.prototype),
                {
                    logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
                    cryptoImplementationService: {
                        getCryptoFromJwk: () => ES256,
                    },
                    x509ValidationService: new X509ValidationService(),
                },
            );

            await expect(
                service.verifyRevocationListSignature(
                    {
                        type: "statusList",
                        jwt: await statusListUnder(revocationCa),
                    },
                    matchedEntity,
                    {
                        entities: [
                            {
                                services:
                                    order === "attestation CA first"
                                        ? services
                                        : [...services].reverse(),
                            },
                        ],
                    },
                ),
            ).resolves.toBe(true);
        });
    }

    /** A provider that lists `revocationCas` as revocation services, matched with `attestationCa`. */
    async function providerWithRevocation(
        attestationCa: x509.X509Certificate,
        revocationCas: x509.X509Certificate[],
    ) {
        const services = [
            {
                serviceTypeIdentifier:
                    ServiceTypeIdentifiers.WalletSolutionIssuance,
                certValue: der(attestationCa),
            },
            ...revocationCas.map((cert) => ({
                serviceTypeIdentifier:
                    ServiceTypeIdentifiers.WalletSolutionRevocation,
                certValue: der(cert),
            })),
        ];
        const matchedEntity: MatchedTrustedEntity = {
            entity: { entityId: "provider", services },
            issuanceCert: attestationCa,
            issuanceThumbprint: Buffer.from(
                await attestationCa.getThumbprint("SHA-256"),
            ).toString("hex"),
            issuanceIsCa: true,
            issuanceServiceType: ServiceTypeIdentifiers.WalletSolutionIssuance,
            matchMode: "ca",
        };
        return {
            matchedEntity,
            trustStore: { entities: [matchedEntity.entity], discarded: [] },
        };
    }

    /** A service that checks status list signatures with real certificates. */
    function statusListService() {
        return Object.assign(
            Object.create(WalletAttestationService.prototype),
            {
                logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
                cryptoImplementationService: {
                    getCryptoFromJwk: () => ES256,
                },
                x509ValidationService: new X509ValidationService(),
            },
        );
    }

    /** Verify against a provider that lists `revocationCas` as revocation services. */
    async function verifyWithRevocation(
        jwt: string,
        attestationCa: x509.X509Certificate,
        revocationCas: x509.X509Certificate[],
    ) {
        const { matchedEntity, trustStore } = await providerWithRevocation(
            attestationCa,
            revocationCas,
        );
        return statusListService().verifyRevocationListSignature(
            { type: "statusList", jwt },
            matchedEntity,
            trustStore,
        );
    }

    it("accepts a status list under any revocation CA of the provider", async () => {
        const attestationCa = await ca("Provider CA");
        const firstRevocationCa = await ca("Provider Status CA 1");
        const secondRevocationCa = await ca("Provider Status CA 2");

        await expect(
            verifyWithRevocation(
                await statusListUnder(secondRevocationCa),
                attestationCa.cert,
                [firstRevocationCa.cert, secondRevocationCa.cert],
            ),
        ).resolves.toBe(true);
    });

    it("rejects a status list under the attestation CA when the provider lists a revocation CA", async () => {
        const attestationCa = await ca("Provider CA");
        const revocationCa = await ca("Provider Status CA");

        await expect(
            verifyWithRevocation(
                await statusListUnder(attestationCa),
                attestationCa.cert,
                [revocationCa.cert],
            ),
        ).resolves.toBe(false);
    });

    it("rejects a status list chained to another CA in the trust store", async () => {
        const providerCa = await ca("Provider CA");
        const otherCa = await ca("Foreign CA");

        await expect(
            verify(
                await statusListUnder(otherCa),
                providerCa.cert,
                otherCa.cert,
            ),
        ).resolves.toBe(false);
    });

    // The chain builder's work grows with the square of the chain's length,
    // and the provider's status list host decides how long the x5c is.
    describe("with an x5c of more than ten certificates", () => {
        it("accepts a status list whose x5c holds ten certificates", async () => {
            const attestationCa = await ca("Provider CA");
            const revocationCa = await chainCa("CN=Provider Status CA");
            const { chain, signingKeys } = await chainBelow(revocationCa, 10);

            await expect(
                verifyWithRevocation(
                    await signStatusList(signingKeys, chain),
                    attestationCa.cert,
                    [revocationCa.cert],
                ),
            ).resolves.toBe(true);
        });

        it("rejects a status list whose x5c holds eleven certificates, with the number in the answer", async () => {
            const attestationCa = await ca("Provider CA");
            const revocationCa = await chainCa("CN=Provider Status CA");
            const { chain, signingKeys } = await chainBelow(revocationCa, 11);
            const { matchedEntity, trustStore } = await providerWithRevocation(
                attestationCa.cert,
                [revocationCa.cert],
            );

            await expect(
                statusListService().revocationListSignatureFailure(
                    {
                        type: "statusList",
                        jwt: await signStatusList(signingKeys, chain),
                    },
                    matchedEntity,
                    trustStore,
                ),
            ).resolves.toBe(
                "Status list JWT signature verification failed - certificate chain is not valid: x5c holds 11 certificates; at most 10 are accepted",
            );
        });
    });

    // Every listed certificate is in the path builder's pool, and each one
    // with the issuer's subject costs a signature check.
    it("rejects a status list after 64 signature checks when the provider lists 100 certificates with its issuer's subject", async () => {
        const attestationCa = await ca("Provider CA");
        const revocationCa = await chainCa("CN=Provider Status CA");
        const { chain, signingKeys } = await chainBelow(revocationCa, 1);
        const { matchedEntity, trustStore } = await providerWithRevocation(
            attestationCa.cert,
            [
                ...(await sameSubjectCertificates(
                    revocationCa.cert.subject,
                    100,
                )),
                revocationCa.cert,
            ],
        );

        await expect(
            statusListService().revocationListSignatureFailure(
                {
                    type: "statusList",
                    jwt: await signStatusList(signingKeys, chain),
                },
                matchedEntity,
                trustStore,
            ),
        ).resolves.toBe(
            "Status list JWT signature verification failed - certificate chain is not valid: Certificate path not found within 64 signature checks",
        );
    });

    // Neither the chain builder nor jose checks validity periods. A list
    // signed under a retired revocation key must not decide the status of an
    // attestation, nor revoke wallet units.
    describe("with a certificate outside its validity period", () => {
        for (const state of outsideStates) {
            it(`rejects a status list whose signing certificate is ${state}`, async () => {
                const attestationCa = await ca("Provider CA");
                const revocationCa = await ca("Provider Status CA");

                await expect(
                    verifyWithRevocation(
                        await statusListUnder(
                            revocationCa,
                            periodsOutside[state](),
                        ),
                        attestationCa.cert,
                        [revocationCa.cert],
                    ),
                ).rejects.toThrow(certificateFailure("Signing", state));
            });

            it(`rejects a status list under a listed revocation CA that is ${state}`, async () => {
                const attestationCa = await ca("Provider CA");
                const revocationCa = await ca(
                    "Provider Status CA",
                    periodsOutside[state](),
                );

                await expect(
                    verifyWithRevocation(
                        await statusListUnder(revocationCa),
                        attestationCa.cert,
                        [revocationCa.cert],
                    ),
                ).rejects.toThrow(certificateFailure("Trust list", state));
            });

            it(`rejects a status list under an intermediate certificate that is ${state}`, async () => {
                const attestationCa = await ca("Provider CA");
                const revocationCa = await ca("Provider Status CA");
                const intermediate = await issued(
                    "CN=Provider Status Intermediate CA",
                    revocationCa,
                    periodsOutside[state](),
                    true,
                );

                await expect(
                    verifyWithRevocation(
                        await statusListUnder(intermediate, currentPeriod(), [
                            intermediate.cert,
                        ]),
                        attestationCa.cert,
                        [revocationCa.cert],
                    ),
                ).rejects.toThrow(certificateFailure("Intermediate", state));
            });

            it(`rejects a status list signed by a pinned revocation certificate that is ${state}`, async () => {
                const attestationCa = await ca("Provider CA");
                const pinnedKeys = await keys();
                const pinned =
                    await x509.X509CertificateGenerator.createSelfSigned({
                        serialNumber: "01",
                        name: "CN=Pinned Status List Signer",
                        ...periodsOutside[state](),
                        keys: pinnedKeys,
                        signingAlgorithm: algorithm,
                        extensions: [
                            new x509.BasicConstraintsExtension(false, 0, true),
                        ],
                    });

                await expect(
                    verifyWithRevocation(
                        await signStatusList(pinnedKeys, [pinned]),
                        attestationCa.cert,
                        [pinned],
                    ),
                ).rejects.toThrow(certificateFailure("Signing", state));
            });

            it(`rejects a status list under the attestation CA that is ${state} when the provider lists no revocation certificate`, async () => {
                const providerCa = await ca(
                    "Provider CA",
                    periodsOutside[state](),
                );
                const otherCa = await ca("Other Provider CA");

                await expect(
                    verify(
                        await statusListUnder(providerCa),
                        providerCa.cert,
                        otherCa.cert,
                    ),
                ).rejects.toThrow(certificateFailure("Trust list", state));
            });
        }

        it("does not check a certificate above a pinned revocation certificate", async () => {
            const attestationCa = await ca("Provider CA");
            const expiredCa = await ca(
                "Provider Status CA",
                periodsOutside.expired(),
            );
            const pinned = await issued("CN=Status List Signer", expiredCa);

            await expect(
                verifyWithRevocation(
                    await signStatusList(pinned.keys, [
                        pinned.cert,
                        expiredCa.cert,
                    ]),
                    attestationCa.cert,
                    [pinned.cert],
                ),
            ).resolves.toBe(true);
        });

        for (const order of ["expired first", "renewed first"] as const) {
            for (const x5c of ["without the CA", "with the expired CA"]) {
                it(`accepts a status list under a renewed revocation CA while the expired one with its subject and key is still listed (${order}, x5c ${x5c})`, async () => {
                    const attestationCa = await ca("Provider CA");
                    const expiredCa = await ca(
                        "Provider Status CA",
                        periodsOutside.expired(),
                    );
                    const renewedCa = await ca(
                        "Provider Status CA",
                        currentPeriod(),
                        expiredCa.keys,
                        "02",
                    );

                    await expect(
                        verifyWithRevocation(
                            await statusListUnder(
                                renewedCa,
                                currentPeriod(),
                                x5c === "with the expired CA"
                                    ? [expiredCa.cert]
                                    : [],
                            ),
                            attestationCa.cert,
                            order === "expired first"
                                ? [expiredCa.cert, renewedCa.cert]
                                : [renewedCa.cert, expiredCa.cert],
                        ),
                    ).resolves.toBe(true);
                });
            }
        }

        describe("answers", () => {
            const statusEntry = { uri: "https://wp.example/status", idx: 3 };

            /**
             * A provider whose status list is signed under an expired
             * certificate, and says the attestation (index 3) is revoked.
             */
            async function serviceWithExpiredSigner() {
                const attestationCa = await ca("Provider CA");
                const revocationCa = await ca("Provider Status CA");
                const { matchedEntity, trustStore } =
                    await providerWithRevocation(attestationCa.cert, [
                        revocationCa.cert,
                    ]);
                const statusListJwt = await statusListUnder(
                    revocationCa,
                    periodsOutside.expired(),
                );
                const x509ValidationService = new X509ValidationService();
                vi.spyOn(
                    x509ValidationService,
                    "matchAttestationSigner",
                ).mockResolvedValue(matchedEntity);
                const getStatusFromStatusListJwt = vi.fn(() => ({
                    status: 1,
                    isValid: false,
                    description: "INVALID",
                }));
                const service = Object.assign(
                    Object.create(WalletAttestationService.prototype),
                    {
                        logger: {
                            debug: vi.fn(),
                            warn: vi.fn(),
                            error: vi.fn(),
                        },
                        cryptoImplementationService: {
                            getCryptoFromJwk: () => ES256,
                        },
                        x509ValidationService,
                        trustStoreService: {
                            getTrustStore: async () => trustStore,
                        },
                        statusListVerifierService: {
                            getAttestationStatusEntries: () => [statusEntry],
                            getAttestationIdentifierListEntries: () => [],
                            getStatusListJwt: async () => statusListJwt,
                            getStatusFromStatusListJwt,
                        },
                        settings: { cryptoToleranceSeconds: 0 },
                    },
                ) as WalletAttestationService;
                return {
                    service,
                    matchedEntity,
                    trustStore,
                    getStatusFromStatusListJwt,
                };
            }

            const rejection =
                "Status list JWT signature verification failed - certificate chain is not valid: Signing certificate has expired (notAfter ";

            it.each([
                RevocationCheckMode.Strict,
                RevocationCheckMode.BestEffort,
            ])(
                "%s rejects the wallet attestation with the status list signature message",
                async (mode) => {
                    const { service, matchedEntity, trustStore } =
                        await serviceWithExpiredSigner();

                    const error = await (
                        service as unknown as {
                            validateAttestationStatus(
                                ...args: unknown[]
                            ): Promise<unknown>;
                        }
                    )
                        .validateAttestationStatus(
                            "tenant",
                            unsignedJwt({}),
                            matchedEntity,
                            trustStore,
                            mode,
                        )
                        .catch((e: Error) => e);

                    expect(error).toBeInstanceOf(UnauthorizedException);
                    expect((error as Error).message).toContain(rejection);
                },
            );

            it.each([
                RevocationCheckMode.Strict,
                RevocationCheckMode.BestEffort,
            ])(
                "%s rejects the key attestation with the status list signature message",
                async (mode) => {
                    const { service, matchedEntity, trustStore } =
                        await serviceWithExpiredSigner();

                    const error = await service
                        .checkKeyAttestationStatus(
                            "tenant",
                            unsignedJwt({}),
                            matchedEntity,
                            trustStore as never,
                            mode,
                        )
                        .catch((e: Error) => e);

                    expect(error).toBeInstanceOf(AttestationStatusRejected);
                    expect((error as Error).message).toContain(rejection);
                },
            );

            it("does not read wallet unit statuses from the list", async () => {
                const { service, getStatusFromStatusListJwt } =
                    await serviceWithExpiredSigner();

                await expect(
                    service.readWalletUnitStatuses(
                        "tenant",
                        ["leaf"],
                        statusEntry.uri,
                        [statusEntry.idx],
                        [{ trustListId: "providers", url: "" }],
                    ),
                ).rejects.toThrow(rejection);
                expect(getStatusFromStatusListJwt).not.toHaveBeenCalled();
            });
        });
    });
});

/** An attestation JWT with `payload`; its signature is not checked here. */
const unsignedJwt = (payload: Record<string, unknown>) =>
    [
        base64url.encode(JSON.stringify({ alg: "ES256" })),
        base64url.encode(JSON.stringify(payload)),
        "c2ln",
    ].join(".");

describe("WalletAttestationService status check mode", () => {
    const statusEntry = { uri: "https://wp.example/status", idx: 3 };
    const ts3Entry = { uri: "https://wp.example/wia-status", idx: 1337 };
    /** A `status_list` without `uri`. */
    const malformedStatus = { status: { status_list: { idx: 3 } } };

    /** Service whose status list fetch fails with `fetchError`, or returns a list read with `readStatus`. */
    function createService(options: {
        fetchError?: Error;
        readStatus?: () => { isValid: boolean; description: string };
        identifierListFetchError?: Error;
        readIdentifierStatus?: () => { isValid: boolean; description: string };
    }) {
        const statusListVerifierService = {
            getAttestationIdentifierListEntries: vi.fn(
                (
                    jwt: string,
                    kind: "wallet" | "key",
                    parseOptions?: { skipMalformed?: boolean },
                ) =>
                    StatusListVerifierService.prototype.getAttestationIdentifierListEntries(
                        jwt,
                        kind,
                        parseOptions,
                    ),
            ),
            getIdentifierList: vi.fn(async () => {
                if (options.identifierListFetchError)
                    throw options.identifierListFetchError;
                return { identifiers: new Set<string>() };
            }),
            getStatusFromIdentifierList: vi.fn(
                options.readIdentifierStatus ??
                    (() => ({ isValid: true, description: "Valid" })),
            ),
            getAttestationStatusEntries: vi.fn(
                (
                    jwt: string,
                    kind: "wallet" | "key",
                    parseOptions?: { skipMalformed?: boolean },
                ) =>
                    StatusListVerifierService.prototype.getAttestationStatusEntries(
                        jwt,
                        kind,
                        parseOptions,
                    ),
            ),
            getStatusListJwt: vi.fn(async () => {
                if (options.fetchError) throw options.fetchError;
                return "status-list-jwt";
            }),
            getStatusFromStatusListJwt: vi.fn(
                options.readStatus ??
                    (() => ({ isValid: true, description: "VALID" })),
            ),
        };
        const service = Object.assign(
            Object.create(WalletAttestationService.prototype),
            {
                logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
                statusListVerifierService,
                settings: { cryptoToleranceSeconds: 30 },
                verifyRevocationListSignature: vi.fn(async () => true),
            },
        );
        return { service, statusListVerifierService };
    }

    const check = (
        service: unknown,
        mode: RevocationCheckMode,
        payload: Record<string, unknown> = {
            status: { status_list: statusEntry },
        },
    ): Promise<unknown> =>
        (
            service as {
                validateAttestationStatus(
                    tenantId: string,
                    jwt: string,
                    entity: null,
                    store: null,
                    mode: RevocationCheckMode,
                ): Promise<unknown>;
            }
        ).validateAttestationStatus(
            "tenant-a",
            unsignedJwt(payload),
            null,
            null,
            mode,
        );

    const unavailable = () =>
        new RevocationListUnavailableError(
            "Failed to fetch status list from https://wp.example/status: timeout",
        );
    const outOfRange = () => {
        throw new Error("Index 3 out of bounds");
    };

    it("strict rejects a status list that cannot be fetched", async () => {
        const { service } = createService({ fetchError: unavailable() });

        await expect(
            check(service, RevocationCheckMode.Strict),
        ).rejects.toThrow("Wallet attestation status check failed");
    });

    it("notes in the session log why the status was not checked", async () => {
        const { service } = createService({ fetchError: unavailable() });
        const notes = (mode: RevocationCheckMode, payload?: object) =>
            notesOf(() => check(service, mode, payload as any));

        expect(await notes(RevocationCheckMode.BestEffort)).toEqual([
            "Wallet attestation status could not be checked: Failed to fetch status list from https://wp.example/status: timeout; accepted in best-effort mode",
        ]);
        expect(await notes(RevocationCheckMode.BestEffort, {})).toEqual([
            "Wallet attestation status not checked: it names no status entry; accepted in best-effort mode",
        ]);
        expect(await notes(RevocationCheckMode.Disabled)).toEqual([
            "Wallet attestation status not checked: the status check is disabled",
        ]);
    });

    it("best_effort accepts a status list that cannot be fetched", async () => {
        const { service } = createService({ fetchError: unavailable() });

        await expect(
            check(service, RevocationCheckMode.BestEffort),
        ).resolves.toEqual({ statusList: statusEntry });
    });

    it.each([RevocationCheckMode.Strict, RevocationCheckMode.BestEffort])(
        "%s rejects an unreadable status list",
        async (mode) => {
            const { service } = createService({
                fetchError: new TypeError("Expected a status list JWT"),
            });

            await expect(check(service, mode)).rejects.toThrow(
                "Wallet attestation status check failed",
            );
        },
    );

    it.each([RevocationCheckMode.Strict, RevocationCheckMode.BestEffort])(
        "%s rejects an index outside the status list",
        async (mode) => {
            const { service } = createService({ readStatus: outOfRange });

            await expect(check(service, mode)).rejects.toThrow(
                "Wallet attestation status list rejected: Index 3 out of bounds",
            );
        },
    );

    it.each([RevocationCheckMode.Strict, RevocationCheckMode.BestEffort])(
        "%s rejects a malformed status claim",
        async (mode) => {
            const { service, statusListVerifierService } = createService({});

            await expect(check(service, mode, malformedStatus)).rejects.toThrow(
                /^Wallet attestation status check failed$/,
            );
            expect(
                statusListVerifierService.getStatusListJwt,
            ).not.toHaveBeenCalled();
        },
    );

    describe("of a wallet attestation without status entry", () => {
        const withoutEntry =
            "Wallet attestation names no status entry: a status_list or identifier_list in client_status.status or status is required";

        it.each([
            ["no status claim", {}],
            [
                "client_status without status",
                { client_status: { exp: 2_000_000_000 } },
            ],
            [
                "only key_storage_status",
                {
                    key_storage_status: {
                        status: { status_list: statusEntry },
                    },
                },
            ],
            [
                "a status of another mechanism",
                { status: { other_mechanism: { uri: "https://wp.example" } } },
            ],
        ])("strict rejects one with %s", async (_case, payload) => {
            const { service, statusListVerifierService } = createService({});

            await expect(
                check(service, RevocationCheckMode.Strict, payload),
            ).rejects.toThrow(new UnauthorizedException(withoutEntry));
            expect(
                statusListVerifierService.getStatusListJwt,
            ).not.toHaveBeenCalled();
        });

        it.each([RevocationCheckMode.BestEffort, RevocationCheckMode.Disabled])(
            "%s accepts one and returns nothing to follow",
            async (mode) => {
                const { service } = createService({});

                await expect(check(service, mode, {})).resolves.toBeUndefined();
            },
        );

        it("strict accepts a top-level status alone (before TS3 1.5)", async () => {
            const { service } = createService({});

            await expect(
                check(service, RevocationCheckMode.Strict, {
                    status: { status_list: statusEntry },
                }),
            ).resolves.toEqual({ statusList: statusEntry });
        });
    });

    it("disabled does not read a malformed status claim", async () => {
        const { service } = createService({});

        await expect(
            check(service, RevocationCheckMode.Disabled, malformedStatus),
        ).resolves.toBeUndefined();
    });

    it("disabled leaves out a malformed identifier_list and follows the claim's status list", async () => {
        const { service } = createService({});

        await expect(
            check(service, RevocationCheckMode.Disabled, {
                client_status: { status: { status_list: ts3Entry } },
                status: {
                    identifier_list: { uri: "https://wp.example/ids" },
                },
            }),
        ).resolves.toEqual({ statusList: ts3Entry });
    });

    it.each([RevocationCheckMode.Strict, RevocationCheckMode.BestEffort])(
        "%s rejects a revoked attestation",
        async (mode) => {
            const { service } = createService({
                readStatus: () => ({ isValid: false, description: "INVALID" }),
            });

            await expect(check(service, mode)).rejects.toThrow(
                "Wallet attestation is not valid: INVALID",
            );
        },
    );

    it("does not return the failure reason to the wallet", async () => {
        const { service } = createService({ fetchError: unavailable() });

        await expect(
            check(service, RevocationCheckMode.Strict),
        ).rejects.toThrow(/^Wallet attestation status check failed$/);
    });

    it.each([RevocationCheckMode.Strict, RevocationCheckMode.BestEffort])(
        "%s rejects when the signature check throws",
        async (mode) => {
            const { service } = createService({});
            service.verifyRevocationListSignature = vi.fn(async () => {
                throw new Error("unsupported key");
            });

            await expect(check(service, mode)).rejects.toThrow(
                "Wallet attestation status check failed",
            );
        },
    );

    it("disabled skips the status check", async () => {
        const { service, statusListVerifierService } = createService({
            readStatus: () => ({ isValid: false, description: "INVALID" }),
        });

        await expect(
            check(service, RevocationCheckMode.Disabled),
        ).resolves.toEqual({ statusList: statusEntry });
        expect(
            statusListVerifierService.getStatusListJwt,
        ).not.toHaveBeenCalled();
    });

    describe("of identifier lists", () => {
        const idEntry = { uri: "https://wp.example/ids", id: "AQIDBA" };
        const identifierListStatus = {
            client_status: { status: { identifier_list: idEntry } },
        };
        const unavailableList = () =>
            new RevocationListUnavailableError(
                "Failed to fetch identifier list from https://wp.example/ids: timeout",
            );
        const revoked = () => ({
            isValid: false,
            description: "Invalid/Revoked",
        });
        /** The entry the attestation names, as followed after issuance. */
        const followedIdEntry = {
            uri: idEntry.uri,
            id: new Uint8Array([1, 2, 3, 4]),
        };

        it.each([RevocationCheckMode.Strict, RevocationCheckMode.BestEffort])(
            "%s accepts an attestation whose identifier is not listed, and returns its entry to follow",
            async (mode) => {
                const { service, statusListVerifierService } = createService(
                    {},
                );

                await expect(
                    check(service, mode, identifierListStatus),
                ).resolves.toEqual({ identifierList: followedIdEntry });
                expect(
                    statusListVerifierService.getIdentifierList,
                ).toHaveBeenCalledWith(idEntry.uri, "tenant-a");
                expect(
                    statusListVerifierService.getStatusFromIdentifierList,
                ).toHaveBeenCalledWith(
                    { identifiers: new Set() },
                    { uri: idEntry.uri, id: new Uint8Array([1, 2, 3, 4]) },
                    30,
                );
                expect(
                    statusListVerifierService.getStatusListJwt,
                ).not.toHaveBeenCalled();
            },
        );

        it.each([RevocationCheckMode.Strict, RevocationCheckMode.BestEffort])(
            "%s rejects an attestation whose identifier is listed",
            async (mode) => {
                const { service } = createService({
                    readIdentifierStatus: revoked,
                });

                await expect(
                    check(service, mode, identifierListStatus),
                ).rejects.toThrow(
                    /^Wallet attestation is not valid: Invalid\/Revoked$/,
                );
            },
        );

        it("strict rejects an identifier list that cannot be fetched", async () => {
            const { service } = createService({
                identifierListFetchError: unavailableList(),
            });

            await expect(
                check(
                    service,
                    RevocationCheckMode.Strict,
                    identifierListStatus,
                ),
            ).rejects.toThrow(/^Wallet attestation status check failed$/);
        });

        it("best_effort accepts an identifier list that cannot be fetched, and returns its entry to follow", async () => {
            const { service } = createService({
                identifierListFetchError: unavailableList(),
            });

            await expect(
                check(
                    service,
                    RevocationCheckMode.BestEffort,
                    identifierListStatus,
                ),
            ).resolves.toEqual({ identifierList: followedIdEntry });
        });

        it.each([RevocationCheckMode.Strict, RevocationCheckMode.BestEffort])(
            "%s rejects an identifier list that is not one",
            async (mode) => {
                const { service } = createService({
                    identifierListFetchError: new InvalidStatusListTokenError(
                        "Identifier list token cannot be decoded",
                    ),
                });

                await expect(
                    check(service, mode, identifierListStatus),
                ).rejects.toThrow(/^Wallet attestation status check failed$/);
            },
        );

        it.each([RevocationCheckMode.Strict, RevocationCheckMode.BestEffort])(
            "%s rejects an identifier list whose claims do not hold",
            async (mode) => {
                const { service } = createService({
                    readIdentifierStatus: () => {
                        throw new InvalidStatusListTokenError(
                            "Identifier list token rejected: sub mismatch",
                        );
                    },
                });

                await expect(
                    check(service, mode, identifierListStatus),
                ).rejects.toThrow(
                    "Wallet attestation identifier list rejected: Identifier list token rejected: sub mismatch",
                );
            },
        );

        it.each([RevocationCheckMode.Strict, RevocationCheckMode.BestEffort])(
            "%s rejects an identifier list not signed by the provider",
            async (mode) => {
                const { service } = createService({});
                service.verifyRevocationListSignature = vi.fn(
                    async () => false,
                );

                await expect(
                    check(service, mode, identifierListStatus),
                ).rejects.toThrow(
                    /^Identifier list signature verification failed - not signed by/,
                );
            },
        );

        it.each([RevocationCheckMode.Strict, RevocationCheckMode.BestEffort])(
            "%s rejects a malformed identifier_list without fetching",
            async (mode) => {
                const { service, statusListVerifierService } = createService(
                    {},
                );

                await expect(
                    check(service, mode, {
                        status: { identifier_list: { uri: idEntry.uri } },
                    }),
                ).rejects.toThrow(/^Wallet attestation status check failed$/);
                expect(
                    statusListVerifierService.getIdentifierList,
                ).not.toHaveBeenCalled();
            },
        );

        it("checks both mechanisms of one claim, and returns both entries", async () => {
            const payload = {
                client_status: {
                    status: {
                        status_list: ts3Entry,
                        identifier_list: idEntry,
                    },
                },
            };
            const valid = createService({});
            await expect(
                check(valid.service, RevocationCheckMode.Strict, payload),
            ).resolves.toEqual({
                statusList: ts3Entry,
                identifierList: followedIdEntry,
            });
            expect(
                valid.statusListVerifierService.getIdentifierList,
            ).toHaveBeenCalledTimes(1);

            const listed = createService({ readIdentifierStatus: revoked });
            await expect(
                check(listed.service, RevocationCheckMode.Strict, payload),
            ).rejects.toThrow("Wallet attestation is not valid");
        });

        it("disabled does not fetch the identifier list, and returns its entry to follow", async () => {
            const { service, statusListVerifierService } = createService({
                readIdentifierStatus: revoked,
            });

            await expect(
                check(
                    service,
                    RevocationCheckMode.Disabled,
                    identifierListStatus,
                ),
            ).resolves.toEqual({ identifierList: followedIdEntry });
            expect(
                statusListVerifierService.getIdentifierList,
            ).not.toHaveBeenCalled();
        });

        it("rejects a key attestation whose identifier is listed, as a key attestation", async () => {
            const { service } = createService({
                readIdentifierStatus: revoked,
            });

            await expect(
                (service as WalletAttestationService).checkKeyAttestationStatus(
                    "tenant-a",
                    unsignedJwt({
                        key_storage_status: {
                            status: { identifier_list: idEntry },
                        },
                    }),
                    {} as never,
                    {} as never,
                    RevocationCheckMode.Strict,
                ),
            ).rejects.toThrow(
                new AttestationStatusRejected(
                    "Key attestation is not valid: Invalid/Revoked",
                ),
            );
        });
    });

    describe("of key attestations", () => {
        const checkKey = (
            service: WalletAttestationService,
            mode: RevocationCheckMode,
            payload: Record<string, unknown> = {
                status: { status_list: statusEntry },
            },
        ) =>
            service.checkKeyAttestationStatus(
                "tenant-a",
                unsignedJwt(payload),
                {} as never,
                {} as never,
                mode,
            );

        it("returns the status list reference of a valid key attestation", async () => {
            const { service, statusListVerifierService } = createService({});

            await expect(
                checkKey(service, RevocationCheckMode.Strict),
            ).resolves.toEqual({ statusList: statusEntry });
            // Fetched for the tenant the key attestation was presented to.
            expect(
                statusListVerifierService.getStatusListJwt,
            ).toHaveBeenCalledWith(statusEntry.uri, "tenant-a");
        });

        it.each([RevocationCheckMode.Strict, RevocationCheckMode.BestEffort])(
            "%s rejects a revoked key attestation with a key attestation message",
            async (mode) => {
                const { service } = createService({
                    readStatus: () => ({
                        isValid: false,
                        description: "INVALID",
                    }),
                });

                const error = await checkKey(service, mode).catch((e) => e);
                expect(error).toBeInstanceOf(AttestationStatusRejected);
                expect(error.message).toBe(
                    "Key attestation is not valid: INVALID",
                );
            },
        );

        it("hides why the status list could not be fetched", async () => {
            const { service } = createService({ fetchError: unavailable() });

            const error = await checkKey(
                service,
                RevocationCheckMode.Strict,
            ).catch((e) => e);
            expect(error).toBeInstanceOf(AttestationStatusRejected);
            expect(error.message).toBe("Key attestation status check failed");
            expect(error.cause.message).toContain("timeout");
        });

        it("returns no reference for a malformed claim when the check is disabled", async () => {
            const { service } = createService({});

            await expect(
                checkKey(
                    service,
                    RevocationCheckMode.Disabled,
                    malformedStatus,
                ),
            ).resolves.toBeUndefined();
        });

        it("disabled returns the key_storage_status reference without fetching", async () => {
            const { service, statusListVerifierService } = createService({});

            await expect(
                checkKey(service, RevocationCheckMode.Disabled, {
                    key_storage_status: { status: { status_list: ts3Entry } },
                    status: "malformed",
                }),
            ).resolves.toEqual({ statusList: ts3Entry });
            expect(
                statusListVerifierService.getStatusListJwt,
            ).not.toHaveBeenCalled();
        });

        it("best_effort accepts and returns a key_storage_status reference whose list cannot be fetched", async () => {
            const { service } = createService({ fetchError: unavailable() });

            await expect(
                checkKey(service, RevocationCheckMode.BestEffort, {
                    key_storage_status: { status: { status_list: ts3Entry } },
                }),
            ).resolves.toEqual({ statusList: ts3Entry });
        });

        it("returns the reference when the check is disabled", async () => {
            const { service, statusListVerifierService } = createService({
                readStatus: () => ({ isValid: false, description: "INVALID" }),
            });

            await expect(
                checkKey(service, RevocationCheckMode.Disabled),
            ).resolves.toEqual({ statusList: statusEntry });
            expect(
                statusListVerifierService.getStatusListJwt,
            ).not.toHaveBeenCalled();
        });

        it("checks key_storage_status.status of a TS3 1.5 key attestation", async () => {
            const { service, statusListVerifierService } = createService({
                readStatus: () => ({ isValid: false, description: "INVALID" }),
            });

            const error = await checkKey(service, RevocationCheckMode.Strict, {
                key_storage_status: {
                    status: { status_list: ts3Entry },
                    exp: 2_000_000_000,
                },
            }).catch((e) => e);

            expect(error).toBeInstanceOf(AttestationStatusRejected);
            expect(error.message).toBe("Key attestation is not valid: INVALID");
            expect(
                statusListVerifierService.getStatusListJwt,
            ).toHaveBeenCalledWith(ts3Entry.uri, "tenant-a");
        });

        it("returns the key_storage_status reference of a key attestation that also has a status claim", async () => {
            const { service, statusListVerifierService } = createService({});

            await expect(
                checkKey(service, RevocationCheckMode.Strict, {
                    key_storage_status: { status: { status_list: ts3Entry } },
                    status: { status_list: statusEntry },
                }),
            ).resolves.toEqual({ statusList: ts3Entry });
            expect(
                statusListVerifierService.getStatusListJwt,
            ).toHaveBeenCalledTimes(2);
        });

        it("does not read client_status in a key attestation", async () => {
            const { service, statusListVerifierService } = createService({});

            await expect(
                checkKey(service, RevocationCheckMode.BestEffort, {
                    client_status: { status: { status_list: ts3Entry } },
                }),
            ).resolves.toBeUndefined();
            expect(
                statusListVerifierService.getStatusListJwt,
            ).not.toHaveBeenCalled();
        });

        const keyWithoutEntry = new AttestationStatusRejected(
            "Key attestation names no status entry: a status_list or identifier_list in key_storage_status.status or status is required",
        );

        it.each([
            ["no status claim", {}],
            [
                "only client_status",
                { client_status: { status: { status_list: ts3Entry } } },
            ],
            [
                "key_storage_status without status",
                { key_storage_status: { exp: 2_000_000_000 } },
            ],
        ])(
            "strict rejects a key attestation with %s",
            async (_case, payload) => {
                const { service, statusListVerifierService } = createService(
                    {},
                );

                await expect(
                    checkKey(service, RevocationCheckMode.Strict, payload),
                ).rejects.toThrow(keyWithoutEntry);
                expect(
                    statusListVerifierService.getStatusListJwt,
                ).not.toHaveBeenCalled();
            },
        );

        it.each([RevocationCheckMode.BestEffort, RevocationCheckMode.Disabled])(
            "%s accepts a key attestation without status entry",
            async (mode) => {
                const { service } = createService({});

                await expect(
                    checkKey(service, mode, {}),
                ).resolves.toBeUndefined();
            },
        );

        it.each([
            ["key_storage_status.status", "key_storage_status"],
            ["a top-level status", "status"],
        ])(
            "strict accepts a key attestation whose only entry is in %s",
            async (_case, claim) => {
                const { service } = createService({});
                const status = { status_list: statusEntry };

                await expect(
                    checkKey(
                        service,
                        RevocationCheckMode.Strict,
                        claim === "status"
                            ? { status }
                            : { [claim]: { status } },
                    ),
                ).resolves.toEqual({ statusList: statusEntry });
            },
        );
    });

    describe("of TS3 1.5 wallet attestations", () => {
        const ts3Payload = {
            client_status: {
                status: { status_list: ts3Entry },
                exp: 2_000_000_000,
            },
        };

        it("checks client_status.status and returns its reference", async () => {
            const { service, statusListVerifierService } = createService({});

            await expect(
                check(service, RevocationCheckMode.Strict, ts3Payload),
            ).resolves.toEqual({
                statusList: ts3Entry,
                maintainedUntil: 2_000_000_000,
            });
            expect(
                statusListVerifierService.getStatusListJwt,
            ).toHaveBeenCalledWith(ts3Entry.uri, "tenant-a");
        });

        it.each([RevocationCheckMode.Strict, RevocationCheckMode.BestEffort])(
            "%s rejects a revoked wallet instance",
            async (mode) => {
                const { service } = createService({
                    readStatus: () => ({
                        isValid: false,
                        description: "INVALID",
                    }),
                });

                await expect(check(service, mode, ts3Payload)).rejects.toThrow(
                    "Wallet attestation is not valid: INVALID",
                );
            },
        );

        it("strict rejects a client_status list that cannot be fetched", async () => {
            const { service } = createService({ fetchError: unavailable() });

            await expect(
                check(service, RevocationCheckMode.Strict, ts3Payload),
            ).rejects.toThrow(/^Wallet attestation status check failed$/);
        });

        it("best_effort accepts a client_status list that cannot be fetched", async () => {
            const { service } = createService({ fetchError: unavailable() });

            await expect(
                check(service, RevocationCheckMode.BestEffort, ts3Payload),
            ).resolves.toEqual({
                statusList: ts3Entry,
                maintainedUntil: 2_000_000_000,
            });
        });

        it.each([
            ["not an object", { client_status: "revoked" }],
            [
                "with a malformed status",
                { client_status: { status: { status_list: { idx: 1 } } } },
            ],
        ])(
            "rejects a client_status claim %s before fetching a list",
            async (_case, payload) => {
                const { service, statusListVerifierService } = createService(
                    {},
                );

                await expect(
                    check(service, RevocationCheckMode.BestEffort, payload),
                ).rejects.toThrow(/^Wallet attestation status check failed$/);
                expect(
                    statusListVerifierService.getStatusListJwt,
                ).not.toHaveBeenCalled();
            },
        );

        it.each([RevocationCheckMode.Strict, RevocationCheckMode.BestEffort])(
            "%s rejects a client_status.exp that is not a NumericDate",
            async (mode) => {
                const { service } = createService({});

                await expect(
                    check(service, mode, {
                        client_status: {
                            status: { status_list: ts3Entry },
                            exp: "soon",
                        },
                    }),
                ).rejects.toThrow(/^Wallet attestation status check failed$/);
            },
        );

        it("disabled leaves out a client_status.exp that is not a NumericDate", async () => {
            const { service } = createService({});

            await expect(
                check(service, RevocationCheckMode.Disabled, {
                    client_status: {
                        status: { status_list: ts3Entry },
                        exp: "soon",
                    },
                }),
            ).resolves.toEqual({ statusList: ts3Entry });
        });

        it("disabled returns the client_status reference without fetching", async () => {
            const { service, statusListVerifierService } = createService({});

            await expect(
                check(service, RevocationCheckMode.Disabled, {
                    ...ts3Payload,
                    status: "malformed",
                }),
            ).resolves.toEqual({
                statusList: ts3Entry,
                maintainedUntil: 2_000_000_000,
            });
            expect(
                statusListVerifierService.getStatusListJwt,
            ).not.toHaveBeenCalled();
        });

        describe("that also carry a top-level status claim", () => {
            const both = {
                ...ts3Payload,
                status: { status_list: statusEntry },
            };

            it("checks both entries and returns the client_status one", async () => {
                const { service, statusListVerifierService } = createService(
                    {},
                );

                await expect(
                    check(service, RevocationCheckMode.Strict, both),
                ).resolves.toEqual({
                    statusList: ts3Entry,
                    maintainedUntil: 2_000_000_000,
                });
                expect(
                    statusListVerifierService.getStatusListJwt.mock.calls,
                ).toEqual([
                    [ts3Entry.uri, "tenant-a"],
                    [statusEntry.uri, "tenant-a"],
                ]);
            });

            it("rejects when only the top-level entry is revoked", async () => {
                const { service, statusListVerifierService } = createService(
                    {},
                );
                statusListVerifierService.getStatusFromStatusListJwt.mockImplementation(
                    (_jwt: string, entry: { uri: string }) =>
                        entry.uri === statusEntry.uri
                            ? { isValid: false, description: "INVALID" }
                            : { isValid: true, description: "VALID" },
                );

                await expect(
                    check(service, RevocationCheckMode.Strict, both),
                ).rejects.toThrow("Wallet attestation is not valid: INVALID");
            });

            it("best_effort still checks the top-level entry when the client_status list cannot be fetched", async () => {
                const { service, statusListVerifierService } = createService({
                    readStatus: () => ({
                        isValid: false,
                        description: "INVALID",
                    }),
                });
                statusListVerifierService.getStatusListJwt.mockImplementation(
                    async (uri: string) => {
                        if (uri === ts3Entry.uri) throw unavailable();
                        return "status-list-jwt";
                    },
                );

                await expect(
                    check(service, RevocationCheckMode.BestEffort, both),
                ).rejects.toThrow("Wallet attestation is not valid: INVALID");
            });

            it("strict rejects when only the top-level list cannot be fetched", async () => {
                const { service, statusListVerifierService } = createService(
                    {},
                );
                statusListVerifierService.getStatusListJwt.mockImplementation(
                    async (uri: string) => {
                        if (uri === statusEntry.uri) throw unavailable();
                        return "status-list-jwt";
                    },
                );

                await expect(
                    check(service, RevocationCheckMode.Strict, both),
                ).rejects.toThrow(/^Wallet attestation status check failed$/);
            });

            it("checks an entry both claims name once", async () => {
                const { service, statusListVerifierService } = createService(
                    {},
                );

                await check(service, RevocationCheckMode.Strict, {
                    ...ts3Payload,
                    status: { status_list: ts3Entry },
                });
                expect(
                    statusListVerifierService.getStatusListJwt,
                ).toHaveBeenCalledTimes(1);
            });
        });
    });
});

describe("WalletAttestationService wallet attestation signer", () => {
    const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
    const der = (cert: x509.X509Certificate) =>
        Buffer.from(cert.rawData).toString("base64");

    async function keys() {
        return (await crypto.subtle.generateKey(algorithm, true, [
            "sign",
            "verify",
        ])) as CryptoKeyPair;
    }

    function selfSignedCa(
        serialNumber: string,
        caKeys: CryptoKeyPair,
        period: ValidityPeriod = currentPeriod(),
    ) {
        return x509.X509CertificateGenerator.createSelfSigned({
            serialNumber,
            name: "CN=Wallet Provider Root CA",
            ...period,
            keys: caKeys,
            signingAlgorithm: algorithm,
            extensions: [new x509.BasicConstraintsExtension(true, 0, true)],
        });
    }

    /**
     * A provider whose attestation CA and revocation CA share subject and
     * key, and a wallet attestation signed below them. Only the header is
     * read here; signatures are checked elsewhere.
     */
    async function provider(
        periods: { ca?: ValidityPeriod; leaf?: ValidityPeriod } = {},
    ) {
        const caKeys = await keys();
        const attestationCa = await selfSignedCa("01", caKeys, periods.ca);
        const revocationCa = await selfSignedCa("02", caKeys);
        const leafKeys = await keys();
        const leaf = await x509.X509CertificateGenerator.create({
            serialNumber: "03",
            subject: "CN=Wallet Attestation Signer",
            issuer: attestationCa.subject,
            ...(periods.leaf ?? currentPeriod()),
            publicKey: leafKeys.publicKey,
            signingKey: caKeys.privateKey,
            signingAlgorithm: algorithm,
        });
        const header = Buffer.from(
            JSON.stringify({ alg: "ES256", x5c: [der(leaf)] }),
        ).toString("base64url");
        return { attestationCa, revocationCa, jwt: `${header}.e30.c2ln` };
    }

    function validate(
        jwt: string,
        services: Array<{ serviceTypeIdentifier: string; certValue: string }>,
    ) {
        const service = Object.assign(
            Object.create(WalletAttestationService.prototype),
            {
                logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
                trustStoreService: {
                    getTrustStore: async () => ({
                        entities: [{ entityId: "provider", services }],
                        discarded: [],
                    }),
                },
                x509ValidationService: new X509ValidationService(),
            },
        );
        return service.validateWalletSolutionCertificate(
            jwt,
            [{ url: "https://trust.example/wallets", verifierX509Der: "MII" }],
            "tenant",
        );
    }

    for (const order of [
        "attestation CA first",
        "revocation CA first",
    ] as const) {
        it(`accepts an attestation under the attestation CA when a revocation CA shares subject and key (${order})`, async () => {
            const { attestationCa, revocationCa, jwt } = await provider();
            const services = [
                {
                    serviceTypeIdentifier:
                        ServiceTypeIdentifiers.WalletSolutionIssuance,
                    certValue: der(attestationCa),
                },
                {
                    serviceTypeIdentifier:
                        ServiceTypeIdentifiers.WalletSolutionRevocation,
                    certValue: der(revocationCa),
                },
            ];

            const { matchedEntity } = await validate(
                jwt,
                order === "attestation CA first"
                    ? services
                    : [...services].reverse(),
            );

            expect(matchedEntity?.issuanceThumbprint).toBe(
                Buffer.from(
                    await attestationCa.getThumbprint("SHA-256"),
                ).toString("hex"),
            );
        });
    }

    describe("with a certificate outside its validity period", () => {
        const positions = { leaf: "Signing", ca: "Trust list" } as const;

        for (const state of outsideStates) {
            for (const cert of ["leaf", "ca"] as const) {
                it(`rejects with 401 a wallet attestation whose ${cert === "leaf" ? "signing certificate" : "WalletSolution/Issuance CA"} is ${state}`, async () => {
                    const { attestationCa, jwt } = await provider({
                        [cert]: periodsOutside[state](),
                    });

                    const rejected = validate(jwt, [
                        {
                            serviceTypeIdentifier:
                                ServiceTypeIdentifiers.WalletSolutionIssuance,
                            certValue: der(attestationCa),
                        },
                    ]);
                    await expect(rejected).rejects.toBeInstanceOf(
                        UnauthorizedException,
                    );
                    await expect(rejected).rejects.toThrow(
                        `Wallet attestation certificate chain is not valid: ${certificateFailure(positions[cert], state)}`,
                    );
                });
            }
        }
    });

    it("rejects an attestation under a CA listed only as WalletSolution/Revocation", async () => {
        const { attestationCa, jwt } = await provider();

        await expect(
            validate(jwt, [
                {
                    serviceTypeIdentifier:
                        ServiceTypeIdentifiers.WalletSolutionRevocation,
                    certValue: der(attestationCa),
                },
            ]),
        ).rejects.toThrow("Wallet provider certificate is not trusted");
    });

    it("rejects with 401 a wallet attestation whose x5c holds more than ten certificates", async () => {
        const attestationCa = await chainCa("CN=Wallet Provider Root CA");
        const { x5c } = await chainBelow(attestationCa, 11);
        const header = Buffer.from(
            JSON.stringify({ alg: "ES256", x5c }),
        ).toString("base64url");

        const rejected = validate(`${header}.e30.c2ln`, [
            {
                serviceTypeIdentifier:
                    ServiceTypeIdentifiers.WalletSolutionIssuance,
                certValue: der(attestationCa.cert),
            },
        ]);
        await expect(rejected).rejects.toBeInstanceOf(UnauthorizedException);
        await expect(rejected).rejects.toThrow(
            "Wallet attestation certificate chain is not valid: x5c holds 11 certificates; at most 10 are accepted",
        );
    });

    it("rejects with 401 a wallet attestation after 64 signature checks when the list holds 100 certificates with its issuer's subject", async () => {
        const attestationCa = await chainCa("CN=Wallet Provider Root CA");
        const { x5c } = await chainBelow(attestationCa, 1);
        const header = Buffer.from(
            JSON.stringify({ alg: "ES256", x5c }),
        ).toString("base64url");

        const rejected = validate(
            `${header}.e30.c2ln`,
            [
                ...(await sameSubjectCertificates(
                    attestationCa.cert.subject,
                    100,
                )),
                attestationCa.cert,
            ].map((cert) => ({
                serviceTypeIdentifier:
                    ServiceTypeIdentifiers.WalletSolutionIssuance,
                certValue: der(cert),
            })),
        );
        await expect(rejected).rejects.toBeInstanceOf(UnauthorizedException);
        await expect(rejected).rejects.toThrow(
            "Wallet attestation certificate chain is not valid: Certificate path not found within 64 signature checks",
        );
    });

    for (const constraint of Object.keys(
        constraintBreaks,
    ) as ConstraintBreak[]) {
        it(`rejects with 401 a wallet attestation whose intermediate certificate breaks an RFC 5280 constraint: ${constraint}`, async () => {
            const attestationCa = await chainCa("CN=Wallet Provider Root CA");
            const { x5c } = await constraintBreakingChain(
                attestationCa,
                constraint,
            );
            const header = Buffer.from(
                JSON.stringify({ alg: "ES256", x5c }),
            ).toString("base64url");

            const rejected = validate(`${header}.e30.c2ln`, [
                {
                    serviceTypeIdentifier:
                        ServiceTypeIdentifiers.WalletSolutionIssuance,
                    certValue: der(attestationCa.cert),
                },
            ]);
            await expect(rejected).rejects.toBeInstanceOf(
                UnauthorizedException,
            );
            await expect(rejected).rejects.toThrow(
                `Wallet attestation certificate chain is not valid: Intermediate certificate breaks a certificate path constraint: ${constraintBreaks[constraint]}`,
            );
        });
    }

    // A replayed older provider list keeps its valid signature; its passed
    // NextUpdate discards it (ETSI TS 119 602 §6.3.15), the other lists count.
    describe("with an outdated wallet-provider list", () => {
        const day = 86_400_000;
        const current = () => new Date(Date.now() + day).toISOString();
        const outdated = () => new Date(Date.now() - day).toISOString();

        async function verifyWith(
            lists: Array<{ withProvider: boolean; nextUpdate: string }>,
        ) {
            const { attestationCa, jwt } = await provider();
            const providerEntity = {
                entityId: "provider",
                services: [
                    {
                        serviceTypeIdentifier:
                            ServiceTypeIdentifiers.WalletSolutionIssuance,
                        certValue: der(attestationCa),
                    },
                ],
            };
            const otherEntity = {
                entityId: "other provider",
                services: [
                    {
                        serviceTypeIdentifier:
                            ServiceTypeIdentifiers.WalletSolutionIssuance,
                        certValue: der((await provider()).attestationCa),
                    },
                ],
            };
            const loadVerified = vi.fn();
            for (const list of lists) {
                loadVerified.mockResolvedValueOnce({
                    // Without the provider, the list names another one.
                    entities: [
                        list.withProvider ? providerEntity : otherEntity,
                    ],
                    nextUpdate: list.nextUpdate,
                    sequenceNumber: 1,
                });
            }
            const noNumbers = acceptedSequenceNumbersFake();
            const trustStoreService = new TrustStoreService(
                new CollectTrustedEntities({ loadVerified }, noNumbers),
                {} as never,
                {} as never,
                {} as never,
                noNumbers,
            );
            vi.spyOn(
                (trustStoreService as unknown as { logger: Logger }).logger,
                "warn",
            ).mockImplementation(() => {});
            return (
                Object.assign(
                    Object.create(WalletAttestationService.prototype),
                    {
                        getIssuer: () => ({ verifyWalletAttestation: vi.fn() }),
                        settings: { cryptoToleranceSeconds: 0 },
                        logger: { debug: vi.fn(), warn: vi.fn() },
                        trustStoreService,
                        x509ValidationService: new X509ValidationService(),
                    },
                ) as WalletAttestationService
            ).verifyWalletAttestation(
                "tenant",
                { clientAttestationJwt: jwt, clientAttestationPopJwt: "pop" },
                "https://as.example",
                true,
                lists.map((_, i) => ({
                    url: `https://trust.example/list-${i}`,
                    verifierX509Der: "MII",
                })),
                // The attestation has no status claim; only provider trust is under test.
                RevocationCheckMode.Disabled,
            );
        }

        it("accepts a provider in a current list next to an outdated one", async () => {
            await expect(
                verifyWith([
                    { withProvider: true, nextUpdate: current() },
                    { withProvider: true, nextUpdate: outdated() },
                ]),
            ).resolves.toBeUndefined();
        });

        it("rejects with 401 a provider listed only in the outdated list, and says lists were left out", async () => {
            const rejected = verifyWith([
                { withProvider: false, nextUpdate: current() },
                { withProvider: true, nextUpdate: outdated() },
            ]);
            await expect(rejected).rejects.toBeInstanceOf(
                UnauthorizedException,
            );
            await expect(rejected).rejects.toThrow(
                "Wallet provider certificate is not trusted - no matching entity in trust list (1 outdated trust list(s) left out; the server log names them)",
            );
            // The answer goes to the wallet; only the log names the list.
            await expect(rejected).rejects.not.toThrow("trust.example");
        });

        it("rejects with 401 when every list is outdated", async () => {
            const rejected = verifyWith([
                { withProvider: true, nextUpdate: outdated() },
                { withProvider: true, nextUpdate: outdated() },
            ]);
            await expect(rejected).rejects.toBeInstanceOf(
                UnauthorizedException,
            );
            await expect(rejected).rejects.toThrow(
                "No configured trust list is current",
            );
        });
    });
});

describe("WalletAttestationService wallet unit status", () => {
    const uri = "https://wp.example/wua-status";
    const trustLists = [{ trustListId: "providers", url: "" }];
    const provider = { entity: { entityId: "wp" } };

    function createService(options: {
        matched?: boolean;
        signatureValid?: boolean;
        statuses?: Record<number, number | Error>;
    }) {
        const getTrustStore = vi.fn(async () => ({
            entities: [{ entityId: "wp" }],
            discarded: [],
        }));
        const matchAttestationSigner = vi.fn(async () =>
            options.matched === false ? null : provider,
        );
        const getStatusListJwt = vi.fn(async () => "status-list-jwt");
        const getStatusFromStatusListJwt = vi.fn(
            (_jwt: string, entry: { idx: number }) => {
                const status = options.statuses?.[entry.idx] ?? 0;
                if (status instanceof Error) throw status;
                return { status, isValid: status === 0, description: "" };
            },
        );
        const verifyRevocationListSignature = vi.fn(
            async () => options.signatureValid !== false,
        );
        const service = Object.assign(
            Object.create(WalletAttestationService.prototype),
            {
                logger: { warn: vi.fn(), debug: vi.fn() },
                trustStoreService: { getTrustStore },
                x509ValidationService: { matchAttestationSigner },
                statusListVerifierService: {
                    getStatusListJwt,
                    getStatusFromStatusListJwt,
                },
                settings: { cryptoToleranceSeconds: 5 },
                verifyRevocationListSignature,
            },
        ) as WalletAttestationService;
        return {
            service,
            getStatusListJwt,
            matchAttestationSigner,
            getStatusFromStatusListJwt,
            verifyRevocationListSignature,
        };
    }

    const read = (service: WalletAttestationService, indexes: number[]) =>
        service.readWalletUnitStatuses(
            "tenant",
            ["leaf"],
            uri,
            indexes,
            trustLists,
        );

    it("verifies the list once against the matched provider and reads every index", async () => {
        const {
            service,
            getStatusListJwt,
            matchAttestationSigner,
            getStatusFromStatusListJwt,
            verifyRevocationListSignature,
        } = createService({ statuses: { 3: 1 } });

        await expect(read(service, [2, 3])).resolves.toEqual(
            new Map([
                [2, 0],
                [3, 1],
            ]),
        );
        // The attestation's certificates were checked at issuance; once they
        // expire, the wallet unit can still be revoked.
        expect(matchAttestationSigner).toHaveBeenCalledWith(
            ["leaf"],
            [{ entityId: "wp" }],
            { ignoreValidityPeriods: true },
        );
        expect(getStatusListJwt).toHaveBeenCalledOnce();
        expect(getStatusListJwt).toHaveBeenCalledWith(uri, "tenant");
        expect(verifyRevocationListSignature).toHaveBeenCalledOnce();
        expect(verifyRevocationListSignature).toHaveBeenCalledWith(
            { type: "statusList", jwt: "status-list-jwt" },
            provider,
            expect.objectContaining({ entities: [{ entityId: "wp" }] }),
        );
        expect(getStatusFromStatusListJwt).toHaveBeenCalledWith(
            "status-list-jwt",
            { uri, idx: 3 },
            5,
        );
    });

    it("leaves out an index outside the list", async () => {
        const { service } = createService({
            statuses: {
                9: new StatusListIndexOutOfRange(
                    "Status list index 9 is outside the list",
                ),
            },
        });

        await expect(read(service, [1, 9])).resolves.toEqual(new Map([[1, 0]]));
    });

    it("refuses a list whose claims are wrong", async () => {
        const { service } = createService({
            statuses: {
                1: new InvalidStatusListTokenError(
                    "Status list token has expired",
                ),
            },
        });

        await expect(read(service, [1])).rejects.toThrow("has expired");
    });

    it("refuses a provider that is no longer trusted", async () => {
        const { service } = createService({ matched: false });

        await expect(read(service, [1])).rejects.toThrow(
            "no longer in the wallet provider trust lists",
        );
    });

    it("refuses a list not signed by the provider", async () => {
        const { service } = createService({ signatureValid: false });

        await expect(read(service, [1])).rejects.toThrow(
            "Status list JWT signature verification failed",
        );
    });

    // The attestation's certificates are not checked again; those of the
    // status list's path are, whatever signs it.
    describe("of a wallet unit whose attestation certificates have expired", () => {
        /**
         * A provider whose attestation CA and attestation signing
         * certificate have expired, listing `revocationCa` as its
         * WalletSolution/Revocation service if given, else `renewedCa` (if
         * given, after or before the expired CA) as WalletSolution/Issuance,
         * and a reader of index 3 (revoked) from a given status list.
         */
        async function expiredProvider(
            options: {
                revocationCa?: Awaited<ReturnType<typeof ca>>;
                renewedCa?: "listed after" | "listed before";
            } = {},
        ) {
            const attestationCa = await ca(
                "Wallet Provider CA",
                periodsOutside.expired(),
            );
            const renewedCa = await ca(
                "Wallet Provider CA",
                currentPeriod(),
                attestationCa.keys,
                "03",
            );
            const leaf = await x509.X509CertificateGenerator.create({
                serialNumber: "02",
                subject: "CN=Wallet Unit Attestation Signer",
                issuer: attestationCa.cert.subject,
                ...periodsOutside.expired(),
                publicKey: (await keys()).publicKey,
                signingKey: attestationCa.keys.privateKey,
                signingAlgorithm: algorithm,
            });
            const issuance = (cert: x509.X509Certificate) => ({
                serviceTypeIdentifier:
                    ServiceTypeIdentifiers.WalletSolutionIssuance,
                certValue: der(cert),
            });
            const services = [
                ...(options.renewedCa === "listed before"
                    ? [issuance(renewedCa.cert)]
                    : []),
                issuance(attestationCa.cert),
                ...(options.renewedCa === "listed after"
                    ? [issuance(renewedCa.cert)]
                    : []),
                ...(options.revocationCa
                    ? [
                          {
                              serviceTypeIdentifier:
                                  ServiceTypeIdentifiers.WalletSolutionRevocation,
                              certValue: der(options.revocationCa.cert),
                          },
                      ]
                    : []),
            ];
            const read = (statusListJwt: string) =>
                (
                    Object.assign(
                        Object.create(WalletAttestationService.prototype),
                        {
                            logger: {
                                warn: vi.fn(),
                                debug: vi.fn(),
                                error: vi.fn(),
                            },
                            cryptoImplementationService: {
                                getCryptoFromJwk: () => ES256,
                            },
                            trustStoreService: {
                                getTrustStore: async () => ({
                                    entities: [{ entityId: "wp", services }],
                                    discarded: [],
                                }),
                            },
                            x509ValidationService: new X509ValidationService(),
                            statusListVerifierService: {
                                getStatusListJwt: async () => statusListJwt,
                                getStatusFromStatusListJwt: () => ({
                                    status: 1,
                                    isValid: false,
                                    description: "",
                                }),
                            },
                            settings: { cryptoToleranceSeconds: 5 },
                        },
                    ) as WalletAttestationService
                ).readWalletUnitStatuses(
                    "tenant",
                    [der(leaf)],
                    uri,
                    [3],
                    trustLists,
                );
            return { attestationCa, renewedCa, read };
        }

        it("reads the status from a list under a current revocation CA", async () => {
            const revocationCa = await ca(
                "Wallet Provider Status CA",
                currentPeriod(),
            );
            const { read } = await expiredProvider({ revocationCa });

            await expect(
                read(await statusListUnder(revocationCa)),
            ).resolves.toEqual(new Map([[3, 1]]));
        });

        for (const renewal of ["listed after", "listed before"] as const) {
            it(`reads the status from a list under the renewed attestation CA of a provider without revocation certificate (renewal ${renewal})`, async () => {
                const { renewedCa, read } = await expiredProvider({
                    renewedCa: renewal,
                });

                await expect(
                    read(await statusListUnder(renewedCa)),
                ).resolves.toEqual(new Map([[3, 1]]));
            });
        }

        it("reads nothing from a list under the expired attestation CA of a provider without revocation certificate", async () => {
            const { attestationCa, read } = await expiredProvider();

            await expect(
                read(await statusListUnder(attestationCa)),
            ).rejects.toThrow(
                `Status list JWT signature verification failed - certificate chain is not valid: ${certificateFailure("Trust list", "expired")}`,
            );
        });
    });

    it("refuses without wallet provider trust lists", async () => {
        const { service } = createService({});

        await expect(
            service.readWalletUnitStatuses("tenant", ["leaf"], uri, [1], []),
        ).rejects.toThrow("No wallet provider trust lists are configured");
    });

    it("reads nothing for an attestation whose certificate path breaks an RFC 5280 constraint", async () => {
        const attestationCa = await chainCa("CN=Wallet Provider Root CA");
        const { x5c } = await constraintBreakingChain(
            attestationCa,
            "not a CA",
        );
        const getStatusListJwt = vi.fn();
        const service = Object.assign(
            Object.create(WalletAttestationService.prototype),
            {
                logger: { warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
                trustStoreService: {
                    getTrustStore: async () => ({
                        entities: [
                            {
                                entityId: "wp",
                                services: [
                                    {
                                        serviceTypeIdentifier:
                                            ServiceTypeIdentifiers.WalletSolutionIssuance,
                                        certValue: der(attestationCa.cert),
                                    },
                                ],
                            },
                        ],
                        discarded: [],
                    }),
                },
                x509ValidationService: new X509ValidationService(),
                statusListVerifierService: { getStatusListJwt },
                settings: { cryptoToleranceSeconds: 5 },
            },
        ) as WalletAttestationService;

        await expect(
            service.readWalletUnitStatuses(
                "tenant",
                x5c,
                uri,
                [0],
                [{ trustListId: "providers", url: "" }],
            ),
        ).rejects.toThrow(
            `Intermediate certificate breaks a certificate path constraint: ${constraintBreaks["not a CA"]}`,
        );
        expect(getStatusListJwt).not.toHaveBeenCalled();
    });
});

describe("WalletAttestationService wallet unit identifier list", () => {
    const uri = "https://wp.example/wua-ids";
    const trustLists = [{ trustListId: "providers", url: "" }];
    const provider = { entity: { entityId: "wp" } };
    /** base64url of the bytes 01 02 03 04, which the list holds. */
    const listedId = "AQIDBA";
    /** base64url of the bytes 05 06 07 08, which it does not. */
    const unlistedId = "BQYHCA";

    function createService(options: {
        matched?: boolean;
        signatureValid?: boolean;
        fetchError?: Error;
        claimsError?: Error;
    }) {
        const getTrustStore = vi.fn(async () => ({
            entities: [{ entityId: "wp" }],
            discarded: [],
        }));
        const matchAttestationSigner = vi.fn(async () =>
            options.matched === false ? null : provider,
        );
        const verifyClaims = vi.fn(() => {
            if (options.claimsError) throw options.claimsError;
        });
        const list = {
            token: new Uint8Array(),
            cwt: { verifyClaims, payload: { getClaim: () => undefined } },
            identifiers: new Set(["01020304"]),
        };
        const getIdentifierList = vi.fn(async () => {
            if (options.fetchError) throw options.fetchError;
            return list;
        });
        // The lookup of the verifier, with its claim checks mocked above.
        const verifier = Object.assign(
            Object.create(StatusListVerifierService.prototype),
            { getIdentifierList },
        );
        const verifyRevocationListSignature = vi.fn(
            async () => options.signatureValid !== false,
        );
        const service = Object.assign(
            Object.create(WalletAttestationService.prototype),
            {
                logger: { warn: vi.fn(), debug: vi.fn() },
                trustStoreService: { getTrustStore },
                x509ValidationService: { matchAttestationSigner },
                statusListVerifierService: verifier,
                settings: { cryptoToleranceSeconds: 5 },
                verifyRevocationListSignature,
            },
        ) as WalletAttestationService;
        return {
            service,
            list,
            getIdentifierList,
            matchAttestationSigner,
            verifyClaims,
            verifyRevocationListSignature,
        };
    }

    const read = (
        service: WalletAttestationService,
        ids: string[],
        lists = trustLists,
    ) =>
        service.readWalletUnitIdentifierList(
            "tenant",
            ["leaf"],
            uri,
            ids,
            lists,
        );

    it("verifies the list once against the matched provider and returns the listed ids", async () => {
        const {
            service,
            list,
            getIdentifierList,
            matchAttestationSigner,
            verifyClaims,
            verifyRevocationListSignature,
        } = createService({});

        await expect(read(service, [listedId, unlistedId])).resolves.toEqual(
            new Set([listedId]),
        );
        // As for status lists, the attestation's certificates are not
        // checked again.
        expect(matchAttestationSigner).toHaveBeenCalledWith(
            ["leaf"],
            [{ entityId: "wp" }],
            { ignoreValidityPeriods: true },
        );
        expect(getIdentifierList).toHaveBeenCalledOnce();
        expect(getIdentifierList).toHaveBeenCalledWith(uri, "tenant");
        expect(verifyRevocationListSignature).toHaveBeenCalledOnce();
        expect(verifyRevocationListSignature).toHaveBeenCalledWith(
            { type: "identifierList", list },
            provider,
            expect.objectContaining({ entities: [{ entityId: "wp" }] }),
        );
        // `sub` must name the list the attestations name.
        expect(verifyClaims).toHaveBeenCalledWith({ uri, skewSeconds: 5 });
    });

    it("refuses a list whose claims are wrong", async () => {
        const { service } = createService({
            claimsError: new Error("sub mismatch"),
        });

        await expect(read(service, [listedId])).rejects.toThrow(
            "Identifier list token rejected: sub mismatch",
        );
    });

    it("refuses a list that cannot be fetched", async () => {
        const { service } = createService({
            fetchError: new RevocationListUnavailableError("timeout"),
        });

        await expect(read(service, [listedId])).rejects.toThrow("timeout");
    });

    it("refuses a provider that is no longer trusted", async () => {
        const { service, getIdentifierList } = createService({
            matched: false,
        });

        await expect(read(service, [listedId])).rejects.toThrow(
            "no longer in the wallet provider trust lists",
        );
        expect(getIdentifierList).not.toHaveBeenCalled();
    });

    it("refuses a list not signed by the provider", async () => {
        const { service } = createService({ signatureValid: false });

        await expect(read(service, [listedId])).rejects.toThrow(
            "Identifier list signature verification failed",
        );
    });

    it("refuses without wallet provider trust lists", async () => {
        const { service } = createService({});

        await expect(read(service, [listedId], [])).rejects.toThrow(
            "No wallet provider trust lists are configured",
        );
    });
});
