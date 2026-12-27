import * as x509 from "@peculiar/x509";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    certificateFailure,
    currentPeriod,
    outsideStates,
    periodsOutside,
} from "../../test/trust/attestation-certificate-periods.fixture.js";
import {
    chainBelow,
    chainCa,
    constraintBreakingChain,
    constraintBreaks,
    sameSubjectCertificates,
} from "../../test/trust/certificate-chain.fixture.js";
import { CertificateChainTooLong } from "../shared/utils/certificate-chain-length.util.js";
import {
    CertificatePathBuilder,
    CertificatePathLimitExceeded,
    MAX_CERTIFICATE_PATH_LENGTH,
    MAX_PATH_SIGNATURE_CHECKS,
} from "../shared/utils/certificate-path.util.js";
import type { ValidityPeriod } from "../shared/utils/certificate-validity.util.js";
import {
    AttestationCertificatePathConstraintViolation,
    isAttestationChainRejection,
} from "./domain/attestation-certificate-validity.js";
import {
    credentialIssuerServiceTypes,
    ServiceTypeIdentifiers,
    type TrustedEntity,
    walletAttestationSignerServiceTypes,
} from "./types.js";
import {
    type ServiceTypeFilter,
    X509ValidationService,
} from "./x509-validation.service.js";

const PID_ISSUANCE = "http://uri.etsi.org/19602/SvcType/PID/Issuance";
const PID_REVOCATION = "http://uri.etsi.org/19602/SvcType/PID/Revocation";
const EAA_ISSUANCE = "http://uri.etsi.org/19602/SvcType/EAA/Issuance";
const EAA_REVOCATION = "http://uri.etsi.org/19602/SvcType/EAA/Revocation";

function entity(
    entityId: string,
    services: Array<[serviceTypeIdentifier: string, certValue: string]>,
): TrustedEntity {
    return {
        entityId,
        services: services.map(([serviceTypeIdentifier, certValue]) => ({
            serviceTypeIdentifier,
            certValue,
        })),
    };
}

const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };

async function selfSigned(name: string, ca: boolean) {
    const keys = (await crypto.subtle.generateKey(algorithm, true, [
        "sign",
        "verify",
    ])) as CryptoKeyPair;
    return x509.X509CertificateGenerator.createSelfSigned({
        serialNumber: "01",
        name: `CN=${name}`,
        notBefore: new Date(Date.now() - 60_000),
        notAfter: new Date(Date.now() + 3_600_000),
        keys,
        signingAlgorithm: algorithm,
        extensions: [new x509.BasicConstraintsExtension(ca, 0, true)],
    });
}

const der = (cert: x509.X509Certificate) =>
    Buffer.from(cert.rawData).toString("base64");

describe("X509ValidationService.anchorCertValuesFor", () => {
    const service = new X509ValidationService();
    const entities = [
        entity("a", [
            [PID_ISSUANCE, "a-issuance"],
            [PID_REVOCATION, "a-revocation"],
        ]),
        entity("b", [
            [EAA_REVOCATION, "b-revocation"],
            [EAA_ISSUANCE, "b-issuance"],
        ]),
    ];
    const order = (filter: ServiceTypeFilter) =>
        service
            .anchorCertValuesFor(entities, filter)
            .map(({ certValue }) => certValue);

    it("lists the services of the requested types first, keeping trust-list order in both groups", () => {
        expect(order([PID_REVOCATION, EAA_REVOCATION])).toEqual([
            "a-revocation",
            "b-revocation",
            "a-issuance",
            "b-issuance",
        ]);
        expect(order(credentialIssuerServiceTypes)).toEqual([
            "a-issuance",
            "b-issuance",
            "a-revocation",
            "b-revocation",
        ]);
    });

    it("matches a listed service type identifier exactly", () => {
        expect(order([EAA_REVOCATION])).toEqual([
            "b-revocation",
            "a-issuance",
            "a-revocation",
            "b-issuance",
        ]);
    });

    it("lists the services of the listed types first", () => {
        const walletEntities = [
            entity("provider", [
                [ServiceTypeIdentifiers.WalletSolutionRevocation, "revocation"],
                [ServiceTypeIdentifiers.WalletSolutionIssuance, "issuance"],
                [ServiceTypeIdentifiers.WalletSolution, "base"],
            ]),
        ];
        expect(
            service
                .anchorCertValuesFor(
                    walletEntities,
                    walletAttestationSignerServiceTypes,
                )
                .map(({ certValue }) => certValue),
        ).toEqual(["issuance", "base", "revocation"]);
    });

    it("returns every certificate, also when no service matches", () => {
        expect(order(["http://uri.etsi.org/19602/SvcType/Unknown"])).toEqual([
            "a-issuance",
            "a-revocation",
            "b-revocation",
            "b-issuance",
        ]);
        expect(
            service.anchorCertValuesFor([], credentialIssuerServiceTypes),
        ).toEqual([]);
    });
});

describe("X509ValidationService.pathMatchesTrustedEntities with a list of service types", () => {
    const service = new X509ValidationService();
    const providerCa = () => selfSigned("Wallet Provider CA", true);

    const listedAs = (ca: x509.X509Certificate, serviceType: string) =>
        entity("provider", [[serviceType, der(ca)]]);

    it.each([
        ServiceTypeIdentifiers.WalletSolution,
        ServiceTypeIdentifiers.WalletSolutionIssuance,
    ])("matches a certificate listed as %s", async (serviceType) => {
        const ca = await providerCa();
        await expect(
            service.pathMatchesTrustedEntities(
                [ca],
                [listedAs(ca, serviceType)],
                "leaf",
                walletAttestationSignerServiceTypes,
            ),
        ).resolves.not.toBeNull();
    });

    it("does not match a certificate listed only as WalletSolution/Revocation", async () => {
        const ca = await providerCa();
        const revocationOnly = listedAs(
            ca,
            ServiceTypeIdentifiers.WalletSolutionRevocation,
        );

        await expect(
            service.pathMatchesTrustedEntities(
                [ca],
                [revocationOnly],
                "leaf",
                walletAttestationSignerServiceTypes,
            ),
        ).resolves.toBeNull();
    });
});

describe("X509ValidationService.pathMatchesTrustedEntities revocation pairing", () => {
    const service = new X509ValidationService();

    it("names the revocation certificate paired with the matched issuance service", async () => {
        const issuerCa = await selfSigned("PID Provider CA", true);
        const eaaRevocation = await selfSigned("EAA Status Signer", false);
        const pidRevocation = await selfSigned("PID Status Signer", false);

        const match = await service.pathMatchesTrustedEntities(
            [issuerCa],
            [
                entity("pid-provider", [
                    [ServiceTypeIdentifiers.EaaRevocation, der(eaaRevocation)],
                    [ServiceTypeIdentifiers.PIDIssuance, der(issuerCa)],
                    [ServiceTypeIdentifiers.PIDRevocation, der(pidRevocation)],
                ]),
            ],
            "leaf",
            credentialIssuerServiceTypes,
        );

        expect(match?.issuanceServiceType).toBe(
            ServiceTypeIdentifiers.PIDIssuance,
        );
        expect(match?.revocationThumbprint).toBe(
            Buffer.from(await pidRevocation.getThumbprint("SHA-256")).toString(
                "hex",
            ),
        );
    });
});

describe("X509ValidationService.pathMatchesTrustedEntities with the credential issuer types", () => {
    const service = new X509ValidationService();
    const ca = (name: string) => selfSigned(name, true);

    it.each([
        ServiceTypeIdentifiers.WalletSolutionIssuance,
        "http://uri.etsi.org/19602/SvcType/WRPAC/Issuance",
    ])(
        "does not match a %s certificate of a PID provider",
        async (serviceType) => {
            const pidCa = await ca("PID Provider CA");
            const otherCa = await ca("Other CA");

            await expect(
                service.pathMatchesTrustedEntities(
                    [otherCa],
                    [
                        entity("pid-provider", [
                            [ServiceTypeIdentifiers.PIDIssuance, der(pidCa)],
                            [serviceType, der(otherCa)],
                        ]),
                    ],
                    "leaf",
                    credentialIssuerServiceTypes,
                ),
            ).resolves.toBeNull();
        },
    );
});

