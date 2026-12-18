import * as x509 from "@peculiar/x509";
import { currentPeriod } from "./attestation-certificate-periods.fixture.js";

/**
 * Certificate chains of a chosen length for tests of the `x5c` and
 * `x5chain` length limit (`MAX_CERTIFICATE_CHAIN_LENGTH`).
 */

const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };

/** A certificate and the keys of its subject. */
export interface IssuedCertificate {
    cert: x509.X509Certificate;
    keys: CryptoKeyPair;
}

async function keys(): Promise<CryptoKeyPair> {
    return (await crypto.subtle.generateKey(algorithm, true, [
        "sign",
        "verify",
    ])) as CryptoKeyPair;
}

/** A self-signed CA certificate, current for an hour either way. */
export async function chainCa(
    name = "CN=Chain CA",
): Promise<IssuedCertificate> {
    const caKeys = await keys();
    const cert = await x509.X509CertificateGenerator.createSelfSigned({
        serialNumber: "01",
        name,
        ...currentPeriod(),
        keys: caKeys,
        signingAlgorithm: algorithm,
        extensions: [new x509.BasicConstraintsExtension(true, undefined, true)],
    });
    return { cert, keys: caKeys };
}

/**
 * `length` certificates below `issuer`, signing certificate first, as a
 * wallet or a status list host sends them in `x5c`: each is issued by the
 * next one, the last by `issuer`, which is not part of the chain. All but
 * the signing certificate are CAs, and every one has its own subject.
 * @returns The chain, the keys of its signing certificate and the chain as
 * base64 DER
 */
export async function chainBelow(
    issuer: IssuedCertificate,
    length: number,
): Promise<{
    chain: x509.X509Certificate[];
    signingKeys: CryptoKeyPair;
    x5c: string[];
}> {
    const chain: x509.X509Certificate[] = [];
    let above = issuer;
    for (let depth = length - 1; depth >= 0; depth--) {
        const subjectKeys = await keys();
        const cert = await x509.X509CertificateGenerator.create({
            serialNumber: (depth + 2).toString(16).padStart(2, "0"),
            subject: `CN=Chain Certificate ${depth}`,
            issuer: above.cert.subject,
            ...currentPeriod(),
            publicKey: subjectKeys.publicKey,
            signingKey: above.keys.privateKey,
            signingAlgorithm: algorithm,
            extensions: [
                new x509.BasicConstraintsExtension(depth > 0, undefined, true),
            ],
        });
        chain.unshift(cert);
        above = { cert, keys: subjectKeys };
    }
    return {
        chain,
        signingKeys: above.keys,
        x5c: chain.map((cert) => Buffer.from(cert.rawData).toString("base64")),
    };
}

/**
 * `count` CA certificates with the subject `name`, self-signed with one key
 * of their own and without a subject key identifier, as someone who
 * controls a trust list could list them. For a certificate that names `name`
 * as its issuer, the path builder checks its signature against each of them
 * (`MAX_PATH_SIGNATURE_CHECKS`), and none verifies it.
 */
export async function sameSubjectCertificates(
    name: string,
    count: number,
): Promise<x509.X509Certificate[]> {
    const decoyKeys = await keys();
    const certificates: x509.X509Certificate[] = [];
    for (let i = 0; i < count; i++) {
        certificates.push(
            await x509.X509CertificateGenerator.createSelfSigned({
                serialNumber: (i + 0x100).toString(16),
                name,
                ...currentPeriod(),
                keys: decoyKeys,
                signingAlgorithm: algorithm,
                extensions: [
                    new x509.BasicConstraintsExtension(true, undefined, true),
                ],
            }),
        );
    }
    return certificates;
}

/**
 * How a certificate above the signing certificate breaks RFC 5280 section
 * 6.1.4 in {@link constraintBreakingChain}:
 * - `not a CA`: the signing certificate's issuer has basicConstraints
 *   `CA:FALSE` (6.1.4 (k)), with keyCertSign asserted;
 * - `no keyCertSign`: the issuer is a CA, but its keyUsage asserts
 *   cRLSign only (6.1.4 (n));
 * - `path length exhausted`: a CA certificate stands below one whose
 *   pathLenConstraint is 0 (6.1.4 (l)).
 */
export const constraintBreaks = {
    "not a CA":
        "issuing certificate is not a CA (basicConstraints cA is not TRUE)",
    "no keyCertSign":
        "issuing certificate's keyUsage does not assert keyCertSign",
    "path length exhausted":
        "pathLenConstraint 0 allows fewer CA certificates below it than the path holds (1)",
} as const;

export type ConstraintBreak = keyof typeof constraintBreaks;

/**
 * A chain below `issuer`, signing certificate first, whose certificates all
 * verify and are current but which breaks `constraint`
 * ({@link constraintBreaks}). `issuer` is not part of the chain.
 */
export async function constraintBreakingChain(
    issuer: IssuedCertificate,
    constraint: ConstraintBreak,
): Promise<{
    chain: x509.X509Certificate[];
    signingKeys: CryptoKeyPair;
    x5c: string[];
}> {
    const issue = async (
        subject: string,
        above: IssuedCertificate,
        extensions: x509.Extension[],
    ): Promise<IssuedCertificate> => {
        const subjectKeys = await keys();
        const cert = await x509.X509CertificateGenerator.create({
            serialNumber: "02",
            subject,
            issuer: above.cert.subject,
            ...currentPeriod(),
            publicKey: subjectKeys.publicKey,
            signingKey: above.keys.privateKey,
            signingAlgorithm: algorithm,
            extensions,
        });
        return { cert, keys: subjectKeys };
    };
    const caUsages =
        x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign;

    const above: IssuedCertificate[] = [];
    if (constraint === "not a CA") {
        above.push(
            await issue("CN=Certificate without cA", issuer, [
                new x509.BasicConstraintsExtension(false, undefined, true),
                new x509.KeyUsagesExtension(caUsages, true),
            ]),
        );
    } else if (constraint === "no keyCertSign") {
        above.push(
            await issue("CN=Intermediate CA without keyCertSign", issuer, [
                new x509.BasicConstraintsExtension(true, 0, true),
                new x509.KeyUsagesExtension(x509.KeyUsageFlags.cRLSign, true),
            ]),
        );
    } else {
        const intermediate = await issue(
            "CN=Intermediate CA path length 0",
            issuer,
            [
                new x509.BasicConstraintsExtension(true, 0, true),
                new x509.KeyUsagesExtension(caUsages, true),
            ],
        );
        const sub = await issue("CN=Sub CA", intermediate, [
            new x509.BasicConstraintsExtension(true, 0, true),
            new x509.KeyUsagesExtension(caUsages, true),
        ]);
        above.push(sub, intermediate);
    }
    const signer = await issue("CN=Attestation Signer", above[0], [
        new x509.BasicConstraintsExtension(false, undefined, true),
    ]);
    const chain = [signer.cert, ...above.map(({ cert }) => cert)];
    return {
        chain,
        signingKeys: signer.keys,
        x5c: chain.map((cert) => Buffer.from(cert.rawData).toString("base64")),
    };
}
