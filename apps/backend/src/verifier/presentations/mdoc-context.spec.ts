import { p256, p384, p521 } from "@noble/curves/nist.js";
import { cborEncode, KeyType, Sign1, SignatureAlgorithm } from "@owf/cose";
import { CoseKey } from "@owf/mdoc";
import * as x509 from "@peculiar/x509";
import { exportJWK, generateKeyPair } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
    chainBelow,
    chainCa,
    sameSubjectCertificates,
} from "../../../test/trust/certificate-chain.fixture.js";
import { CertificatePathBuilder } from "../../shared/utils/certificate-path.util.js";
import { parseX509CertificateDer } from "../../shared/utils/x509-certificate-cache.js";
import {
    CERTIFICATE_PATH_CONSTRAINT_FAILURE,
    mdocContext,
} from "./mdoc-context.js";

type Alg = "ES256" | "ES384" | "ES512";

const hashOf = (alg: Alg) => `SHA-${alg.slice(2)}`;

async function keysFor(alg: Alg) {
    const { privateKey, publicKey } = await generateKeyPair(alg, {
        extractable: true,
    });
    const toCoseKey = async (key: CryptoKey) =>
        CoseKey.fromJwk((await exportJWK(key)) as Record<string, unknown>);
    return {
        privateKey: privateKey as CryptoKey,
        publicKey: publicKey as CryptoKey,
        signingKey: await toCoseKey(privateKey as CryptoKey),
        verificationKey: await toCoseKey(publicKey as CryptoKey),
    };
}

/**
 * A Sig_structure with any `alg`, signed with WebCrypto: @owf/cose refuses to
 * sign with fully-specified or mismatching identifiers itself.
 */
async function signedSigStructure(
    alg: Alg,
    privateKey: CryptoKey,
    protectedHeaders: Map<number, unknown>,
) {
    const toBeVerified = Sign1.create({
        protectedHeaders,
        payload: new TextEncoder().encode("payload"),
    }).toBeSigned();
    const signature = new Uint8Array(
        await globalThis.crypto.subtle.sign(
            { name: "ECDSA", hash: hashOf(alg) },
            privateKey,
            toBeVerified as BufferSource,
        ),
    );
    return { toBeVerified, signature };
}