describe("X509ValidationService.statusListSignerMatchMode", () => {
    const service = new X509ValidationService();

    /** A PID provider that also issues Pub-EAAs and runs a wallet solution. */
    async function provider() {
        const certs = {
            pidIssuance: await selfSigned("PID Issuance CA", true),
            pidRevocation: await selfSigned("PID Status Signer", false),
            pubEaaIssuance: await selfSigned("Pub-EAA Issuance CA", true),
            walletRevocation: await selfSigned("Wallet Status Signer", false),
        };
        const trustedEntity = entity("provider", [
            [ServiceTypeIdentifiers.PIDIssuance, der(certs.pidIssuance)],
            [ServiceTypeIdentifiers.PIDRevocation, der(certs.pidRevocation)],
            [ServiceTypeIdentifiers.PubEaaIssuance, der(certs.pubEaaIssuance)],
            [
                ServiceTypeIdentifiers.WalletSolutionRevocation,
                der(certs.walletRevocation),
            ],
        ]);
        return { certs, trustedEntity };
    }

    async function matchedWith(
        trustedEntity: TrustedEntity,
        issuance: x509.X509Certificate,
    ) {
        const matched = await service.pathMatchesTrustedEntities(
            [issuance],
            [trustedEntity],
            "leaf",
            credentialIssuerServiceTypes,
        );
        expect(matched).not.toBeNull();
        return matched!;
    }

    it("accepts the PID/Revocation signer for a PID issuer, and no other revocation service", async () => {
        const { certs, trustedEntity } = await provider();
        const matched = await matchedWith(trustedEntity, certs.pidIssuance);

        await expect(
            service.statusListSignerMatchMode(
                [certs.pidRevocation],
                matched,
                "leaf",
            ),
        ).resolves.not.toBeNull();
        await expect(
            service.statusListSignerMatchMode(
                [certs.walletRevocation],
                matched,
                "leaf",
            ),
        ).resolves.toBeNull();
    });

    it("requires the matched certificate when no revocation service is paired with it", async () => {
        const { certs, trustedEntity } = await provider();
        const matched = await matchedWith(trustedEntity, certs.pubEaaIssuance);

        expect(service.statusListSigners(matched)).toEqual([
            {
                serviceTypeIdentifier: ServiceTypeIdentifiers.PubEaaIssuance,
                certValue: der(certs.pubEaaIssuance),
            },
        ]);
        await expect(
            service.statusListSignerMatchMode(
                [certs.pubEaaIssuance],
                matched,
                "leaf",
            ),
        ).resolves.not.toBeNull();
        await expect(
            service.statusListSignerMatchMode(
                [certs.pidRevocation],
                matched,
                "leaf",
            ),
        ).resolves.toBeNull();
    });
});

describe("X509ValidationService.isTimeValid", () => {
    const second = 1000;

    it("accepts both ends of the validity period and nothing outside it", async () => {
        const service = new X509ValidationService();
        const cert = await selfSigned("Issuer", false);
        const { notBefore, notAfter } = cert;

        expect(service.isTimeValid(cert, notBefore)).toBe(true);
        expect(service.isTimeValid(cert, notAfter)).toBe(true);
        expect(
            service.isTimeValid(cert, new Date(notBefore.getTime() - second)),
        ).toBe(false);
        expect(
            service.isTimeValid(cert, new Date(notAfter.getTime() + second)),
        ).toBe(false);
    });
});

