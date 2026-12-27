import { webcrypto } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Logger } from "@nestjs/common";
import { AsnConvert } from "@peculiar/asn1-schema";
import {
    AttributeTypeAndValue,
    AttributeValue,
    DistributionPoint,
    DistributionPointName,
    GeneralName,
    IssuingDistributionPoint,
    Reason,
    ReasonFlags,
    RelativeDistinguishedName,
} from "@peculiar/asn1-x509";
import * as x509 from "@peculiar/x509";
import {
    afterAll,
    beforeAll,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from "vitest";
import { OutboundUrlPolicyService } from "../../../webhook/outbound-url-policy.service.js";
import {
    CRL_MAX_URLS_PER_CERTIFICATE,
    type CrlCacheLimits,
    CrlValidationService,
} from "./crl-validation.service.js";

const crypto = webcrypto as Crypto;
const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
const caName = "CN=issuer.example";

describe("CrlValidationService", () => {
    let server: Server;
    let port: number;
    /** CRL served per request path; unknown paths answer 404. */
    let crls: Record<string, ArrayBuffer>;
    let requests: string[];
    let caKeys: CryptoKeyPair;
    let caPem: string;

    const generateKeys = () =>
        crypto.subtle.generateKey(algorithm, true, [
            "sign",
            "verify",
        ]) as Promise<CryptoKeyPair>;

    /** CA certificate; `cRLSign` can be left out of its key usage. */
    async function caCertificate(
        keys: CryptoKeyPair,
        name: string,
        usages = x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign,
    ): Promise<string> {
        const cert = await x509.X509CertificateGenerator.createSelfSigned(
            {
                serialNumber: "01",
                name,
                notBefore: new Date(Date.now() - 60_000),
                notAfter: new Date(Date.now() + 3_600_000),
                keys,
                signingAlgorithm: algorithm,
                extensions: [
                    new x509.BasicConstraintsExtension(true, undefined, true),
                    new x509.KeyUsagesExtension(usages, true),
                ],
            },
            crypto,
        );
        return cert.toString("pem");
    }

    /** Leaf certificate with serial `0a` whose CRL distribution points are `crlUrl`. */
    async function leafWithCrl(
        crlUrl: string | string[],
        issuer: { name: string; keys: CryptoKeyPair } = {
            name: caName,
            keys: caKeys,
        },
    ): Promise<string> {
        const keys = await generateKeys();
        const cert = await x509.X509CertificateGenerator.create(
            {
                serialNumber: "0a",
                subject: "CN=leaf.example",
                issuer: issuer.name,
                notBefore: new Date(Date.now() - 60_000),
                notAfter: new Date(Date.now() + 3_600_000),
                publicKey: keys.publicKey,
                signingKey: issuer.keys.privateKey,
                signingAlgorithm: algorithm,
                extensions: [
                    new x509.CRLDistributionPointsExtension([crlUrl].flat()),
                ],
            },
            crypto,
        );
        return cert.toString("pem");
    }

    /**
     * CRL by `issuer`, signed with `signingKey`, that revokes `serials`
     * for `reason`, with `extensions` and `entryExtensions` on each of its
     * entries.
     */
    async function crl(
        signingKey: CryptoKey,
        {
            issuer = caName,
            serials = ["0a"],
            thisUpdate = new Date(),
            nextUpdate = new Date(Date.now() + 3_600_000),
            extensions = [],
            entryExtensions = [],
            reason = x509.X509CrlReason.keyCompromise,
        }: {
            issuer?: string;
            serials?: string[];
            thisUpdate?: Date;
            nextUpdate?: Date;
            extensions?: x509.Extension[];
            entryExtensions?: x509.Extension[];
            reason?: x509.X509CrlReason;
        } = {},
    ): Promise<ArrayBuffer> {
        return (
            await x509.X509CrlGenerator.create(
                {
                    issuer,
                    thisUpdate,
                    nextUpdate,
                    extensions,
                    entries: serials.map((serialNumber) => ({
                        serialNumber,
                        revocationDate: new Date(),
                        reason,
                        extensions: entryExtensions,
                    })),
                    signingAlgorithm: algorithm,
                    signingKey,
                },
                crypto,
            )
        ).rawData;
    }

    beforeAll(async () => {
        caKeys = await generateKeys();
        caPem = await caCertificate(caKeys, caName);
        server = createServer((request, response) => {
            requests.push(request.url ?? "");
            const body = crls[request.url ?? ""];
            if (!body) {
                response.statusCode = 404;
                response.end();
                return;
            }
            response.setHeader("content-type", "application/pkix-crl");
            response.end(Buffer.from(body));
        });
        await new Promise<void>((resolve) =>
            server.listen(0, "127.0.0.1", resolve),
        );
        port = (server.address() as AddressInfo).port;
    });

    afterAll(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    beforeEach(async () => {
        requests = [];
        crls = { "/ca.crl": await crl(caKeys.privateKey) };
    });

    const service = (
        config: Record<string, boolean | string> = {
            OUTBOUND_URL_ALLOW_PRIVATE_NETWORK: true,
        },
        limits?: Partial<CrlCacheLimits>,
    ) => {
        const configService = {
            get: vi.fn(
                (key: string, fallback?: unknown) => config[key] ?? fallback,
            ),
        } as never;
        return new CrlValidationService(
            new OutboundUrlPolicyService(configService),
            limits,
            [config.PUBLIC_URL, config.INTERNAL_URL].filter(
                (url): url is string => typeof url === "string",
            ),
        );
    };

    const allowPrivate = { OUTBOUND_URL_ALLOW_PRIVATE_NETWORK: true };

    /** Serves the CA's CRL at `/<name>.crl` for each name. */
    async function serveCrls(...names: string[]): Promise<void> {
        for (const name of names)
            crls[`/${name}.crl`] = await crl(caKeys.privateKey);
    }

    /** Checks a new leaf (so no cached result applies) against `/<name>.crl`. */
    async function check(crlService: CrlValidationService, name: string) {
        return crlService.checkCertificateRevocation(
            await leafWithCrl(`http://localhost:${port}/${name}.crl`),
            [caPem],
        );
    }

    describe("EUDIPLO's own origins", () => {
        it("fetches a CRL on a private address only when it is EUDIPLO's PUBLIC_URL or INTERNAL_URL", async () => {
            // A CRL that does not list the leaf.
            crls["/own.crl"] = await crl(caKeys.privateKey, { serials: [] });

            const blocked = await check(service({}), "own");
            expect(blocked.error).toBeDefined();
            expect(requests).toEqual([]);

            for (const key of ["PUBLIC_URL", "INTERNAL_URL"]) {
                const result = await check(
                    service({ [key]: `http://localhost:${port}` }),
                    "own",
                );
                expect(result).toMatchObject({ isValid: true });
                expect(result.error).toBeUndefined();
            }
            expect(requests).toEqual(["/own.crl", "/own.crl"]);
        });
    });

    it("skips TLS verification only for CRLs on EUDIPLO's own origins outside production", async () => {
        const getFollowingRedirects = vi.fn(async () => ({
            status: 404,
            headers: {},
            body: Buffer.alloc(0),
        }));
        const crlService = new CrlValidationService(
            { getFollowingRedirects } as never,
            undefined,
            ["https://own.example"],
        );
        const optionsFor = async (url: string) => {
            getFollowingRedirects.mockClear();
            await crlService.checkCertificateRevocation(
                await leafWithCrl(url),
                [caPem],
            );
            return (
                getFollowingRedirects.mock.calls[0] as unknown as [
                    string,
                    { rejectUnauthorized?: boolean },
                ]
            )[1];
        };

        expect(
            (await optionsFor("https://own.example/own.crl"))
                .rejectUnauthorized,
        ).toBe(false);
        expect(
            (await optionsFor("https://other.example/other.crl"))
                .rejectUnauthorized,
        ).toBe(true);

        vi.stubEnv("NODE_ENV", "production");
        try {
            expect(
                (await optionsFor("https://own.example/prod.crl"))
                    .rejectUnauthorized,
            ).toBe(true);
        } finally {
            vi.unstubAllEnvs();
        }
    });

    describe("freshness", () => {
        it("does not count a CRL whose nextUpdate has passed as good", async () => {
            crls["/old.crl"] = await crl(caKeys.privateKey, {
                serials: [],
                thisUpdate: new Date(Date.now() - 7_200_000),
                nextUpdate: new Date(Date.now() - 3_600_000),
            });
            const crlService = service(allowPrivate);

            const result = await check(crlService, "old");

            expect(result.isValid).toBe(false);
            expect(result.revokedAt).toBeUndefined();
            expect(result.error).toContain(
                "Failed to validate against any CRL",
            );
            expect(crlService.getCacheStats().size).toBe(0);
        });

        it("counts a revocation also from a CRL whose nextUpdate has passed", async () => {
            crls["/old.crl"] = await crl(caKeys.privateKey, {
                thisUpdate: new Date(Date.now() - 7_200_000),
                nextUpdate: new Date(Date.now() - 3_600_000),
            });

            const result = await check(service(allowPrivate), "old");

            expect(result.revokedAt).toBeInstanceOf(Date);
        });

        it("does not count a CRL issued before one already seen at the URL as good", async () => {
            const crlService = service(allowPrivate, { maxCrls: 1 });
            await serveCrls("a");
            await check(crlService, "a");
            // Pushed out of the cache by another URL.
            await serveCrls("b");
            await check(crlService, "b");
            crls["/a.crl"] = await crl(caKeys.privateKey, {
                serials: [],
                thisUpdate: new Date(Date.now() - 600_000),
            });

            const replayed = await check(crlService, "a");

            expect(replayed.isValid).toBe(false);
            expect(replayed.revokedAt).toBeUndefined();
            expect(replayed.error).toContain(
                "Failed to validate against any CRL",
            );
        });
    });

    describe("CRLs with an issuing distribution point", () => {
        /** Critical issuingDistributionPoint extension with `params`. */
        const idp = (
            params: Partial<IssuingDistributionPoint> & { uri?: string },
        ) => {
            const { uri, ...rest } = params;
            return new x509.Extension(
                "2.5.29.28",
                true,
                AsnConvert.serialize(
                    new IssuingDistributionPoint({
                        ...(uri && {
                            distributionPoint: new DistributionPointName({
                                fullName: [
                                    new GeneralName({
                                        uniformResourceIdentifier: uri,
                                    }),
                                ],
                            }),
                        }),
                        ...rest,
                    }),
                ),
            );
        };
        const url = (name: string) => `http://localhost:${port}/${name}.crl`;

        /** Intermediate CA certificate with serial `0a` and a CRL distribution point `crlUrl`. */
        async function caWithCrl(crlUrl: string): Promise<string> {
            const keys = await generateKeys();
            const cert = await x509.X509CertificateGenerator.create(
                {
                    serialNumber: "0a",
                    subject: "CN=intermediate.example",
                    issuer: caName,
                    notBefore: new Date(Date.now() - 60_000),
                    notAfter: new Date(Date.now() + 3_600_000),
                    publicKey: keys.publicKey,
                    signingKey: caKeys.privateKey,
                    signingAlgorithm: algorithm,
                    extensions: [
                        new x509.BasicConstraintsExtension(
                            true,
                            undefined,
                            true,
                        ),
                        new x509.CRLDistributionPointsExtension([crlUrl]),
                    ],
                },
                crypto,
            );
            return cert.toString("pem");
        }

        it("counts a CRL for the leaf's distribution point and end-entity certificates", async () => {
            crls["/scoped.crl"] = await crl(caKeys.privateKey, {
                serials: ["0b"],
                extensions: [
                    idp({ uri: url("scoped"), onlyContainsUserCerts: true }),
                ],
            });

            const result = await check(service(allowPrivate), "scoped");

            expect(result).toMatchObject({ isValid: true });
        });

        it("finds a revoked leaf in such a CRL", async () => {
            crls["/scoped.crl"] = await crl(caKeys.privateKey, {
                extensions: [
                    idp({ uri: url("scoped"), onlyContainsUserCerts: true }),
                ],
            });

            const result = await check(service(allowPrivate), "scoped");

            expect(result.isValid).toBe(false);
            expect(result.revokedAt).toBeInstanceOf(Date);
        });

        it("counts a CRL for the CA certificate's distribution point and CA certificates", async () => {
            crls["/ca-only.crl"] = await crl(caKeys.privateKey, {
                extensions: [
                    idp({ uri: url("ca-only"), onlyContainsCACerts: true }),
                ],
            });

            const result = await service(
                allowPrivate,
            ).checkCertificateRevocation(await caWithCrl(url("ca-only")), [
                caPem,
            ]);

            expect(result.revokedAt).toBeInstanceOf(Date);
        });

        it.each([
            [
                "another distribution point",
                () => idp({ uri: "http://other.example/ca.crl" }),
            ],
            [
                "CA certificates only",
                () => idp({ uri: url("out"), onlyContainsCACerts: true }),
            ],
            [
                "attribute certificates only",
                () =>
                    idp({ uri: url("out"), onlyContainsAttributeCerts: true }),
            ],
            [
                "some reasons only",
                () =>
                    idp({
                        uri: url("out"),
                        onlySomeReasons: new Reason(ReasonFlags.keyCompromise),
                    }),
            ],
            [
                "an indirect CRL",
                () => idp({ uri: url("out"), indirectCRL: true }),
            ],
        ])(
            "does not count a CRL for %s for the leaf, even one listing it",
            async (_, extension) => {
                crls["/out.crl"] = await crl(caKeys.privateKey, {
                    extensions: [extension()],
                });

                const result = await check(service(allowPrivate), "out");

                expect(result.isValid).toBe(false);
                expect(result.revokedAt).toBeUndefined();
                expect(result.error).toContain(
                    "Failed to validate against any CRL",
                );
            },
        );

        it("compares the scheme and host of the distribution point ignoring case", async () => {
            crls["/case.crl"] = await crl(caKeys.privateKey, {
                extensions: [idp({ uri: `HTTP://LOCALHOST:${port}/case.crl` })],
            });

            const result = await check(service(allowPrivate), "case");

            expect(result.revokedAt).toBeInstanceOf(Date);
        });

        it.each([
            [
                "an issuing distribution point that cannot be parsed",
                () =>
                    new x509.Extension(
                        "2.5.29.28",
                        true,
                        new Uint8Array([0x30, 0x03, 0x81, 0x01]),
                    ),
                "that cannot be parsed",
            ],
            [
                "a distribution point named relative to the CRL issuer",
                () =>
                    idp({
                        distributionPoint: new DistributionPointName({
                            nameRelativeToCRLIssuer:
                                new RelativeDistinguishedName([
                                    new AttributeTypeAndValue({
                                        type: "2.5.4.3",
                                        value: new AttributeValue({
                                            utf8String: "crl",
                                        }),
                                    }),
                                ]),
                        }),
                    }),
                "named relative to the CRL issuer",
            ],
            [
                "a distribution point without a URI",
                () =>
                    idp({
                        distributionPoint: new DistributionPointName({
                            fullName: [
                                new GeneralName({
                                    dNSName: "crl.example",
                                }),
                            ],
                        }),
                    }),
                "is for the distribution point (no URI), not for",
            ],
            [
                "an issuing distribution point that names no distribution point",
                () => idp({ onlyContainsUserCerts: true }),
                "is for the distribution point (no URI), not for",
            ],
            [
                "a distribution point that is not the URL it was fetched from",
                () => idp({ uri: "http://other.example/ca.crl" }),
                "is for the distribution point http://other.example/ca.crl, not for",
            ],
        ])(
            "neither counts nor caches a CRL with %s",
            async (_, extension, reason) => {
                crls["/bad.crl"] = await crl(caKeys.privateKey, {
                    extensions: [extension()],
                });
                const crlService = service(allowPrivate);
                const warn = vi.spyOn(Logger.prototype, "warn");

                const result = await check(crlService, "bad");

                expect(result.isValid).toBe(false);
                expect(result.revokedAt).toBeUndefined();
                expect(crlService.getCacheStats().size).toBe(0);
                expect(warn).toHaveBeenCalledWith(
                    expect.stringContaining(reason),
                );
                warn.mockRestore();
            },
        );

        it("does not count a CRL for another of the certificate's distribution points served at the first", async () => {
            crls["/first.crl"] = await crl(caKeys.privateKey, {
                extensions: [idp({ uri: url("second") })],
            });
            const crlService = service(allowPrivate);

            const result = await crlService.checkCertificateRevocation(
                await leafWithCrl([url("first"), url("second")]),
                [caPem],
            );

            expect(result.revokedAt).toBeUndefined();
            expect(crlService.getCacheStats().size).toBe(0);
        });

        it("compares the path of the distribution point exactly", async () => {
            crls["/path.crl"] = await crl(caKeys.privateKey, {
                extensions: [idp({ uri: url("PATH") })],
            });

            const result = await check(service(allowPrivate), "path");

            expect(result.revokedAt).toBeUndefined();
            expect(result.error).toContain(
                "Failed to validate against any CRL",
            );
        });

        it("does not let a CRL for another scope displace the one covering the certificate", async () => {
            const crlService = service(allowPrivate);
            // A CA-signed CRL for CA certificates, newer than the CRL that
            // covers the leaf, served at the leaf's URL.
            crls["/swap.crl"] = await crl(caKeys.privateKey, {
                thisUpdate: new Date(Date.now() + 60_000),
                extensions: [
                    idp({ uri: url("swap"), onlyContainsCACerts: true }),
                ],
            });
            const swapped = await check(crlService, "swap");
            expect(swapped.revokedAt).toBeUndefined();
            expect(crlService.getCacheStats().size).toBe(0);

            // Lists nothing, so it counts only if the CRL for CA
            // certificates did not move the URL's newest thisUpdate.
            crls["/swap.crl"] = await crl(caKeys.privateKey, {
                serials: [],
                extensions: [
                    idp({ uri: url("swap"), onlyContainsUserCerts: true }),
                ],
            });
            const result = await check(crlService, "swap");

            expect(result).toMatchObject({ isValid: true });
        });

        it("does not count a cached end-entity CRL for a CA certificate naming the same URL", async () => {
            crls["/shared.crl"] = await crl(caKeys.privateKey, {
                serials: ["0b"],
                extensions: [
                    idp({ uri: url("shared"), onlyContainsUserCerts: true }),
                ],
            });
            const crlService = service(allowPrivate);
            expect(await check(crlService, "shared")).toMatchObject({
                isValid: true,
            });
            expect(crlService.getCacheStats().size).toBe(1);

            const result = await crlService.checkCertificateRevocation(
                await caWithCrl(url("shared")),
                [caPem],
            );

            expect(result.isValid).toBe(false);
            expect(result.revokedAt).toBeUndefined();
            expect(requests.filter((r) => r === "/shared.crl")).toHaveLength(1);
        });
    });

    describe("CRLs that are not complete", () => {
        /** DER INTEGER 1, a CRL number. */
        const crlNumberOne = new Uint8Array([0x02, 0x01, 0x01]);

        /**
         * Serves at `/<name>.crl` a CRL with `options` that does not list
         * the checked leaf, and checks the leaf against it.
         */
        async function checkAgainst(
            name: string,
            options: Parameters<typeof crl>[1],
        ) {
            crls[`/${name}.crl`] = await crl(caKeys.privateKey, {
                serials: ["0b"],
                ...options,
            });
            const crlService = service(allowPrivate);
            const result = await check(crlService, name);
            return { result, crlService };
        }

        it.each([
            [
                "a delta CRL",
                "delta",
                new x509.Extension("2.5.29.27", true, crlNumberOne),
            ],
            [
                "a CRL with an unknown critical extension",
                "critical",
                new x509.Extension(
                    "1.3.6.1.4.1.55555.1.2",
                    true,
                    new Uint8Array([0x05, 0x00]),
                ),
            ],
        ])(
            "does not count %s as showing the certificate unrevoked",
            async (_, name, extension) => {
                const { result, crlService } = await checkAgainst(name, {
                    extensions: [extension],
                });

                expect(result.isValid).toBe(false);
                expect(result.revokedAt).toBeUndefined();
                expect(result.error).toContain(
                    "Failed to validate against any CRL",
                );
                expect(crlService.getCacheStats().size).toBe(0);
            },
        );

        it("does not count a CRL with an unknown critical entry extension", async () => {
            const { result } = await checkAgainst("critical-entry", {
                entryExtensions: [
                    new x509.Extension(
                        "1.3.6.1.4.1.55555.1.3",
                        true,
                        new Uint8Array([0x05, 0x00]),
                    ),
                ],
            });

            expect(result.isValid).toBe(false);
            expect(result.revokedAt).toBeUndefined();
        });

        it("counts a CRL with a critical CRL number and authority key identifier", async () => {
            const { result } = await checkAgainst("critical-known", {
                extensions: [
                    new x509.Extension("2.5.29.20", true, crlNumberOne),
                    await x509.AuthorityKeyIdentifierExtension.create(
                        caKeys.publicKey,
                        true,
                        crypto,
                    ),
                ],
            });

            expect(result).toMatchObject({ isValid: true });
        });

        it("counts a CRL whose unknown extensions are not critical", async () => {
            const { result } = await checkAgainst("non-critical", {
                extensions: [
                    new x509.Extension("2.5.29.20", false, crlNumberOne),
                    new x509.Extension(
                        "1.3.6.1.4.1.55555.1.2",
                        false,
                        new Uint8Array([0x05, 0x00]),
                    ),
                ],
                entryExtensions: [
                    new x509.Extension(
                        "1.3.6.1.4.1.55555.1.3",
                        false,
                        new Uint8Array([0x05, 0x00]),
                    ),
                ],
            });

            expect(result).toMatchObject({ isValid: true });
        });
    });

    it("tries the next distribution point when one cannot be fetched", async () => {
        const cert = await leafWithCrl([
            `http://localhost:${port}/missing.crl`,
            `http://localhost:${port}/ca.crl`,
        ]);

        const result = await service().checkCertificateRevocation(cert, [
            caPem,
        ]);

        expect(result.revokedAt).toBeInstanceOf(Date);
        expect(requests).toEqual(["/missing.crl", "/ca.crl"]);
    });

    it(`tries at most ${CRL_MAX_URLS_PER_CERTIFICATE} distribution points of a certificate`, async () => {
        const names = ["a", "b", "c", "d"];
        const cert = await leafWithCrl(
            names.map((name) => `http://localhost:${port}/${name}.crl`),
        );

        const result = await service().checkCertificateRevocation(cert, [
            caPem,
        ]);

        expect(result.isValid).toBe(false);
        expect(result.revokedAt).toBeUndefined();
        expect(requests).toEqual(["/a.crl", "/b.crl", "/c.crl"]);
    });

    describe("remembered CRL issue times", () => {
        it("keeps at most maxSeenCrls URLs, so replay protection ends at that bound", async () => {
            const crlService = service(allowPrivate, {
                maxCrls: 1,
                maxSeenCrls: 1,
            });
            await serveCrls("a");
            await check(crlService, "a");
            await serveCrls("b");
            await check(crlService, "b");
            crls["/a.crl"] = await crl(caKeys.privateKey, {
                serials: [],
                thisUpdate: new Date(Date.now() - 600_000),
            });

            // "a" was pushed out by "b": its older CRL counts again.
            const older = await check(crlService, "a");

            expect(older.isValid).toBe(true);
        });
    });

    describe("cache bounds", () => {
        it("keeps at most maxCrls CRLs, dropping the least recently used", async () => {
            await serveCrls("a", "b", "c");
            const crlService = service(allowPrivate, { maxCrls: 2 });

            await check(crlService, "a");
            await check(crlService, "b");
            await check(crlService, "a");
            await check(crlService, "c");

            expect(crlService.getCacheStats().urls).toEqual([
                `http://localhost:${port}/a.crl`,
                `http://localhost:${port}/c.crl`,
            ]);
            requests = [];
            await check(crlService, "b");
            expect(requests).toEqual(["/b.crl"]);
        });

        it("keeps the encoded CRLs within maxCrlBytes", async () => {
            await serveCrls("a", "b");
            const size = crls["/a.crl"].byteLength;
            const crlService = service(allowPrivate, {
                maxCrlBytes: size + crls["/b.crl"].byteLength - 1,
            });

            await check(crlService, "a");
            await check(crlService, "b");

            const stats = crlService.getCacheStats();
            expect(stats.urls).toEqual([`http://localhost:${port}/b.crl`]);
            expect(stats.bytes).toBe(crls["/b.crl"].byteLength);
        });

        it("does not keep a CRL larger than maxCrlBytes", async () => {
            await serveCrls("a");
            const crlService = service(allowPrivate, { maxCrlBytes: 10 });

            const result = await check(crlService, "a");

            expect(result.revokedAt).toBeInstanceOf(Date);
            expect(crlService.getCacheStats()).toMatchObject({
                size: 0,
                bytes: 0,
            });
        });

        it("fetches a CRL again after maxCrlAgeMs although its nextUpdate is later", async () => {
            await serveCrls("a");
            const crlService = service(allowPrivate, { maxCrlAgeMs: 0 });

            await check(crlService, "a");
            await check(crlService, "a");

            expect(requests).toEqual(["/a.crl", "/a.crl"]);
            expect(crlService.getCacheStats().size).toBe(1);
        });

        it("shares one download between concurrent checks of the same URL", async () => {
            await serveCrls("a");
            const crlService = service(allowPrivate);
            const leaves = await Promise.all([
                leafWithCrl(`http://localhost:${port}/a.crl`),
                leafWithCrl(`http://localhost:${port}/a.crl`),
                leafWithCrl(`http://localhost:${port}/a.crl`),
            ]);

            const results = await Promise.all(
                leaves.map((leaf) =>
                    crlService.checkCertificateRevocation(leaf, [caPem]),
                ),
            );

            expect(results.every((result) => result.revokedAt)).toBe(true);
            expect(requests).toEqual(["/a.crl"]);
        });

        it("drops an expired CRL that cannot be fetched again", async () => {
            await serveCrls("a");
            const crlService = service(allowPrivate, { maxCrlAgeMs: 0 });
            await check(crlService, "a");
            delete crls["/a.crl"];

            const result = await check(crlService, "a");

            expect(result.revokedAt).toBeUndefined();
            expect(crlService.getCacheStats()).toMatchObject({
                size: 0,
                bytes: 0,
            });
        });

        it("fetches again after a shared download failed", async () => {
            const crlService = service(allowPrivate);
            // Built first, so both checks reach the download together.
            const leaves = await Promise.all([
                leafWithCrl(`http://localhost:${port}/late.crl`),
                leafWithCrl(`http://localhost:${port}/late.crl`),
            ]);
            const failed = await Promise.all(
                leaves.map((leaf) =>
                    crlService.checkCertificateRevocation(leaf, [caPem]),
                ),
            );
            await serveCrls("late");

            const result = await check(crlService, "late");

            expect(failed.every((r) => r.revokedAt === undefined)).toBe(true);
            expect(result.revokedAt).toBeInstanceOf(Date);
            expect(requests).toEqual(["/late.crl", "/late.crl"]);
        });

        it("deletes an expired validation result and checks again", async () => {
            await serveCrls("a");
            const crlService = service(allowPrivate);
            const leaf = await leafWithCrl(`http://localhost:${port}/a.crl`);
            const start = Date.now();
            const clock = vi.spyOn(Date, "now").mockReturnValue(start);
            try {
                await crlService.checkCertificateRevocation(leaf, [caPem]);
                clock.mockReturnValue(start + 31_000);

                const again = await crlService.checkCertificateRevocation(
                    leaf,
                    [caPem],
                );

                expect(again.fromCache).toBe(true); // the CRL, not the result
                expect(again.revokedAt).toBeInstanceOf(Date);
                expect(crlService.getCacheStats().results).toBe(1);
            } finally {
                clock.mockRestore();
            }
        });

        it("accepts a certificate again once a newer CRL no longer holds it", async () => {
            crls["/hold.crl"] = await crl(caKeys.privateKey, {
                reason: x509.X509CrlReason.certificateHold,
            });
            const crlService = service(allowPrivate, { maxCrlAgeMs: 0 });
            const leaf = await leafWithCrl(`http://localhost:${port}/hold.crl`);
            const start = Date.now();
            const clock = vi.spyOn(Date, "now").mockReturnValue(start);
            try {
                const held = await crlService.checkCertificateRevocation(leaf, [
                    caPem,
                ]);
                crls["/hold.crl"] = await crl(caKeys.privateKey, {
                    serials: [],
                    thisUpdate: new Date(start + 1_000),
                });

                // Within the result cache's 30 s, the hold still applies.
                clock.mockReturnValue(start + 2_000);
                const cached = await crlService.checkCertificateRevocation(
                    leaf,
                    [caPem],
                );
                clock.mockReturnValue(start + 31_000);
                const lifted = await crlService.checkCertificateRevocation(
                    leaf,
                    [caPem],
                );

                expect(held).toMatchObject({
                    isValid: false,
                    reason: "certificateHold",
                });
                expect(cached.revokedAt).toBeInstanceOf(Date);
                expect(cached.fromCache).toBe(true);
                expect(lifted.isValid).toBe(true);
                expect(lifted.revokedAt).toBeUndefined();
            } finally {
                clock.mockRestore();
            }
        });

        it("does not reuse a result for a check with another certificate of the issuer", async () => {
            await serveCrls("copies");
            const crlService = service(allowPrivate);
            const leaf = await leafWithCrl(
                `http://localhost:${port}/copies.crl`,
            );
            const withoutCrlSign = await caCertificate(
                caKeys,
                caName,
                x509.KeyUsageFlags.keyCertSign,
            );
            const checkWith = (issuer: string) =>
                crlService.checkCertificateRevocation(leaf, [issuer]);

            const inconclusive = await checkWith(withoutCrlSign);
            const revoked = await checkWith(caPem);
            const again = await checkWith(caPem);

            expect(inconclusive.isValid).toBe(false);
            expect(inconclusive.revokedAt).toBeUndefined();
            expect(revoked.revokedAt).toBeInstanceOf(Date);
            expect(again).toMatchObject({ fromCache: true });
            expect(again.revokedAt).toBeInstanceOf(Date);
        });

        it("keeps at most maxResults validation results", async () => {
            await serveCrls("a");
            const crlService = service(allowPrivate, { maxResults: 2 });

            const leaves = await Promise.all(
                ["first", "second", "third"].map(() =>
                    leafWithCrl(`http://localhost:${port}/a.crl`),
                ),
            );
            const [first, second, third] = leaves;
            await crlService.checkCertificateRevocation(first, [caPem]);
            await crlService.checkCertificateRevocation(second, [caPem]);
            // A hit makes the first result the most recently used.
            await crlService.checkCertificateRevocation(first, [caPem]);
            await crlService.checkCertificateRevocation(third, [caPem]);

            expect(crlService.getCacheStats().results).toBe(2);
            const firstAgain = await crlService.checkCertificateRevocation(
                first,
                [caPem],
            );
            expect(firstAgain.fromCache).toBe(true);
            expect(firstAgain.isValid).toBe(false);
        });
    });

    it("fetches an HTTP distribution point without OUTBOUND_URL_ALLOW_HTTP", async () => {
        const cert = await leafWithCrl(`http://localhost:${port}/ca.crl`);

        const result = await service({
            OUTBOUND_URL_ALLOW_HTTP: false,
            OUTBOUND_URL_ALLOW_PRIVATE_NETWORK: true,
        }).checkCertificateRevocation(cert, [caPem]);

        expect(result).toMatchObject({
            isValid: false,
            reason: "keyCompromise",
        });
        expect(result.revokedAt).toBeInstanceOf(Date);
        expect(requests).toEqual(["/ca.crl"]);
    });

    it("reports a certificate on hold as revoked, naming the reason", async () => {
        crls["/ca.crl"] = await crl(caKeys.privateKey, {
            reason: x509.X509CrlReason.certificateHold,
        });
        const cert = await leafWithCrl(`http://localhost:${port}/ca.crl`);

        const result = await service().checkCertificateRevocation(cert, [
            caPem,
        ]);

        expect(result).toMatchObject({
            isValid: false,
            reason: "certificateHold",
        });
        expect(result.revokedAt).toBeInstanceOf(Date);
    });

    it("does not fetch a distribution point on a private address", async () => {
        const cert = await leafWithCrl(`http://127.0.0.1:${port}/ca.crl`);

        const result = await service({}).checkCertificateRevocation(cert, [
            caPem,
        ]);

        expect(result.revokedAt).toBeUndefined();
        expect(result.error).toContain("Failed to validate against any CRL");
        expect(requests).toEqual([]);
    });

    it("does not count a CRL signed by another key as revocation", async () => {
        crls["/forged.crl"] = await crl((await generateKeys()).privateKey);
        const cert = await leafWithCrl(`http://localhost:${port}/forged.crl`);

        const result = await service().checkCertificateRevocation(cert, [
            caPem,
        ]);

        expect(result.isValid).toBe(false);
        expect(result.revokedAt).toBeUndefined();
        expect(result.error).toContain("Failed to validate against any CRL");
        expect(requests).toEqual(["/forged.crl"]);
    });

    it("does not report a certificate as valid from a forged empty CRL", async () => {
        crls["/forged.crl"] = await crl((await generateKeys()).privateKey, {
            serials: [],
        });
        const cert = await leafWithCrl(`http://localhost:${port}/forged.crl`);

        const result = await service().checkCertificateRevocation(cert, [
            caPem,
        ]);

        expect(result.isValid).toBe(false);
        expect(result.error).toContain("Failed to validate against any CRL");
    });

    it("does not count a CRL that names another issuer", async () => {
        crls["/other.crl"] = await crl(caKeys.privateKey, {
            issuer: "CN=other.example",
        });
        const cert = await leafWithCrl(`http://localhost:${port}/other.crl`);

        const result = await service().checkCertificateRevocation(cert, [
            caPem,
        ]);

        expect(result.revokedAt).toBeUndefined();
        expect(result.error).toContain("Failed to validate against any CRL");
    });

    it("does not count a CRL from an issuer without the cRLSign key usage", async () => {
        const keys = await generateKeys();
        const name = "CN=no-crl-sign.example";
        const issuerPem = await caCertificate(
            keys,
            name,
            x509.KeyUsageFlags.keyCertSign,
        );
        crls["/no-crl-sign.crl"] = await crl(keys.privateKey, {
            issuer: name,
        });
        const cert = await leafWithCrl(
            `http://localhost:${port}/no-crl-sign.crl`,
            { name, keys },
        );

        const result = await service().checkCertificateRevocation(cert, [
            issuerPem,
        ]);

        expect(result.revokedAt).toBeUndefined();
        expect(result.error).toContain("Failed to validate against any CRL");
    });

    it("does not cache a forged CRL", async () => {
        const crlService = service();
        crls["/ca.crl"] = await crl((await generateKeys()).privateKey);
        const first = await crlService.checkCertificateRevocation(
            await leafWithCrl(`http://localhost:${port}/ca.crl`),
            [caPem],
        );
        crls["/ca.crl"] = await crl(caKeys.privateKey);
        const second = await crlService.checkCertificateRevocation(
            await leafWithCrl(`http://localhost:${port}/ca.crl`),
            [caPem],
        );

        expect(first.revokedAt).toBeUndefined();
        expect(second.revokedAt).toBeInstanceOf(Date);
        expect(requests).toEqual(["/ca.crl", "/ca.crl"]);
    });

    it("finds the issuer among other certificates in the chain", async () => {
        const cert = await leafWithCrl(`http://localhost:${port}/ca.crl`);
        const unrelatedPem = await caCertificate(await generateKeys(), caName);

        const result = await service().checkCertificateRevocation(cert, [
            unrelatedPem,
            caPem,
        ]);

        expect(result.revokedAt).toBeInstanceOf(Date);
    });

    it("does not fetch the CRL when the issuer certificate is not in the chain", async () => {
        const cert = await leafWithCrl(`http://localhost:${port}/ca.crl`);
        const sameNameOtherKey = await caCertificate(
            await generateKeys(),
            caName,
        );

        const result = await service().checkCertificateRevocation(cert, [
            sameNameOtherKey,
        ]);

        expect(result.isValid).toBe(false);
        expect(result.revokedAt).toBeUndefined();
        expect(result.error).toContain("Issuer certificate not in the chain");
        expect(requests).toEqual([]);
    });

    it("skips the CRL check for a self-signed certificate", async () => {
        const keys = await generateKeys();
        const cert = await x509.X509CertificateGenerator.createSelfSigned(
            {
                serialNumber: "0a",
                name: caName,
                notBefore: new Date(Date.now() - 60_000),
                notAfter: new Date(Date.now() + 3_600_000),
                keys,
                signingAlgorithm: algorithm,
                extensions: [
                    new x509.CRLDistributionPointsExtension([
                        `http://localhost:${port}/ca.crl`,
                    ]),
                ],
            },
            crypto,
        );

        const result = await service().checkCertificateRevocation(
            cert.toString("pem"),
        );

        expect(result.isValid).toBe(true);
        expect(requests).toEqual([]);
    });

    describe("distribution points limited to some reasons", () => {
        const allReasons =
            ReasonFlags.keyCompromise |
            ReasonFlags.cACompromise |
            ReasonFlags.affiliationChanged |
            ReasonFlags.superseded |
            ReasonFlags.cessationOfOperation |
            ReasonFlags.certificateHold |
            ReasonFlags.privilegeWithdrawn |
            ReasonFlags.aACompromise;

        /** Distribution point at `/<name>.crl`, limited to `reasons` if given. */
        const point = (name: string, reasons?: number) =>
            new DistributionPoint({
                distributionPoint: new DistributionPointName({
                    fullName: [
                        new GeneralName({
                            uniformResourceIdentifier: `http://localhost:${port}/${name}.crl`,
                        }),
                    ],
                }),
                reasons:
                    reasons === undefined ? undefined : new Reason(reasons),
            });

        /** Leaf certificate with serial `0a` and the distribution `points`. */
        async function leafWithPoints(
            points: DistributionPoint[],
        ): Promise<string> {
            const keys = await generateKeys();
            const cert = await x509.X509CertificateGenerator.create(
                {
                    serialNumber: "0a",
                    subject: "CN=leaf.example",
                    issuer: caName,
                    notBefore: new Date(Date.now() - 60_000),
                    notAfter: new Date(Date.now() + 3_600_000),
                    publicKey: keys.publicKey,
                    signingKey: caKeys.privateKey,
                    signingAlgorithm: algorithm,
                    extensions: [
                        new x509.CRLDistributionPointsExtension(points),
                    ],
                },
                crypto,
            );
            return cert.toString("pem");
        }

        it("does not count a certificate as not revoked when its only distribution point covers some reasons", async () => {
            crls["/key-compromise.crl"] = await crl(caKeys.privateKey, {
                serials: [],
            });
            const crlService = service(allowPrivate);
            const leaf = await leafWithPoints([
                point("key-compromise", ReasonFlags.keyCompromise),
            ]);

            const result = await crlService.checkCertificateRevocation(leaf, [
                caPem,
            ]);

            expect(result.isValid).toBe(false);
            expect(result.revokedAt).toBeUndefined();
            expect(result.error).toContain(
                "No CRL for every revocation reason could be checked",
            );
            expect(requests).toEqual(["/key-compromise.crl"]);
            expect(
                crlService.extractCrlDistributionPoints(
                    new x509.X509Certificate(leaf),
                ),
            ).toEqual([]);
        });

        it("counts a certificate as revoked that the CRL of a point for some reasons lists", async () => {
            crls["/key-compromise.crl"] = await crl(caKeys.privateKey);

            const result = await service(
                allowPrivate,
            ).checkCertificateRevocation(
                await leafWithPoints([
                    point("key-compromise", ReasonFlags.keyCompromise),
                ]),
                [caPem],
            );

            expect(result.isValid).toBe(false);
            expect(result.revokedAt).toBeInstanceOf(Date);
        });

        it("skips the CRL check for a self-signed certificate whose points cover some reasons", async () => {
            const keys = await generateKeys();
            const cert = await x509.X509CertificateGenerator.createSelfSigned(
                {
                    serialNumber: "0a",
                    name: caName,
                    notBefore: new Date(Date.now() - 60_000),
                    notAfter: new Date(Date.now() + 3_600_000),
                    keys,
                    signingAlgorithm: algorithm,
                    extensions: [
                        new x509.CRLDistributionPointsExtension([
                            point("key-compromise", ReasonFlags.keyCompromise),
                        ]),
                    ],
                },
                crypto,
            );

            const result = await service().checkCertificateRevocation(
                cert.toString("pem"),
            );

            expect(result.isValid).toBe(true);
            expect(result.error).toContain("Self-signed");
            expect(requests).toEqual([]);
        });

        it("treats a URL that a point for every reason also names as that point's", async () => {
            crls["/ca.crl"] = await crl(caKeys.privateKey, { serials: [] });

            const result = await service(
                allowPrivate,
            ).checkCertificateRevocation(
                await leafWithPoints([
                    point("ca", ReasonFlags.keyCompromise),
                    point("ca"),
                ]),
                [caPem],
            );

            expect(result.isValid).toBe(true);
            expect(requests).toEqual(["/ca.crl"]);
        });

        it("counts a listing on a CRL for some reasons when the CRL for every reason cannot be fetched", async () => {
            crls["/key-compromise.crl"] = await crl(caKeys.privateKey);

            const result = await service(
                allowPrivate,
            ).checkCertificateRevocation(
                await leafWithPoints([
                    point("missing"),
                    point("key-compromise", ReasonFlags.keyCompromise),
                ]),
                [caPem],
            );

            expect(result.revokedAt).toBeInstanceOf(Date);
            expect(requests).toEqual(["/missing.crl", "/key-compromise.crl"]);
        });

        it("tries the points that cover every reason first", async () => {
            crls["/key-compromise.crl"] = await crl(caKeys.privateKey, {
                serials: [],
            });
            const limited = Array.from(
                { length: CRL_MAX_URLS_PER_CERTIFICATE },
                (_, i) => point(`limited-${i}`, ReasonFlags.superseded),
            );

            const result = await service(
                allowPrivate,
            ).checkCertificateRevocation(
                await leafWithPoints([...limited, point("ca")]),
                [caPem],
            );

            expect(result.revokedAt).toBeInstanceOf(Date);
            expect(requests).toEqual(["/ca.crl"]);
        });

        it("does not count a certificate as not revoked when only a point for some reasons could be checked", async () => {
            crls["/key-compromise.crl"] = await crl(caKeys.privateKey, {
                serials: [],
            });

            const result = await service(
                allowPrivate,
            ).checkCertificateRevocation(
                await leafWithPoints([
                    point("key-compromise", ReasonFlags.keyCompromise),
                    point("missing"),
                ]),
                [caPem],
            );

            expect(result.isValid).toBe(false);
            expect(result.revokedAt).toBeUndefined();
            expect(requests).toEqual(["/missing.crl", "/key-compromise.crl"]);
        });

        it("uses a distribution point whose reasons name every reason", async () => {
            crls["/all.crl"] = await crl(caKeys.privateKey, { serials: [] });

            const result = await service(
                allowPrivate,
            ).checkCertificateRevocation(
                await leafWithPoints([point("all", allReasons)]),
                [caPem],
            );

            expect(result.isValid).toBe(true);
            expect(result.error).toBeUndefined();
            expect(requests).toEqual(["/all.crl"]);
        });

        it("treats a distribution point that names every reason but one as limited", async () => {
            crls["/most.crl"] = await crl(caKeys.privateKey, { serials: [] });

            const result = await service(
                allowPrivate,
            ).checkCertificateRevocation(
                await leafWithPoints([
                    point("most", allReasons & ~ReasonFlags.certificateHold),
                ]),
                [caPem],
            );

            expect(result.isValid).toBe(false);
            expect(result.revokedAt).toBeUndefined();
            expect(requests).toEqual(["/most.crl"]);
        });
    });
});
