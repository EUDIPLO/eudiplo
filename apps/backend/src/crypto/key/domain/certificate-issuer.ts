import { X509Certificate } from "node:crypto";

/**
 * Who issued a key chain's active certificate: a CA (an internal chain with
 * its own root, or a certificate whose issuer is not its subject), itself, or
 * unknown when the certificate cannot be read.
 */
export function keyChainCertificateIssuer(keyChain: {
    activeCertificate?: string | null;
    rootCertificate?: string | null;
}): "ca" | "self" | "unreadable" {
    const leaf = parseLeaf(keyChain.activeCertificate ?? "");
    if (!leaf) return "unreadable";
    if (keyChain.rootCertificate) return "ca";
    return isSelfSigned(leaf) ? "self" : "ca";
}

/** Whether a base64 DER certificate, as an x5c entry carries it, is self-signed. */
export function isSelfSignedDer(base64Der: string): boolean {
    try {
        return isSelfSigned(
            new X509Certificate(Buffer.from(base64Der, "base64")),
        );
    } catch {
        return false;
    }
}

/** The first certificate of a PEM chain, or undefined when unreadable. */
export function parseLeaf(pem: string): X509Certificate | undefined {
    const leaf =
        /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/.exec(
            pem,
        )?.[0];
    if (!leaf) return undefined;
    try {
        return new X509Certificate(leaf);
    } catch {
        return undefined;
    }
}

/**
 * Same issuer as subject, as the self-signed certificate of a new standalone
 * key chain has. `checkIssued` is not used: it also checks the key usage, and
 * a self-signed leaf without `keyCertSign` would count as externally issued.
 */
function isSelfSigned(certificate: X509Certificate): boolean {
    return certificate.issuer === certificate.subject;
}