describe("X509ValidationService.matchAttestationSigner validity periods", () => {
    const service = new X509ValidationService();
    const second = 1000;
    const hour = 3_600_000;

    async function keys() {
        return (await crypto.subtle.generateKey(algorithm, true, [
            "sign",
            "verify",
        ])) as CryptoKeyPair;
    }

    function ca(
        serialNumber: string,
        caKeys: CryptoKeyPair,
        period: ValidityPeriod = currentPeriod(),
        name = "CN=Wallet Provider CA",
    ) {
        return x509.X509CertificateGenerator.createSelfSigned({
            serialNumber,
            name,
            ...period,
            keys: caKeys,
            signingAlgorithm: algorithm,
            extensions: [
                new x509.BasicConstraintsExtension(true, undefined, true),
            ],
        });
    }

    async function issued(
        serialNumber: string,
        subject: string,
        issuer: x509.X509Certificate,
        issuerKeys: CryptoKeyPair,
        period: ValidityPeriod = currentPeriod(),
        isCa = false,
    ) {
        const subjectKeys = await keys();
        const cert = await x509.X509CertificateGenerator.create({
            serialNumber,
            subject,
            issuer: issuer.subject,
            ...period,
            publicKey: subjectKeys.publicKey,
            signingKey: issuerKeys.privateKey,
            signingAlgorithm: algorithm,
            extensions: isCa
                ? [new x509.BasicConstraintsExtension(true, 0, true)]
                : [],
        });
        return { cert, keys: subjectKeys };
    }

    /** A provider CA, listed as WalletSolution/Issuance, and a signing certificate under it. */
    async function provider(
        options: {
            caPeriod?: ValidityPeriod;
            leafPeriod?: ValidityPeriod;
        } = {},
    ) {
        const caKeys = await keys();
        const providerCa = await ca("01", caKeys, options.caPeriod);
        const { cert: leaf } = await issued(
            "02",
            "CN=Wallet Attestation Signer",
            providerCa,
            caKeys,
            options.leafPeriod,
        );
        return { providerCa, caKeys, leaf };
    }

    const listed = (...certs: x509.X509Certificate[]) => [
        entity(
            "provider",
            certs.map((cert): [string, string] => [
                ServiceTypeIdentifiers.WalletSolutionIssuance,
                der(cert),
            ]),
        ),
    ];

    const thumbprint = async (cert: x509.X509Certificate) =>
        Buffer.from(await cert.getThumbprint("SHA-256")).toString("hex");

    it("accepts a path whose certificates are all valid", async () => {
        const { providerCa, leaf } = await provider();

        await expect(
            service.matchAttestationSigner([der(leaf)], listed(providerCa)),
        ).resolves.toMatchObject({ matchMode: "ca" });
    });

    for (const state of outsideStates) {
        it(`rejects a signing certificate that is ${state}`, async () => {
            const { providerCa, leaf } = await provider({
                leafPeriod: periodsOutside[state](),
            });

            await expect(
                service.matchAttestationSigner([der(leaf)], listed(providerCa)),
            ).rejects.toThrow(certificateFailure("Signing", state));
        });

        it(`rejects a listed CA that is ${state}`, async () => {
            const { providerCa, leaf } = await provider({
                caPeriod: periodsOutside[state](),
            });

            await expect(
                service.matchAttestationSigner([der(leaf)], listed(providerCa)),
            ).rejects.toThrow(certificateFailure("Trust list", state));
        });

        it(`rejects an intermediate certificate that is ${state}`, async () => {
            const rootKeys = await keys();
            const root = await ca("01", rootKeys);
            const intermediate = await issued(
                "02",
                "CN=Wallet Provider Intermediate CA",
                root,
                rootKeys,
                periodsOutside[state](),
                true,
            );
            const { cert: leaf } = await issued(
                "03",
                "CN=Wallet Attestation Signer",
                intermediate.cert,
                intermediate.keys,
            );

            await expect(
                service.matchAttestationSigner(
                    [der(leaf), der(intermediate.cert)],
                    listed(root),
                ),
            ).rejects.toThrow(certificateFailure("Intermediate", state));
        });

        it(`rejects a pinned signing certificate that is ${state}`, async () => {
            const pinned = await x509.X509CertificateGenerator.createSelfSigned(
                {
                    serialNumber: "01",
                    name: "CN=Pinned Wallet Attestation Signer",
                    ...periodsOutside[state](),
                    keys: await keys(),
                    signingAlgorithm: algorithm,
                    extensions: [
                        new x509.BasicConstraintsExtension(false, 0, true),
                    ],
                },
            );

            await expect(
                service.matchAttestationSigner([der(pinned)], listed(pinned)),
            ).rejects.toThrow(certificateFailure("Signing", state));
        });
    }

    it("names the period and the time of the check", async () => {
        const { providerCa, leaf } = await provider({
            caPeriod: {
                notBefore: new Date("2025-01-01T00:00:00Z"),
                notAfter: new Date("2030-01-01T00:00:00Z"),
            },
            leafPeriod: {
                notBefore: new Date("2026-01-01T00:00:00Z"),
                notAfter: new Date("2026-06-01T00:00:00Z"),
            },
        });

        await expect(
            service.matchAttestationSigner([der(leaf)], listed(providerCa), {
                now: new Date("2026-07-01T00:00:00Z"),
            }),
        ).rejects.toThrow(
            "Signing certificate has expired (notAfter 2026-06-01T00:00:00.000Z, checked at 2026-07-01T00:00:00.000Z)",
        );
        await expect(
            service.matchAttestationSigner([der(leaf)], listed(providerCa), {
                now: new Date("2025-12-01T00:00:00Z"),
            }),
        ).rejects.toThrow(
            "Signing certificate is not yet valid (notBefore 2026-01-01T00:00:00.000Z, checked at 2025-12-01T00:00:00.000Z)",
        );
    });

    it("accepts both ends of a validity period", async () => {
        // The CA's period is wider, so only the signing certificate's ends
        // are at stake.
        const { providerCa, leaf } = await provider({
            caPeriod: {
                notBefore: new Date(Date.now() - 2 * hour),
                notAfter: new Date(Date.now() + 2 * hour),
            },
        });
        const match = (now: Date) =>
            service.matchAttestationSigner([der(leaf)], listed(providerCa), {
                now,
            });

        await expect(match(leaf.notBefore)).resolves.not.toBeNull();
        await expect(match(leaf.notAfter)).resolves.not.toBeNull();
        await expect(
            match(new Date(leaf.notBefore.getTime() - second)),
        ).rejects.toThrow("Signing certificate is not yet valid");
        await expect(
            match(new Date(leaf.notAfter.getTime() + second)),
        ).rejects.toThrow("Signing certificate has expired");
    });

    it("does not check a certificate above a pinned signing certificate", async () => {
        const caKeys = await keys();
        const expiredCa = await ca("01", caKeys, periodsOutside.expired());
        const { cert: leaf } = await issued(
            "02",
            "CN=Wallet Attestation Signer",
            expiredCa,
            caKeys,
        );

        await expect(
            service.matchAttestationSigner(
                [der(leaf), der(expiredCa)],
                listed(leaf),
            ),
        ).resolves.toMatchObject({ matchMode: "leaf-pinned" });
    });

    describe("with a CA renewed with the same subject and key", () => {
        async function renewal() {
            const caKeys = await keys();
            const expiredCa = await ca("01", caKeys, periodsOutside.expired());
            const renewedCa = await ca("02", caKeys);
            const { cert: leaf } = await issued(
                "03",
                "CN=Wallet Attestation Signer",
                renewedCa,
                caKeys,
            );
            return { expiredCa, renewedCa, leaf };
        }

        for (const order of ["expired first", "renewed first"] as const) {
            for (const x5c of ["without the CA", "with the expired CA"]) {
                it(`ends the path at the renewed CA while the expired one is still listed (${order}, x5c ${x5c})`, async () => {
                    const { expiredCa, renewedCa, leaf } = await renewal();

                    const matched = await service.matchAttestationSigner(
                        x5c === "with the expired CA"
                            ? [der(leaf), der(expiredCa)]
                            : [der(leaf)],
                        listed(
                            ...(order === "expired first"
                                ? [expiredCa, renewedCa]
                                : [renewedCa, expiredCa]),
                        ),
                    );

                    expect(matched?.issuanceThumbprint).toBe(
                        await thumbprint(renewedCa),
                    );
                });
            }
        }

        it("ends the path at the listed renewal when x5c carries the expired CA the list no longer names", async () => {
            const { expiredCa, renewedCa, leaf } = await renewal();

            const matched = await service.matchAttestationSigner(
                [der(leaf), der(expiredCa)],
                listed(renewedCa),
            );

            expect(matched?.issuanceThumbprint).toBe(
                await thumbprint(renewedCa),
            );
        });
    });

    it("rejects an expired attestation CA although a revocation CA with its subject and key is valid", async () => {
        const { providerCa, caKeys, leaf } = await provider({
            caPeriod: periodsOutside.expired(),
        });
        const revocationCa = await ca("09", caKeys);

        await expect(
            service.matchAttestationSigner(
                [der(leaf)],
                [
                    entity("provider", [
                        [
                            ServiceTypeIdentifiers.WalletSolutionRevocation,
                            der(revocationCa),
                        ],
                        [
                            ServiceTypeIdentifiers.WalletSolutionIssuance,
                            der(providerCa),
                        ],
                    ]),
                ],
            ),
        ).rejects.toThrow(certificateFailure("Trust list", "expired"));
    });

    it("does not let a revocation CA with the subject and key of a presented intermediate take its place", async () => {
        const rootKeys = await keys();
        const root = await ca("01", rootKeys);
        const intermediate = await issued(
            "02",
            "CN=Wallet Provider Intermediate CA",
            root,
            rootKeys,
            currentPeriod(),
            true,
        );
        const revocationTwin = await ca(
            "03",
            intermediate.keys,
            currentPeriod(),
            intermediate.cert.subject,
        );
        const { cert: leaf } = await issued(
            "04",
            "CN=Wallet Attestation Signer",
            intermediate.cert,
            intermediate.keys,
        );

        const matched = await service.matchAttestationSigner(
            [der(leaf), der(intermediate.cert)],
            [
                entity("provider", [
                    [ServiceTypeIdentifiers.WalletSolutionIssuance, der(root)],
                    [
                        ServiceTypeIdentifiers.WalletSolutionRevocation,
                        der(revocationTwin),
                    ],
                ]),
            ],
        );

        expect(matched?.issuanceThumbprint).toBe(await thumbprint(root));
    });

    it("skips listed certificates that cannot be parsed when it orders the anchors", async () => {
        const { providerCa, leaf } = await provider();

        await expect(
            service.matchAttestationSigner(
                [der(leaf)],
                [
                    ...listed(providerCa),
                    entity("other", [
                        [ServiceTypeIdentifiers.WalletSolutionIssuance, ""],
                        [
                            ServiceTypeIdentifiers.WalletSolutionRevocation,
                            "AAAA",
                        ],
                    ]),
                ],
            ),
        ).resolves.toMatchObject({ matchMode: "ca" });
    });

    it("leaves the periods unchecked when told to", async () => {
        const { providerCa, leaf } = await provider({
            caPeriod: periodsOutside.expired(),
            leafPeriod: periodsOutside.expired(),
        });

        await expect(
            service.matchAttestationSigner([der(leaf)], listed(providerCa), {
                ignoreValidityPeriods: true,
            }),
        ).resolves.toMatchObject({ matchMode: "ca" });
    });
});