describe("mdocContext COSE_Sign1", () => {
    it.each([
        ["ES256", 64],
        ["ES384", 96],
        ["ES512", 132],
    ] as const)("signs and verifies with %s keys", async (alg, length) => {
        const { publicKey, signingKey, verificationKey } = await keysFor(alg);
        const sign1 = await Sign1.create({
            protectedHeaders: new Map([[1, SignatureAlgorithm[alg]]]),
            payload: new TextEncoder().encode("payload"),
        }).sign(
            { signingKey, algorithm: SignatureAlgorithm[alg] },
            mdocContext.cose.sign1,
        );

        expect(sign1.signature).toHaveLength(length);
        // Independent check that the hash fits the curve (SHA-384 for P-384, …).
        await expect(
            globalThis.crypto.subtle.verify(
                { name: "ECDSA", hash: hashOf(alg) },
                publicKey,
                sign1.signature as BufferSource,
                sign1.toBeSigned() as BufferSource,
            ),
        ).resolves.toBe(true);
        await expect(
            sign1.verifySignature(
                { key: verificationKey },
                mdocContext.cose.sign1,
            ),
        ).resolves.toBe(true);
    });

    it.each([
        ["ES256", -9],
        ["ES384", -51],
        ["ES512", -52],
    ] as const)(
        "verifies %s with the fully-specified alg %i",
        async (alg, coseAlg) => {
            const { privateKey, verificationKey } = await keysFor(alg);
            const { toBeVerified, signature } = await signedSigStructure(
                alg,
                privateKey,
                new Map([[1, coseAlg]]),
            );

            await expect(
                mdocContext.cose.sign1.verify({
                    key: verificationKey,
                    signature,
                    toBeVerified,
                }),
            ).resolves.toBe(true);
        },
    );

    it.each([
        // header names a different curve than the key
        ["ES384", -7, "ES256"],
        ["ES256", -35, "ES384"],
        ["ES256", -51, "ES384"],
        ["ES512", -9, "ES256"],
    ] as const)(
        "rejects a %s key under alg %i",
        async (keyAlg, coseAlg, headerAlg) => {
            const { privateKey, verificationKey } = await keysFor(keyAlg);
            // Signed with the key's own hash: without the alg check the
            // signature would verify.
            const { toBeVerified, signature } = await signedSigStructure(
                keyAlg,
                privateKey,
                new Map([[1, coseAlg]]),
            );

            await expect(
                mdocContext.cose.sign1.verify({
                    key: verificationKey,
                    signature,
                    toBeVerified,
                    // The signed header decides, not what the caller passes.
                    algorithm: SignatureAlgorithm[keyAlg],
                }),
            ).rejects.toThrow(
                `COSE_Sign1 alg ${coseAlg} (${headerAlg}) does not match`,
            );
        },
    );

    describe.each([
        ["ES256", p256],
        ["ES384", p384],
        ["ES512", p521],
    ] as const)("checking an %s signature", (alg, curve) => {
        const size = curve.Point.Fn.BYTES;

        /** A valid signature with everything needed to check it. */
        async function signed() {
            const { privateKey, verificationKey } = await keysFor(alg);
            return {
                key: verificationKey,
                ...(await signedSigStructure(
                    alg,
                    privateKey,
                    new Map([[1, SignatureAlgorithm[alg]]]),
                )),
            };
        }

        it("accepts a low and a high s", async () => {
            const input = await signed();
            const { Fn } = curve.Point;
            const s = Fn.fromBytes(input.signature.slice(size));
            const negated = new Uint8Array(input.signature);
            negated.set(Fn.toBytes(Fn.neg(s)), size);

            // Of s and n - s, one is the high and one the low value.
            for (const signature of [input.signature, negated]) {
                await expect(
                    mdocContext.cose.sign1.verify({ ...input, signature }),
                ).resolves.toBe(true);
            }
        });

        it("checks bytes that are a view of a larger buffer", async () => {
            // CBOR decoding returns such views.
            const input = await signed();
            const view = (bytes: Uint8Array) => {
                const larger = new Uint8Array(bytes.length + 8).fill(0xff);
                larger.set(bytes, 4);
                return larger.subarray(4, 4 + bytes.length);
            };

            await expect(
                mdocContext.cose.sign1.verify({
                    key: input.key,
                    signature: view(input.signature),
                    toBeVerified: view(input.toBeVerified),
                }),
            ).resolves.toBe(true);
        });

        it("rejects a changed payload", async () => {
            const input = await signed();
            const toBeVerified = new Uint8Array(input.toBeVerified);
            // The payload is the last element of the Sig_structure.
            toBeVerified[toBeVerified.length - 1] ^= 1;

            await expect(
                mdocContext.cose.sign1.verify({ ...input, toBeVerified }),
            ).resolves.toBe(false);
        });

        it("rejects the signature of another key", async () => {
            const input = await signed();
            const { verificationKey: key } = await keysFor(alg);

            await expect(
                mdocContext.cose.sign1.verify({ ...input, key }),
            ).resolves.toBe(false);
        });

        it.each([
            ["an empty signature", () => new Uint8Array()],
            ["a byte too few", (valid: Uint8Array) => valid.slice(0, -1)],
            [
                "a byte too many",
                (valid: Uint8Array) => Uint8Array.from([...valid, 0]),
            ],
            [
                "a DER signature",
                (valid: Uint8Array) =>
                    curve.Signature.fromBytes(valid).toBytes("der"),
            ],
            ["r and s of zero", () => new Uint8Array(2 * size)],
        ])("rejects %s", async (_name, change) => {
            const input = await signed();

            await expect(
                mdocContext.cose.sign1.verify({
                    ...input,
                    signature: change(input.signature),
                }),
            ).resolves.toBe(false);
        });

        it("rejects a key that is not a point on the curve", async () => {
            const input = await signed();
            const { x, y } = input.key;
            const moved = Uint8Array.from(y!);
            moved[moved.length - 1] ^= 1;
            const key = CoseKey.create({
                keyType: KeyType.Ec,
                curve: input.key.curve,
                x,
                y: moved,
            });

            await expect(
                mdocContext.cose.sign1.verify({ ...input, key }),
            ).rejects.toMatchObject({ name: "DataError" });
        });

        // Each of them holds the point that made the signature.
        it.each([
            [
                "coordinates split at the wrong byte",
                KeyType.Ec,
                (point: Uint8Array) => [
                    point.slice(1, size),
                    point.slice(size),
                ],
            ],
            [
                "both coordinates in y",
                KeyType.Ec,
                (point: Uint8Array) => [new Uint8Array(), point.slice(1)],
            ],
            [
                "the hybrid encoding in the x of an OKP key",
                KeyType.Okp,
                (point: Uint8Array) => [
                    Uint8Array.from([
                        0x06 | (point[point.length - 1] & 1),
                        ...point.slice(1),
                    ]),
                ],
            ],
            [
                "the compressed encoding in the x of an OKP key",
                KeyType.Okp,
                (point: Uint8Array) => [
                    curve.Point.fromBytes(point).toBytes(true),
                ],
            ],
        ])("rejects a key with %s", async (_name, keyType, encode) => {
            const input = await signed();
            const [x, y] = encode(input.key.publicKey);
            const key = CoseKey.create({
                keyType,
                curve: input.key.curve,
                x,
                y,
            });

            await expect(
                mdocContext.cose.sign1.verify({ ...input, key }),
            ).rejects.toThrow(/not an EC2 key with/);
        });

        it("checks the bytes as they are at the call", async () => {
            const input = await signed();
            const result = mdocContext.cose.sign1.verify(input);
            input.signature.fill(0);
            input.toBeVerified.fill(0);

            await expect(result).resolves.toBe(true);
        });
    });

    it("verifies a COSE_Sign1 with a fully-specified alg", async () => {
        // @owf/cose accepts -9, -51 and -52 since 0.8, and EUDIPLO's check
        // maps them to the curve of the key. issuerauth_alg_values in OID4VP
        // requests still lists only the classic identifiers.
        const { privateKey, verificationKey } = await keysFor("ES256");
        const { signature } = await signedSigStructure(
            "ES256",
            privateKey,
            new Map([[1, -9]]),
        );
        const sign1 = Sign1.create({
            protectedHeaders: new Map([[1, -9]]),
            payload: new TextEncoder().encode("payload"),
            signature,
        });

        await expect(
            sign1.verifySignature(
                { key: verificationKey },
                mdocContext.cose.sign1,
            ),
        ).resolves.toBe(true);
    });

    it("rejects a COSE_Sign1 without alg", async () => {
        const { privateKey, verificationKey } = await keysFor("ES256");
        const { toBeVerified, signature } = await signedSigStructure(
            "ES256",
            privateKey,
            new Map(),
        );

        await expect(
            mdocContext.cose.sign1.verify({
                key: verificationKey,
                signature,
                toBeVerified,
            }),
        ).rejects.toThrow(/no alg in its protected header/);
    });

    it("rejects an alg other than ES256, ES384 or ES512", async () => {
        const { privateKey, verificationKey } = await keysFor("ES256");
        const { toBeVerified, signature } = await signedSigStructure(
            "ES256",
            privateKey,
            new Map([[1, -8]]),
        );

        await expect(
            mdocContext.cose.sign1.verify({
                key: verificationKey,
                signature,
                toBeVerified,
            }),
        ).rejects.toThrow(/Unsupported COSE_Sign1 alg -8/);
    });

    it("rejects bytes that are not a Sig_structure", async () => {
        const { verificationKey } = await keysFor("ES256");

        await expect(
            mdocContext.cose.sign1.verify({
                key: verificationKey,
                signature: new Uint8Array(64),
                toBeVerified: new TextEncoder().encode("to be signed"),
            }),
        ).rejects.toThrow(/Signature1 Sig_structure/);
    });

    it("rejects a Sig_structure other than Signature1", async () => {
        const { verificationKey } = await keysFor("ES256");

        await expect(
            mdocContext.cose.sign1.verify({
                key: verificationKey,
                signature: new Uint8Array(64),
                toBeVerified: cborEncode([
                    "Signature",
                    new Uint8Array(),
                    new Uint8Array(),
                    new Uint8Array(),
                ]),
            }),
        ).rejects.toThrow(/Signature1 Sig_structure/);
    });

    it("refuses to sign with an alg of another curve", async () => {
        const { signingKey } = await keysFor("ES384");

        await expect(
            mdocContext.cose.sign1.sign({
                key: signingKey,
                toBeSigned: new Uint8Array([1]),
                algorithm: SignatureAlgorithm.ES256,
            }),
        ).rejects.toThrow(/does not match the P-384 key/);
    });
});