describe("X509ValidationService.matchAttestationStatusListSigner", () => {
    const service = new X509ValidationService();
    const second = 1000;
    const hour = 3_600_000;

    async function keys() {
        return (await crypto.subtle.generateKey(algorithm, true, [
            "sign",
            "verify",
        ])) as CryptoKeyPair;
    }

    /** A certificate for `subjectKeys`, self-signed without `issuer`. */
    async function certificate(
        name: string,
        subjectKeys: CryptoKeyPair,
        options: {
            issuer?: { cert: x509.X509Certificate; keys: CryptoKeyPair };
            period?: ValidityPeriod;
            isCa?: boolean;
        } = {},
    ) {
        const cert = await x509.X509CertificateGenerator.create({
            serialNumber: "01",
            subject: name,
            issuer: options.issuer?.cert.subject ?? name,
            ...(options.period ?? currentPeriod()),
            publicKey: subjectKeys.publicKey,
            signingKey: (options.issuer?.keys ?? subjectKeys).privateKey,
            signingAlgorithm: algorithm,
            extensions: [
                new x509.BasicConstraintsExtension(
                    options.isCa ?? false,
                    undefined,
                    true,
                ),
            ],
        });
        return { cert, keys: subjectKeys };
    }

    /**
     * A wallet provider whose attestation CA is listed as
     * WalletSolution/Issuance and `revocation` as WalletSolution/Revocation,
     * and `others` listed for another provider.
     */
    async function provider(
        revocation: x509.X509Certificate,
        others: x509.X509Certificate[] = [],
    ) {
        const attestationCa = await certificate(
            "CN=Wallet Provider CA",
            await keys(),
            { isCa: true },
        );
        const entities = [
            entity("provider", [
                [
                    ServiceTypeIdentifiers.WalletSolutionIssuance,
                    der(attestationCa.cert),
                ],
                [
                    ServiceTypeIdentifiers.WalletSolutionRevocation,
                    der(revocation),
                ],
            ]),
            entity(
                "other",
                others.map((cert): [string, string] => [
                    ServiceTypeIdentifiers.WalletSolutionRevocation,
                    der(cert),
                ]),
            ),
        ];
        const matched = await service.pathMatchesTrustedEntities(
            [attestationCa.cert],
            entities,
            "leaf",
            walletAttestationSignerServiceTypes,
        );
        expect(matched).not.toBeNull();
        return { matched: matched!, entities };
    }

    it("names the period and the time of the check", async () => {
        const revocationCa = await certificate(
            "CN=Status List CA",
            await keys(),
            {
                isCa: true,
                period: {
                    notBefore: new Date("2025-01-01T00:00:00Z"),
                    notAfter: new Date("2030-01-01T00:00:00Z"),
                },
            },
        );
        const signer = await certificate(
            "CN=Status List Signer",
            await keys(),
            {
                issuer: revocationCa,
                period: {
                    notBefore: new Date("2026-01-01T00:00:00Z"),
                    notAfter: new Date("2026-06-01T00:00:00Z"),
                },
            },
        );
        const { matched, entities } = await provider(revocationCa.cert);
        const match = (now: string) =>
            service.matchAttestationStatusListSigner(
                [der(signer.cert)],
                matched,
                entities,
                { now: new Date(now) },
            );

        await expect(match("2026-07-01T00:00:00Z")).rejects.toThrow(
            "Signing certificate has expired (notAfter 2026-06-01T00:00:00.000Z, checked at 2026-07-01T00:00:00.000Z)",
        );
        await expect(match("2025-12-01T00:00:00Z")).rejects.toThrow(
            "Signing certificate is not yet valid (notBefore 2026-01-01T00:00:00.000Z, checked at 2025-12-01T00:00:00.000Z)",
        );
    });

    it("accepts both ends of a validity period", async () => {
        // The CA's period is wider, so only the signing certificate's ends
        // are at stake.
        const revocationCa = await certificate(
            "CN=Status List CA",
            await keys(),
            {
                isCa: true,
                period: {
                    notBefore: new Date(Date.now() - 2 * hour),
                    notAfter: new Date(Date.now() + 2 * hour),
                },
            },
        );
        const signer = await certificate(
            "CN=Status List Signer",
            await keys(),
            {
                issuer: revocationCa,
            },
        );
        const { matched, entities } = await provider(revocationCa.cert);
        const match = (now: Date) =>
            service.matchAttestationStatusListSigner(
                [der(signer.cert)],
                matched,
                entities,
                { now },
            );

        await expect(match(signer.cert.notBefore)).resolves.toMatchObject({
            matched: true,
        });
        await expect(match(signer.cert.notAfter)).resolves.toMatchObject({
            matched: true,
        });
        await expect(
            match(new Date(signer.cert.notBefore.getTime() - second)),
        ).rejects.toThrow(certificateFailure("Signing", "not yet valid"));
        await expect(
            match(new Date(signer.cert.notAfter.getTime() + second)),
        ).rejects.toThrow(certificateFailure("Signing", "expired"));
    });

    it("does not check the periods of a path that ends at no status list signer of the provider", async () => {
        const revocationCa = await certificate(
            "CN=Status List CA",
            await keys(),
            { isCa: true },
        );
        const foreignCa = await certificate("CN=Foreign CA", await keys(), {
            isCa: true,
            period: periodsOutside.expired(),
        });
        const signer = await certificate(
            "CN=Status List Signer",
            await keys(),
            {
                issuer: foreignCa,
                period: periodsOutside.expired(),
            },
        );
        const { matched, entities } = await provider(revocationCa.cert, [
            foreignCa.cert,
        ]);

        await expect(
            service.matchAttestationStatusListSigner(
                [der(signer.cert)],
                matched,
                entities,
            ),
        ).resolves.toMatchObject({ matched: false });
    });

    it("ends the path at the listed renewal when x5c carries the expired revocation CA the list no longer names", async () => {
        const caKeys = await keys();
        const expiredCa = await certificate("CN=Status List CA", caKeys, {
            isCa: true,
            period: periodsOutside.expired(),
        });
        const renewedCa = await certificate("CN=Status List CA", caKeys, {
            isCa: true,
        });
        const signer = await certificate(
            "CN=Status List Signer",
            await keys(),
            { issuer: renewedCa },
        );
        const { matched, entities } = await provider(renewedCa.cert);

        const { path, matched: signerMatched } =
            await service.matchAttestationStatusListSigner(
                [der(signer.cert), der(expiredCa.cert)],
                matched,
                entities,
            );

        expect(signerMatched).toBe(true);
        expect(path.at(-1)?.equal(renewedCa.cert)).toBe(true);
    });

    for (const order of ["CA first", "pinned certificate first"] as const) {
        it(`checks only a pinned revocation certificate, not the expired CA above it that is listed as well (${order})`, async () => {
            const expiredCa = await certificate(
                "CN=Status List CA",
                await keys(),
                { isCa: true, period: periodsOutside.expired() },
            );
            const pinned = await certificate(
                "CN=Status List Signer",
                await keys(),
                { issuer: expiredCa },
            );
            const attestationCa = await certificate(
                "CN=Wallet Provider CA",
                await keys(),
                { isCa: true },
            );
            const revocation: Array<[string, string]> = [
                [
                    ServiceTypeIdentifiers.WalletSolutionRevocation,
                    der(expiredCa.cert),
                ],
                [
                    ServiceTypeIdentifiers.WalletSolutionRevocation,
                    der(pinned.cert),
                ],
            ];
            const entities = [
                entity("provider", [
                    [
                        ServiceTypeIdentifiers.WalletSolutionIssuance,
                        der(attestationCa.cert),
                    ],
                    ...(order === "CA first"
                        ? revocation
                        : [...revocation].reverse()),
                ]),
            ];
            const matched = await service.pathMatchesTrustedEntities(
                [attestationCa.cert],
                entities,
                "leaf",
                walletAttestationSignerServiceTypes,
            );

            await expect(
                service.matchAttestationStatusListSigner(
                    [der(pinned.cert)],
                    matched!,
                    entities,
                ),
            ).resolves.toMatchObject({ matched: true });
        });
    }

    it("does not let a listed certificate with the subject and key of a presented intermediate take its place", async () => {
        const revocationCa = await certificate(
            "CN=Status List CA",
            await keys(),
            { isCa: true },
        );
        const intermediate = await certificate(
            "CN=Status List Intermediate CA",
            await keys(),
            { issuer: revocationCa, isCa: true },
        );
        // Another provider lists a self-signed certificate with the
        // intermediate's subject and key.
        const twin = await certificate(
            "CN=Status List Intermediate CA",
            intermediate.keys,
            { isCa: true },
        );
        const signer = await certificate(
            "CN=Status List Signer",
            await keys(),
            {
                issuer: intermediate,
            },
        );
        const { matched, entities } = await provider(revocationCa.cert, [
            twin.cert,
        ]);

        const { path, matched: signerMatched } =
            await service.matchAttestationStatusListSigner(
                [der(signer.cert), der(intermediate.cert)],
                matched,
                entities,
            );

        expect(signerMatched).toBe(true);
        expect(path.map((cert) => cert.subject)).toEqual([
            "CN=Status List Signer",
            "CN=Status List Intermediate CA",
            "CN=Status List CA",
        ]);
    });

    it("accepts the revocation CA of a second provider that lists the attestation CA with the same service type", async () => {
        const attestationCa = await certificate(
            "CN=Shared Wallet Provider CA",
            await keys(),
            { isCa: true },
        );
        const firstRevocation = await certificate(
            "CN=First Status List CA",
            await keys(),
            { isCa: true },
        );
        const secondRevocation = await certificate(
            "CN=Second Status List CA",
            await keys(),
            { isCa: true },
        );
        const entities = [firstRevocation, secondRevocation].map(
            (revocation, index) =>
                entity(`provider-${index + 1}`, [
                    [
                        ServiceTypeIdentifiers.WalletSolutionIssuance,
                        der(attestationCa.cert),
                    ],
                    [
                        ServiceTypeIdentifiers.WalletSolutionRevocation,
                        der(revocation.cert),
                    ],
                ]),
        );
        const matched = await service.pathMatchesTrustedEntities(
            [attestationCa.cert],
            entities,
            "leaf",
            walletAttestationSignerServiceTypes,
        );
        expect(matched?.entity.entityId).toBe("provider-1");
        expect(matched?.alsoListedBy?.map((e) => e.entityId)).toEqual([
            "provider-2",
        ]);
        const signer = await certificate(
            "CN=Status List Signer",
            await keys(),
            {
                issuer: secondRevocation,
            },
        );

        await expect(
            service.matchAttestationStatusListSigner(
                [der(signer.cert)],
                matched!,
                entities,
            ),
        ).resolves.toMatchObject({ matched: true });
    });
    it("skips a later provider whose certificate of the same service type does not parse", async () => {
        const attestationCa = await certificate(
            "CN=Shared Wallet Provider CA",
            await keys(),
            { isCa: true },
        );
        const entities = [
            entity("provider-1", [
                [
                    ServiceTypeIdentifiers.WalletSolutionIssuance,
                    der(attestationCa.cert),
                ],
            ]),
            entity("broken", [
                [
                    ServiceTypeIdentifiers.WalletSolutionIssuance,
                    "not-a-certificate",
                ],
            ]),
            entity("provider-3", [
                [
                    ServiceTypeIdentifiers.WalletSolutionIssuance,
                    der(attestationCa.cert),
                ],
            ]),
        ];

        const matched = await service.pathMatchesTrustedEntities(
            [attestationCa.cert],
            entities,
            "leaf",
            walletAttestationSignerServiceTypes,
        );

        expect(matched?.entity.entityId).toBe("provider-1");
        expect(matched?.alsoListedBy?.map((e) => e.entityId)).toEqual([
            "provider-3",
        ]);
        expect(
            await service.pathMatchesTrustedEntities(
                [attestationCa.cert],
                entities.slice(0, 2),
                "leaf",
                walletAttestationSignerServiceTypes,
            ),
        ).not.toHaveProperty("alsoListedBy");
    });

    it("leaves out the attestation CA as a status list signer once another provider listing it names a revocation CA", async () => {
        const attestationCa = await certificate(
            "CN=Shared Wallet Provider CA",
            await keys(),
            { isCa: true },
        );
        const revocationCa = await certificate(
            "CN=Second Provider Status List CA",
            await keys(),
            { isCa: true },
        );
        const issuerOnly = entity("issuer-only", [
            [
                ServiceTypeIdentifiers.WalletSolutionIssuance,
                der(attestationCa.cert),
            ],
        ]);
        const withRevocation = entity("with-revocation", [
            [
                ServiceTypeIdentifiers.WalletSolutionIssuance,
                der(attestationCa.cert),
            ],
            [
                ServiceTypeIdentifiers.WalletSolutionRevocation,
                der(revocationCa.cert),
            ],
        ]);
        const underAttestationCa = await certificate(
            "CN=Status List Signer",
            await keys(),
            { issuer: attestationCa },
        );
        const underRevocationCa = await certificate(
            "CN=Status List Signer",
            await keys(),
            { issuer: revocationCa },
        );

        // Either provider may come first in the trust list.
        for (const entities of [
            [issuerOnly, withRevocation],
            [withRevocation, issuerOnly],
        ]) {
            const matched = await service.pathMatchesTrustedEntities(
                [attestationCa.cert],
                entities,
                "leaf",
                walletAttestationSignerServiceTypes,
            );
            expect(matched?.alsoListedBy).toHaveLength(1);

            await expect(
                service.matchAttestationStatusListSigner(
                    [der(underAttestationCa.cert)],
                    matched!,
                    entities,
                ),
            ).resolves.toMatchObject({ matched: false });
            await expect(
                service.matchAttestationStatusListSigner(
                    [der(underRevocationCa.cert)],
                    matched!,
                    entities,
                ),
            ).resolves.toMatchObject({ matched: true });
        }
    });
});

// The chain builder's work grows with the square of the chain's length (a
// status list host or a request body can send thousands of certificates), so
// an x5c above MAX_CERTIFICATE_CHAIN_LENGTH is refused before it is parsed
// and before the builder runs.
describe("X509ValidationService x5c length limit", () => {
    const service = new X509ValidationService();
    const tooLong = "x5c holds 11 certificates; at most 10 are accepted";

    afterEach(() => {
        vi.restoreAllMocks();
    });

    const buildSpy = () => vi.spyOn(CertificatePathBuilder.prototype, "build");

    /** A provider whose CA is listed as `serviceType`, and the matched entity. */
    async function provider(serviceType: string) {
        const providerCa = await chainCa("CN=Wallet Provider CA");
        const entities = [
            entity("provider", [[serviceType, der(providerCa.cert)]]),
        ];
        return { providerCa, entities };
    }

    it("refuses eleven entries in parseX5c before parsing them", () => {
        expect(() =>
            service.parseX5c(new Array(11).fill("not a certificate")),
        ).toThrow(CertificateChainTooLong);
    });

    it("refuses a presented chain of eleven in buildPath without building", async () => {
        const ca = await chainCa();
        const { chain } = await chainBelow(ca, 11);
        const build = buildSpy();

        await expect(
            service.buildPath(chain[0], chain, [ca.cert]),
        ).rejects.toThrow(tooLong);
        expect(build).not.toHaveBeenCalled();
    });

    it("matches a wallet attestation whose x5c holds ten certificates", async () => {
        const { providerCa, entities } = await provider(
            ServiceTypeIdentifiers.WalletSolutionIssuance,
        );
        const { x5c } = await chainBelow(providerCa, 10);

        await expect(
            service.matchAttestationSigner(x5c, entities),
        ).resolves.toMatchObject({ matchMode: "ca" });
    });

    it("refuses a wallet attestation whose x5c holds eleven certificates without building", async () => {
        const { providerCa, entities } = await provider(
            ServiceTypeIdentifiers.WalletSolutionIssuance,
        );
        const { x5c } = await chainBelow(providerCa, 11);
        const build = buildSpy();

        await expect(
            service.matchAttestationSigner(x5c, entities),
        ).rejects.toThrow(tooLong);
        expect(build).not.toHaveBeenCalled();
    });

    describe("for an attestation's status list", () => {
        /** A provider with a revocation CA, matched by its attestation CA. */
        async function providerWithRevocation() {
            const attestationCa = await chainCa("CN=Wallet Provider CA");
            const revocationCa = await chainCa("CN=Wallet Provider Status CA");
            const entities = [
                entity("provider", [
                    [
                        ServiceTypeIdentifiers.WalletSolutionIssuance,
                        der(attestationCa.cert),
                    ],
                    [
                        ServiceTypeIdentifiers.WalletSolutionRevocation,
                        der(revocationCa.cert),
                    ],
                ]),
            ];
            const matched = await service.pathMatchesTrustedEntities(
                [attestationCa.cert],
                entities,
                "leaf",
                walletAttestationSignerServiceTypes,
            );
            expect(matched).not.toBeNull();
            return { revocationCa, entities, matched: matched! };
        }

        it("matches a status list whose x5c holds ten certificates", async () => {
            const { revocationCa, entities, matched } =
                await providerWithRevocation();
            const { x5c } = await chainBelow(revocationCa, 10);

            await expect(
                service.matchAttestationStatusListSigner(
                    x5c,
                    matched,
                    entities,
                ),
            ).resolves.toMatchObject({ matched: true });
        });

        it("refuses a status list whose x5c holds eleven certificates without building", async () => {
            const { revocationCa, entities, matched } =
                await providerWithRevocation();
            const { x5c } = await chainBelow(revocationCa, 11);
            const build = buildSpy();

            await expect(
                service.matchAttestationStatusListSigner(
                    x5c,
                    matched,
                    entities,
                ),
            ).rejects.toThrow(tooLong);
            expect(build).not.toHaveBeenCalled();
        });
    });
});