describe("mdocContext.x509.verifyCertificateChain", () => {
    const hour = 3_600_000;
    const keyAlgorithm = { name: "ECDSA", namedCurve: "P-256" };
    const signingAlgorithm = { name: "ECDSA", hash: "SHA-256" };
    let serial = 1;

    type Period = { notBefore: Date; notAfter: Date };
    type Issued = {
        cert: x509.X509Certificate;
        keys: CryptoKeyPair;
        der: Uint8Array;
    };

    /** `hours` either side of now, moved by `offset` hours. */
    const period = (offset = 0, hours = 1): Period => ({
        notBefore: new Date(Date.now() + (offset - hours) * hour),
        notAfter: new Date(Date.now() + (offset + hours) * hour),
    });
    const expired = () => period(-2);
    const notYetValid = () => period(2);

    async function keyPair(): Promise<CryptoKeyPair> {
        return (await crypto.subtle.generateKey(keyAlgorithm, true, [
            "sign",
            "verify",
        ])) as CryptoKeyPair;
    }

    const issued = (cert: x509.X509Certificate, keys: CryptoKeyPair) => ({
        cert,
        keys,
        der: new Uint8Array(cert.rawData),
    });

    async function ca(name: string, validity: Period = period()) {
        const keys = await keyPair();
        const cert = await x509.X509CertificateGenerator.createSelfSigned({
            serialNumber: String(serial++),
            name: `C=DE, CN=${name}`,
            ...validity,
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
        validity: Period = period(),
    ) {
        const keys = await keyPair();
        const cert = await x509.X509CertificateGenerator.create({
            serialNumber: String(serial++),
            subject: `C=DE, CN=${name}`,
            issuer: parent.cert.subject,
            ...validity,
            signingAlgorithm,
            publicKey: keys.publicKey,
            signingKey: parent.keys.privateKey,
        });
        return issued(cert, keys);
    }

    /** The leaf presented in an x5chain, validated against `anchor`. */
    const verifyChain = (leaf: Issued, anchor: Issued, now?: Date) =>
        mdocContext.x509.verifyCertificateChain({
            trustedCertificates: [anchor.der],
            x5chain: [leaf.der],
            now,
        });

    beforeAll(() => {
        x509.cryptoProvider.set(crypto);
    });

    it("accepts a valid document signer under a valid IACA, leaf first", async () => {
        const iaca = await ca("IACA");
        const documentSigner = await issuedBy(iaca, "Document Signer");

        const { chain } = await verifyChain(documentSigner, iaca);

        expect(chain).toEqual([documentSigner.der, iaca.der]);
    });

    /**
     * The check knows no roles: a status list signer and the status anchor
     * it is validated against are checked as a document signer and its IACA
     * are. `mdocverifier.status-list.spec.ts` covers them through the
     * verifier. The index is the position in the path, anchor first.
     */
    describe.each([
        [
            "document signer",
            1,
            async (validity: Period) => {
                const iaca = await ca("IACA");
                return [
                    await issuedBy(iaca, "Document Signer", validity),
                    iaca,
                ];
            },
        ],
        [
            "IACA",
            0,
            async (validity: Period) => {
                const iaca = await ca("IACA", validity);
                return [await issuedBy(iaca, "Document Signer"), iaca];
            },
        ],
    ])("with an invalid %s", (_role, index, chainWith) => {
        it.each([
            ["has expired", expired],
            ["is not yet valid", notYetValid],
        ])("rejects it when it %s", async (reason, validity) => {
            const [leaf, anchor] = await chainWith(validity());

            await expect(verifyChain(leaf, anchor)).rejects.toThrow(
                new RegExp(
                    `index=${index}\\..*cause=Certificate ${reason}: notBefore=`,
                ),
            );
        });
    });

    it("checks the validity period at the given time, both ends included", async () => {
        // The IACA's period contains the document signer's, so only the
        // document signer decides.
        const iaca = await ca("IACA", period(0, 2));
        const documentSigner = await issuedBy(iaca, "Document Signer");
        const { notBefore, notAfter } = documentSigner.cert;
        const second = 1000;

        for (const now of [notBefore, notAfter]) {
            await expect(
                verifyChain(documentSigner, iaca, now),
            ).resolves.toEqual({ chain: [documentSigner.der, iaca.der] });
        }
        await expect(
            verifyChain(
                documentSigner,
                iaca,
                new Date(notAfter.getTime() + second),
            ),
        ).rejects.toThrow(/index=1\..*cause=Certificate has expired/);
        await expect(
            verifyChain(
                documentSigner,
                iaca,
                new Date(notBefore.getTime() - second),
            ),
        ).rejects.toThrow(/index=1\..*cause=Certificate is not yet valid/);
    });

    it("rejects a document signer that names a trusted IACA but is signed by another key", async () => {
        const iaca = await ca("IACA");
        const impostor = await ca("IACA");
        const forged = await issuedBy(impostor, "Document Signer");

        await expect(verifyChain(forged, iaca)).rejects.toThrow(
            /No trusted certificate was found/,
        );
    });

    it("rejects a certificate whose signature check throws, even without a message", async () => {
        const iaca = await ca("IACA");
        const documentSigner = await issuedBy(iaca, "Document Signer");
        const verify = x509.X509Certificate.prototype.verify;
        // The path builder verifies with a CryptoKey; the chain check with
        // the issuer's PublicKey, which is the call that throws here.
        const spy = vi
            .spyOn(x509.X509Certificate.prototype, "verify")
            .mockImplementation(function (
                this: x509.X509Certificate,
                ...args: Parameters<typeof verify>
            ) {
                if (args[0]?.publicKey instanceof x509.PublicKey) {
                    return Promise.reject(new Error(""));
                }
                return verify.apply(this, args);
            });

        try {
            await expect(verifyChain(documentSigner, iaca)).rejects.toThrow(
                /index=1\..*cause=Certificate signature could not be verified: Error$/,
            );
        } finally {
            spy.mockRestore();
        }
    });

    /** A certificate below `parent` with `extensions`. */
    async function issuedWith(
        parent: Issued,
        name: string,
        extensions: x509.Extension[],
    ) {
        const keys = await keyPair();
        const cert = await x509.X509CertificateGenerator.create({
            serialNumber: String(serial++),
            subject: `C=DE, CN=${name}`,
            issuer: parent.cert.subject,
            ...period(),
            signingAlgorithm,
            publicKey: keys.publicKey,
            signingKey: parent.keys.privateKey,
            extensions,
        });
        return issued(cert, keys);
    }

    it("returns copies of the trusted certificates, not the cached ones", async () => {
        // Trust anchors come from the process-wide parse cache; a caller
        // that writes into the returned chain must not corrupt it.
        const iaca = await ca("IACA");
        const documentSigner = await issuedBy(iaca, "Document Signer");
        const original = Uint8Array.from(iaca.der);

        const { chain } = await verifyChain(documentSigner, iaca);
        chain[chain.length - 1].fill(0);

        expect(
            new Uint8Array(parseX509CertificateDer(iaca.der).rawData),
        ).toEqual(original);
        const again = await verifyChain(documentSigner, iaca);
        expect(again.chain).toContainEqual(original);
    });

    it("rejects a document signer issued by a certificate without cA, as in RP_WS_SM_IssuerIntegrity_034b_UF", async () => {
        const iaca = await ca("IACA");
        const notCa = await issuedWith(iaca, "Not a CA", [
            new x509.BasicConstraintsExtension(false, undefined, true),
            new x509.KeyUsagesExtension(
                x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign,
                true,
            ),
        ]);
        const documentSigner = await issuedBy(notCa, "Document Signer");

        const verification = mdocContext.x509.verifyCertificateChain({
            trustedCertificates: [iaca.der],
            x5chain: [documentSigner.der, notCa.der],
        });

        await expect(verification).rejects.toThrow(
            /index=1\. cause=Certificate path constraint: issuing certificate is not a CA .*subject="C=DE, CN=Not a CA"/,
        );
        await expect(verification).rejects.toThrow(
            CERTIFICATE_PATH_CONSTRAINT_FAILURE,
        );
    });

    it("rejects a document signer with an unknown critical extension, as in RP_WS_SM_IssuerIntegrity_037b_UF", async () => {
        const iaca = await ca("IACA");
        const documentSigner = await issuedWith(iaca, "Document Signer", [
            new x509.Extension(
                "1.3.6.1.4.1.55555.1.1",
                true,
                new Uint8Array([0x05, 0x00]),
            ),
        ]);

        await expect(verifyChain(documentSigner, iaca)).rejects.toThrow(
            /index=1\. cause=Certificate path constraint: unsupported critical extension 1\.3\.6\.1\.4\.1\.55555\.1\.1/,
        );
    });

    it("checks only a trusted document signer, not the certificates above it", async () => {
        const root = await ca("Root");
        const notCa = await issuedWith(root, "Not a CA", [
            new x509.BasicConstraintsExtension(false, undefined, true),
        ]);
        const documentSigner = await issuedBy(notCa, "Document Signer");

        await expect(
            mdocContext.x509.verifyCertificateChain({
                trustedCertificates: [documentSigner.der],
                x5chain: [documentSigner.der, notCa.der],
            }),
        ).resolves.toEqual({ chain: [documentSigner.der] });
    });

    it("rejects a trusted certificate that is no CA but issued the document signer", async () => {
        const keys = await keyPair();
        const notCa = issued(
            await x509.X509CertificateGenerator.createSelfSigned({
                serialNumber: String(serial++),
                name: "C=DE, CN=Not a CA",
                ...period(),
                signingAlgorithm,
                keys,
            }),
            keys,
        );
        const documentSigner = await issuedBy(notCa, "Document Signer");

        await expect(verifyChain(documentSigner, notCa)).rejects.toThrow(
            /index=0\. cause=Certificate path constraint: issuing certificate is not a CA/,
        );
    });

    it("rejects a certificate whose signature does not verify", async () => {
        // @owf/mdoc always passes trust anchors, and the path builder links
        // only certificates whose signature verifies. Without anchors the
        // path starts at the presented certificate, which must then verify
        // under its own key: the one way to reach a `false` signature result.
        const keys = await keyPair();
        const otherKeys = await keyPair();
        const cert = await x509.X509CertificateGenerator.create({
            serialNumber: String(serial++),
            subject: "C=DE, CN=Not Self-signed",
            issuer: "C=DE, CN=Not Self-signed",
            ...period(),
            signingAlgorithm,
            publicKey: keys.publicKey,
            signingKey: otherKeys.privateKey,
        });

        await expect(
            mdocContext.x509.verifyCertificateChain({
                trustedCertificates: undefined as never,
                x5chain: [new Uint8Array(cert.rawData)],
            }),
        ).rejects.toThrow(/cause=Certificate signature is invalid/);
    });
});

// The chain builder's work grows with the square of the chain's length. The
// wallet decides how long an issuer's x5chain is, the issuer's status list
// host how long a status list's is.
describe("mdocContext.x509.verifyCertificateChain x5chain length limit", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    const der = (cert: x509.X509Certificate) => new Uint8Array(cert.rawData);

    it("accepts an x5chain of ten certificates", async () => {
        const ca = await chainCa();
        const { chain } = await chainBelow(ca, 10);

        await expect(
            mdocContext.x509.verifyCertificateChain({
                trustedCertificates: [der(ca.cert)],
                x5chain: chain.map(der),
            }),
        ).resolves.toMatchObject({ chain: expect.any(Array) });
    });

    it("refuses an x5chain of eleven certificates before parsing them", async () => {
        const build = vi.spyOn(CertificatePathBuilder.prototype, "build");

        await expect(
            mdocContext.x509.verifyCertificateChain({
                trustedCertificates: [new Uint8Array([1])],
                x5chain: new Array(11).fill(new Uint8Array([1])),
            }),
        ).rejects.toThrow(
            "x5chain holds 11 certificates; at most 10 are accepted",
        );
        expect(build).not.toHaveBeenCalled();
    });
});

// Every trusted certificate is in the path builder's pool, and each one with
// the issuer's subject costs a signature check; whoever publishes a trust
// list decides how many there are.
describe("mdocContext.x509.verifyCertificateChain path limits", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    const der = (cert: x509.X509Certificate) => new Uint8Array(cert.rawData);

    it("accepts an x5chain whose trusted CA comes after ten certificates with its subject", async () => {
        const ca = await chainCa();
        const decoys = await sameSubjectCertificates(ca.cert.subject, 10);
        const { chain } = await chainBelow(ca, 1);

        await expect(
            mdocContext.x509.verifyCertificateChain({
                trustedCertificates: [...decoys, ca.cert].map(der),
                x5chain: chain.map(der),
            }),
        ).resolves.toMatchObject({ chain: [der(chain[0]), der(ca.cert)] });
    });

    it("refuses an x5chain after 64 signature checks when 100 trusted certificates share its issuer's subject", async () => {
        const ca = await chainCa();
        const decoys = await sameSubjectCertificates(ca.cert.subject, 100);
        const { chain } = await chainBelow(ca, 1);
        const verify = vi.spyOn(x509.X509Certificate.prototype, "verify");

        await expect(
            mdocContext.x509.verifyCertificateChain({
                trustedCertificates: [...decoys, ca.cert].map(der),
                x5chain: chain.map(der),
            }),
        ).rejects.toThrow(
            "Certificate path not found within 64 signature checks",
        );
        expect(verify).toHaveBeenCalledTimes(64);
    });
});