// Every listed certificate is in the path builder's pool. Whoever controls a
// trust list decides how many of them share a subject, each one costing a
// signature check for a chain naming that subject as issuer, and how long a
// path through listed certificates is.
describe("X509ValidationService path limits with trust-list certificates", () => {
    const service = new X509ValidationService();
    const tooManyChecks = `Certificate path not found within ${MAX_PATH_SIGNATURE_CHECKS} signature checks`;

    afterEach(() => {
        vi.restoreAllMocks();
    });

    const signatureChecks = () =>
        vi.spyOn(x509.X509Certificate.prototype, "verify");

    /**
     * A provider whose CA is listed as an attestation signer after `decoys`
     * certificates with its subject, which do not verify its certificates.
     */
    async function providerAfter(decoys: number) {
        const providerCa = await chainCa("CN=Wallet Provider CA");
        const listed = [
            ...(await sameSubjectCertificates(providerCa.cert.subject, decoys)),
            providerCa.cert,
        ];
        const entities = [
            entity(
                "provider",
                listed.map((cert) => [
                    ServiceTypeIdentifiers.WalletSolutionIssuance,
                    der(cert),
                ]),
            ),
        ];
        return { providerCa, entities };
    }

    it("matches a wallet attestation whose CA is listed after ten certificates with its subject", async () => {
        const { providerCa, entities } = await providerAfter(10);
        const { x5c } = await chainBelow(providerCa, 1);

        await expect(
            service.matchAttestationSigner(x5c, entities),
        ).resolves.toMatchObject({ matchMode: "ca" });
    });

    it(`rejects a wallet attestation after ${MAX_PATH_SIGNATURE_CHECKS} signature checks when 200 listed signers share its issuer's subject`, async () => {
        const { providerCa, entities } = await providerAfter(200);
        const { x5c } = await chainBelow(providerCa, 1);
        const verify = signatureChecks();

        const matched = service.matchAttestationSigner(x5c, entities);
        await expect(matched).rejects.toBeInstanceOf(
            CertificatePathLimitExceeded,
        );
        await expect(matched).rejects.toThrow(tooManyChecks);
        expect(verify).toHaveBeenCalledTimes(MAX_PATH_SIGNATURE_CHECKS);
    });

    it(`rejects a wallet attestation after ${MAX_PATH_SIGNATURE_CHECKS} signature checks when 200 other listed certificates carry its issuer's name`, async () => {
        const providerCa = await chainCa("CN=Wallet Provider CA");
        const unlisted = await chainCa("CN=Decoy CA");
        const decoys = await sameSubjectCertificates(
            unlisted.cert.subject,
            200,
        );
        const entities = [
            entity("provider", [
                [
                    ServiceTypeIdentifiers.WalletSolutionIssuance,
                    der(providerCa.cert),
                ],
                ...decoys.map((cert): [string, string] => [
                    ServiceTypeIdentifiers.WalletSolutionRevocation,
                    der(cert),
                ]),
            ]),
        ];
        const { x5c } = await chainBelow(unlisted, 1);
        const verify = signatureChecks();

        await expect(
            service.matchAttestationSigner(x5c, entities),
        ).rejects.toThrow(tooManyChecks);
        expect(verify).toHaveBeenCalledTimes(MAX_PATH_SIGNATURE_CHECKS);
    });

    it(`rejects an attestation's status list after ${MAX_PATH_SIGNATURE_CHECKS} signature checks when 200 listed certificates share its issuer's subject`, async () => {
        const attestationCa = await chainCa("CN=Wallet Provider CA");
        const revocationCa = await chainCa("CN=Wallet Provider Status CA");
        const decoys = await sameSubjectCertificates(
            revocationCa.cert.subject,
            200,
        );
        const entities = [
            entity("provider", [
                [
                    ServiceTypeIdentifiers.WalletSolutionIssuance,
                    der(attestationCa.cert),
                ],
                ...[...decoys, revocationCa.cert].map(
                    (cert): [string, string] => [
                        ServiceTypeIdentifiers.WalletSolutionRevocation,
                        der(cert),
                    ],
                ),
            ]),
        ];
        const matched = await service.pathMatchesTrustedEntities(
            [attestationCa.cert],
            entities,
            "leaf",
            walletAttestationSignerServiceTypes,
        );
        const { x5c } = await chainBelow(revocationCa, 1);
        const verify = signatureChecks();

        await expect(
            service.matchAttestationStatusListSigner(x5c, matched!, entities),
        ).rejects.toThrow(tooManyChecks);
        expect(verify).toHaveBeenCalledTimes(MAX_PATH_SIGNATURE_CHECKS);
    });

    it(`rejects a credential chain in buildPath after ${MAX_PATH_SIGNATURE_CHECKS} signature checks when 200 anchors share its issuer's subject`, async () => {
        const issuerCa = await chainCa("CN=Issuer CA");
        const anchors = [
            ...(await sameSubjectCertificates(issuerCa.cert.subject, 200)),
            issuerCa.cert,
        ];
        const { chain } = await chainBelow(issuerCa, 1);
        const verify = signatureChecks();

        await expect(
            service.buildPath(chain[0], chain, anchors),
        ).rejects.toThrow(tooManyChecks);
        expect(verify).toHaveBeenCalledTimes(MAX_PATH_SIGNATURE_CHECKS);
    });

    describe("with intermediates listed below the provider's root", () => {
        /**
         * A provider that lists its root and the `length` - 1 CAs below it
         * as attestation signers, and the attestation's x5c with only the
         * signing certificate below them: a path of `length` + 1.
         */
        async function listedPath(length: number) {
            const root = await chainCa("CN=Wallet Provider Root CA");
            const { chain, x5c } = await chainBelow(root, length);
            const entities = [
                entity(
                    "provider",
                    [...chain.slice(1), root.cert].map((cert) => [
                        ServiceTypeIdentifiers.WalletSolutionIssuance,
                        der(cert),
                    ]),
                ),
            ];
            return { x5c: x5c.slice(0, 1), entities };
        }

        it(`matches a path of ${MAX_CERTIFICATE_PATH_LENGTH} certificates`, async () => {
            const { x5c, entities } = await listedPath(
                MAX_CERTIFICATE_PATH_LENGTH - 1,
            );

            await expect(
                service.matchAttestationSigner(x5c, entities),
            ).resolves.toMatchObject({ matchMode: "ca" });
        });

        it(`rejects a path of ${MAX_CERTIFICATE_PATH_LENGTH + 1} certificates`, async () => {
            const { x5c, entities } = await listedPath(
                MAX_CERTIFICATE_PATH_LENGTH,
            );

            await expect(
                service.matchAttestationSigner(x5c, entities),
            ).rejects.toThrow(
                `Certificate path is longer than ${MAX_CERTIFICATE_PATH_LENGTH} certificates`,
            );
        });
    });
});

describe("X509ValidationService attestation path constraints", () => {
    const service = new X509ValidationService();

    const listedAs = (
        serviceTypeIdentifier: string,
        ...certs: x509.X509Certificate[]
    ) => [
        entity(
            "provider",
            certs.map((cert): [string, string] => [
                serviceTypeIdentifier,
                der(cert),
            ]),
        ),
    ];
    const listed = (...certs: x509.X509Certificate[]) =>
        listedAs(ServiceTypeIdentifiers.WalletSolutionIssuance, ...certs);

    async function caWithPathLength(name: string, pathLength?: number) {
        const keys = (await crypto.subtle.generateKey(algorithm, true, [
            "sign",
            "verify",
        ])) as CryptoKeyPair;
        const cert = await x509.X509CertificateGenerator.createSelfSigned({
            serialNumber: "01",
            name,
            ...currentPeriod(),
            keys,
            signingAlgorithm: algorithm,
            extensions: [
                new x509.BasicConstraintsExtension(true, pathLength, true),
            ],
        });
        return { cert, keys };
    }

    describe("matchAttestationSigner", () => {
        for (const constraint of Object.keys(
            constraintBreaks,
        ) as (keyof typeof constraintBreaks)[]) {
            it(`rejects a path whose intermediate certificate breaks a constraint: ${constraint}`, async () => {
                const root = await chainCa("CN=Wallet Provider CA");
                const { x5c } = await constraintBreakingChain(root, constraint);

                const rejected = service.matchAttestationSigner(
                    x5c,
                    listed(root.cert),
                );
                await expect(rejected).rejects.toBeInstanceOf(
                    AttestationCertificatePathConstraintViolation,
                );
                await expect(rejected).rejects.toThrow(
                    `Intermediate certificate breaks a certificate path constraint: ${constraintBreaks[constraint]}`,
                );
            });

            it(`checks the constraints also when validity periods are ignored: ${constraint}`, async () => {
                const root = await chainCa("CN=Wallet Provider CA");
                const { x5c } = await constraintBreakingChain(root, constraint);

                await expect(
                    service.matchAttestationSigner(x5c, listed(root.cert), {
                        ignoreValidityPeriods: true,
                    }),
                ).rejects.toThrow(constraintBreaks[constraint]);
            });
        }

        it("does not name a subject in the message, which reaches the wallet", async () => {
            const root = await chainCa("CN=Wallet Provider CA");
            const { x5c } = await constraintBreakingChain(root, "not a CA");

            const error = await service
                .matchAttestationSigner(x5c, listed(root.cert))
                .catch((e: unknown) => e);
            expect(isAttestationChainRejection(error)).toBe(true);
            expect((error as Error).message).not.toContain("CN=");
        });

        it("accepts an intermediate CA within the pathLenConstraint of the listed CA", async () => {
            const root = await caWithPathLength("CN=Wallet Provider CA", 1);
            const { x5c } = await chainBelow(root, 2);

            await expect(
                service.matchAttestationSigner(x5c, listed(root.cert)),
            ).resolves.toMatchObject({ matchMode: "ca" });
        });

        it("rejects an intermediate CA below a listed CA whose pathLenConstraint is 0", async () => {
            const root = await caWithPathLength("CN=Wallet Provider CA", 0);
            const { x5c } = await chainBelow(root, 2);

            await expect(
                service.matchAttestationSigner(x5c, listed(root.cert)),
            ).rejects.toThrow(
                "Trust list certificate breaks a certificate path constraint: pathLenConstraint 0",
            );
        });

        it("does not check the issuer of a pinned signing certificate", async () => {
            const root = await chainCa("CN=Wallet Provider CA");
            const { chain, x5c } = await constraintBreakingChain(
                root,
                "not a CA",
            );

            await expect(
                service.matchAttestationSigner(x5c, listed(chain[0])),
            ).resolves.toMatchObject({ matchMode: "leaf-pinned" });
        });

        it("rejects a pinned signing certificate with an unprocessed critical extension", async () => {
            const keys = (await crypto.subtle.generateKey(algorithm, true, [
                "sign",
                "verify",
            ])) as CryptoKeyPair;
            const pinned = await x509.X509CertificateGenerator.createSelfSigned(
                {
                    serialNumber: "01",
                    name: "CN=Pinned Wallet Attestation Signer",
                    ...currentPeriod(),
                    keys,
                    signingAlgorithm: algorithm,
                    extensions: [
                        new x509.BasicConstraintsExtension(
                            false,
                            undefined,
                            true,
                        ),
                        // inhibitAnyPolicy, which EUDIPLO does not process
                        new x509.Extension(
                            "2.5.29.54",
                            true,
                            new Uint8Array([0x02, 0x01, 0x00]),
                        ),
                    ],
                },
            );

            await expect(
                service.matchAttestationSigner([der(pinned)], listed(pinned)),
            ).rejects.toThrow(
                "Signing certificate breaks a certificate path constraint: unsupported critical extension 2.5.29.54",
            );
        });
    });

    describe("matchAttestationStatusListSigner", () => {
        async function providerWithRevocationCa(
            revocationCa: x509.X509Certificate,
        ) {
            const attestationCa = await chainCa("CN=Wallet Provider CA");
            const entities = [
                entity("provider", [
                    [
                        ServiceTypeIdentifiers.WalletSolutionIssuance,
                        der(attestationCa.cert),
                    ],
                    [
                        ServiceTypeIdentifiers.WalletSolutionRevocation,
                        der(revocationCa),
                    ],
                ]),
            ];
            const matched = await service.pathMatchesTrustedEntities(
                [attestationCa.cert],
                entities,
                "leaf",
                walletAttestationSignerServiceTypes,
            );
            expect(matched).not.toBeNull();
            return { matched: matched!, entities };
        }

        for (const constraint of Object.keys(
            constraintBreaks,
        ) as (keyof typeof constraintBreaks)[]) {
            it(`rejects a status list path whose intermediate certificate breaks a constraint: ${constraint}`, async () => {
                const revocationCa = await chainCa("CN=Status List CA");
                const { x5c } = await constraintBreakingChain(
                    revocationCa,
                    constraint,
                );
                const { matched, entities } = await providerWithRevocationCa(
                    revocationCa.cert,
                );

                await expect(
                    service.matchAttestationStatusListSigner(
                        x5c,
                        matched,
                        entities,
                    ),
                ).rejects.toThrow(
                    `Intermediate certificate breaks a certificate path constraint: ${constraintBreaks[constraint]}`,
                );
            });
        }

        it("does not check the issuer of a pinned status list signer", async () => {
            const revocationCa = await chainCa("CN=Status List CA");
            const { chain, x5c } = await constraintBreakingChain(
                revocationCa,
                "not a CA",
            );
            const { matched, entities } = await providerWithRevocationCa(
                chain[0],
            );

            await expect(
                service.matchAttestationStatusListSigner(
                    x5c,
                    matched,
                    entities,
                ),
            ).resolves.toMatchObject({ matched: true });
        });

        it("accepts a status list path whose certificates keep the constraints", async () => {
            const revocationCa = await chainCa("CN=Status List CA");
            const { x5c } = await chainBelow(revocationCa, 2);
            const { matched, entities } = await providerWithRevocationCa(
                revocationCa.cert,
            );

            await expect(
                service.matchAttestationStatusListSigner(
                    x5c,
                    matched,
                    entities,
                ),
            ).resolves.toMatchObject({ matched: true });
        });
    });

    describe("trimming paths past a listed CA", () => {
        async function createThreeTierChain(
            options: {
                rootPeriod?: ValidityPeriod;
                rootPathLen?: number;
                intermediatePeriod?: ValidityPeriod;
                leafIsCa?: boolean;
            } = {},
        ) {
            const rootKeys = (await crypto.subtle.generateKey(algorithm, true, [
                "sign",
                "verify",
            ])) as CryptoKeyPair;
            const root = await x509.X509CertificateGenerator.createSelfSigned({
                serialNumber: "01",
                name: "CN=Unlisted Root CA",
                ...(options.rootPeriod ?? currentPeriod()),
                keys: rootKeys,
                signingAlgorithm: algorithm,
                extensions: [
                    new x509.BasicConstraintsExtension(
                        true,
                        options.rootPathLen,
                        true,
                    ),
                ],
            });
            const interKeys = (await crypto.subtle.generateKey(
                algorithm,
                true,
                ["sign", "verify"],
            )) as CryptoKeyPair;
            const intermediate = await x509.X509CertificateGenerator.create({
                serialNumber: "02",
                subject: "CN=Listed Intermediate CA",
                issuer: root.subject,
                ...(options.intermediatePeriod ?? currentPeriod()),
                publicKey: interKeys.publicKey,
                signingKey: rootKeys.privateKey,
                signingAlgorithm: algorithm,
                extensions: [
                    new x509.BasicConstraintsExtension(true, undefined, true),
                ],
            });
            const leafKeys = (await crypto.subtle.generateKey(algorithm, true, [
                "sign",
                "verify",
            ])) as CryptoKeyPair;
            const leaf = await x509.X509CertificateGenerator.create({
                serialNumber: "03",
                subject: "CN=Attestation Signer",
                issuer: intermediate.subject,
                ...currentPeriod(),
                publicKey: leafKeys.publicKey,
                signingKey: interKeys.privateKey,
                signingAlgorithm: algorithm,
                extensions: [
                    new x509.BasicConstraintsExtension(
                        options.leafIsCa ?? false,
                        undefined,
                        true,
                    ),
                ],
            });
            return {
                root,
                intermediate,
                leaf,
                x5c: [der(leaf), der(intermediate), der(root)],
            };
        }

        it("matches a listed intermediate CA when x5c continues past it to an unlisted root", async () => {
            const { intermediate, x5c } = await createThreeTierChain();
            const entities = [
                entity("provider", [
                    [
                        ServiceTypeIdentifiers.WalletSolutionIssuance,
                        der(intermediate),
                    ],
                ]),
            ];

            const matched = await service.matchAttestationSigner(x5c, entities);
            expect(matched?.matchMode).toBe("ca");
            expect(matched?.entity.entityId).toBe("provider");
            expect(matched?.issuanceCert.equal(intermediate)).toBe(true);
        });

        it("ignores an expired unlisted root above the listed intermediate CA", async () => {
            const { intermediate, x5c } = await createThreeTierChain({
                rootPeriod: periodsOutside.expired(),
            });
            const entities = [
                entity("provider", [
                    [
                        ServiceTypeIdentifiers.WalletSolutionIssuance,
                        der(intermediate),
                    ],
                ]),
            ];

            const matched = await service.matchAttestationSigner(x5c, entities);
            expect(matched?.matchMode).toBe("ca");
            expect(matched?.issuanceCert.equal(intermediate)).toBe(true);
        });

        it("ignores pathLenConstraint: 0 on an unlisted root above the listed intermediate CA", async () => {
            const { intermediate, x5c } = await createThreeTierChain({
                rootPathLen: 0,
            });
            const entities = [
                entity("provider", [
                    [
                        ServiceTypeIdentifiers.WalletSolutionIssuance,
                        der(intermediate),
                    ],
                ]),
            ];

            const matched = await service.matchAttestationSigner(x5c, entities);
            expect(matched?.matchMode).toBe("ca");
            expect(matched?.issuanceCert.equal(intermediate)).toBe(true);
        });

        it("ends the path at the topmost listed CA when intermediate and root are listed by different entities", async () => {
            const { root, intermediate, x5c } = await createThreeTierChain();
            const entities = [
                entity("intermediate-entity", [
                    [
                        ServiceTypeIdentifiers.WalletSolutionIssuance,
                        der(intermediate),
                    ],
                ]),
                entity("root-entity", [
                    [ServiceTypeIdentifiers.WalletSolutionIssuance, der(root)],
                ]),
            ];

            const matched = await service.matchAttestationSigner(x5c, entities);
            expect(matched?.matchMode).toBe("ca");
            expect(matched?.entity.entityId).toBe("root-entity");
            expect(matched?.issuanceCert.equal(root)).toBe(true);
        });

        it("does not end an attestation path at a CA listed only for revocation above the listed attestation CA", async () => {
            const { root, intermediate, x5c } = await createThreeTierChain();
            const entities = [
                entity("provider", [
                    [
                        ServiceTypeIdentifiers.WalletSolutionIssuance,
                        der(intermediate),
                    ],
                    [
                        ServiceTypeIdentifiers.WalletSolutionRevocation,
                        der(root),
                    ],
                ]),
            ];

            const matched = await service.matchAttestationSigner(x5c, entities);
            expect(matched?.matchMode).toBe("ca");
            expect(matched?.issuanceCert.equal(intermediate)).toBe(true);
        });

        for (const order of ["CA first", "pinned certificate first"] as const) {
            for (const listedBy of ["one provider", "two providers"] as const) {
                it(`matches the pinned signing certificate, not the expired CA above it that is listed as well (${order}, ${listedBy})`, async () => {
                    const { intermediate, leaf, x5c } =
                        await createThreeTierChain({
                            intermediatePeriod: periodsOutside.expired(),
                        });
                    const ca: [string, string] = [
                        ServiceTypeIdentifiers.WalletSolutionIssuance,
                        der(intermediate),
                    ];
                    const pin: [string, string] = [
                        ServiceTypeIdentifiers.WalletSolutionIssuance,
                        der(leaf),
                    ];
                    const inOrder = <T>(caItem: T, pinItem: T): T[] =>
                        order === "CA first"
                            ? [caItem, pinItem]
                            : [pinItem, caItem];
                    const entities =
                        listedBy === "one provider"
                            ? [entity("pin-provider", inOrder(ca, pin))]
                            : inOrder(
                                  entity("ca-provider", [ca]),
                                  entity("pin-provider", [pin]),
                              );

                    const matched = await service.matchAttestationSigner(
                        x5c,
                        entities,
                    );

                    expect(matched?.matchMode).toBe("leaf-pinned");
                    expect(matched?.entity.entityId).toBe("pin-provider");
                    expect(matched?.issuanceCert.equal(leaf)).toBe(true);
                });
            }
        }

        for (const [first, matchMode] of [
            ["ca-provider", "ca"],
            ["pin-provider", "leaf-pinned"],
        ] as const) {
            it(`matches the certificate the list names first when the path ends at the listed CA (${first} first)`, async () => {
                const { intermediate, leaf } = await createThreeTierChain();
                const providers = [
                    entity("ca-provider", [
                        [
                            ServiceTypeIdentifiers.WalletSolutionIssuance,
                            der(intermediate),
                        ],
                    ]),
                    entity("pin-provider", [
                        [
                            ServiceTypeIdentifiers.WalletSolutionIssuance,
                            der(leaf),
                        ],
                    ]),
                ];

                const matched = await service.matchAttestationSigner(
                    [der(leaf), der(intermediate)],
                    first === "ca-provider"
                        ? providers
                        : [...providers].reverse(),
                );

                expect(matched?.matchMode).toBe(matchMode);
                expect(matched?.entity.entityId).toBe(first);
            });
        }

        for (const pinListed of [false, true]) {
            it(`is not affected by a certificate of a provider listed after the CA that does not parse (pinned signing certificate ${pinListed ? "listed" : "not listed"})`, async () => {
                const { intermediate, leaf, x5c } =
                    await createThreeTierChain();
                const provider = (id: string, certValue: string) =>
                    entity(id, [
                        [
                            ServiceTypeIdentifiers.WalletSolutionIssuance,
                            certValue,
                        ],
                    ]);
                const entities = [
                    provider("ca-provider", der(intermediate)),
                    provider("broken-provider", "AAAA"),
                    ...(pinListed ? [provider("pin-provider", der(leaf))] : []),
                ];

                const matched = await service.matchAttestationSigner(
                    x5c,
                    entities,
                );

                expect(matched?.entity.entityId).toBe(
                    pinListed ? "pin-provider" : "ca-provider",
                );
            });
        }

        it("does not treat a listed CA that signs the attestation itself as a pin", async () => {
            const { intermediate, leaf, x5c } = await createThreeTierChain({
                leafIsCa: true,
            });

            const matched = await service.matchAttestationSigner(x5c, [
                entity("leaf-provider", [
                    [ServiceTypeIdentifiers.WalletSolutionIssuance, der(leaf)],
                ]),
                entity("ca-provider", [
                    [
                        ServiceTypeIdentifiers.WalletSolutionIssuance,
                        der(intermediate),
                    ],
                ]),
            ]);

            expect(matched?.matchMode).toBe("ca");
            expect(matched?.entity.entityId).toBe("ca-provider");
        });

        it("names every provider that pins the signing certificate when the path goes past the listed CA", async () => {
            const { intermediate, leaf, x5c } = await createThreeTierChain();
            const pin: [string, string] = [
                ServiceTypeIdentifiers.WalletSolution,
                der(leaf),
            ];

            const matched = await service.matchAttestationSigner(x5c, [
                entity("ca-provider", [
                    [
                        ServiceTypeIdentifiers.WalletSolutionIssuance,
                        der(intermediate),
                    ],
                ]),
                entity("pin-provider", [pin]),
                entity("second-pin-provider", [pin]),
            ]);

            expect(matched?.matchMode).toBe("leaf-pinned");
            expect(matched?.entity.entityId).toBe("pin-provider");
            expect(
                matched?.alsoListedBy?.map(({ entityId }) => entityId),
            ).toEqual(["second-pin-provider"]);
        });

        it("matches the pinned signing certificate when the path goes past the listed CA through a listed revocation CA that x5c does not carry", async () => {
            const { root, intermediate, leaf } = await createThreeTierChain();
            const entities = [
                entity("provider", [
                    [
                        ServiceTypeIdentifiers.WalletSolutionIssuance,
                        der(intermediate),
                    ],
                    [ServiceTypeIdentifiers.WalletSolutionIssuance, der(leaf)],
                    [
                        ServiceTypeIdentifiers.WalletSolutionRevocation,
                        der(root),
                    ],
                ]),
            ];

            const matched = await service.matchAttestationSigner(
                [der(leaf), der(intermediate)],
                entities,
            );

            expect(matched?.matchMode).toBe("leaf-pinned");
            expect(matched?.issuanceCert.equal(leaf)).toBe(true);
        });

        it("trims an attestation status list path at the topmost listed revocation CA", async () => {
            const { intermediate, x5c } = await createThreeTierChain();
            const attestationCa = await chainCa("CN=Wallet Provider CA");
            const entities = [
                entity("provider", [
                    [
                        ServiceTypeIdentifiers.WalletSolutionIssuance,
                        der(attestationCa.cert),
                    ],
                    [
                        ServiceTypeIdentifiers.WalletSolutionRevocation,
                        der(intermediate),
                    ],
                ]),
            ];
            const matched = await service.pathMatchesTrustedEntities(
                [attestationCa.cert],
                entities,
                "leaf",
                walletAttestationSignerServiceTypes,
            );
            expect(matched).not.toBeNull();

            const result = await service.matchAttestationStatusListSigner(
                x5c,
                matched!,
                entities,
            );
            expect(result.matched).toBe(true);
            expect(result.path.at(-1)?.equal(intermediate)).toBe(true);
        });

        it("still rejects an expired listed intermediate CA for attestations", async () => {
            const { intermediate, x5c } = await createThreeTierChain({
                intermediatePeriod: periodsOutside.expired(),
            });
            const entities = [
                entity("provider", [
                    [
                        ServiceTypeIdentifiers.WalletSolutionIssuance,
                        der(intermediate),
                    ],
                ]),
            ];

            await expect(
                service.matchAttestationSigner(x5c, entities),
            ).rejects.toThrow(/expired|not valid/i);
        });

        it("still rejects an expired listed intermediate CA for attestation status lists", async () => {
            const { intermediate, x5c } = await createThreeTierChain({
                intermediatePeriod: periodsOutside.expired(),
            });
            const attestationCa = await chainCa("CN=Wallet Provider CA");
            const entities = [
                entity("provider", [
                    [
                        ServiceTypeIdentifiers.WalletSolutionIssuance,
                        der(attestationCa.cert),
                    ],
                    [
                        ServiceTypeIdentifiers.WalletSolutionRevocation,
                        der(intermediate),
                    ],
                ]),
            ];
            const matched = await service.pathMatchesTrustedEntities(
                [attestationCa.cert],
                entities,
                "leaf",
                walletAttestationSignerServiceTypes,
            );
            expect(matched).not.toBeNull();

            await expect(
                service.matchAttestationStatusListSigner(
                    x5c,
                    matched!,
                    entities,
                ),
            ).rejects.toThrow(/expired|not valid/i);
        });
    });
});
