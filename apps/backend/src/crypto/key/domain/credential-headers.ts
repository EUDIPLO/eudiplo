import { createHash } from "node:crypto";
import * as x509 from "@peculiar/x509";
import { pemCertificates, type RetiredSigningKey } from "./retired-keys.js";

/**
 * Headers that credentials signed with a key chain carry besides the
 * certificate chain itself (`x5c` in SD-JWT VC, `x5chain` in mDOC), which
 * stays: HAIP 6.1.1 requires `x5c` in an SD-JWT VC, and ISO/IEC 18013-5
 * 9.1.2.4 requires `x5chain` in the IssuerAuth. `protectedX5chain` moves
 * the mDOC `x5chain` into the protected header.
 */
export interface CredentialHeaders {
    /**
     * `x5u`: the HTTPS URL where EUDIPLO serves the certificate chain of the
     * signing key. In SD-JWT VC a PEM chain (RFC 7515, section 4.1.5), in
     * the protected header of the mDOC IssuerAuth a COSE_X509 chain (RFC
     * 9360, label 35), as ETSI TS 119 472-1 QEAA-5.6.2-02 and QEAA-6.6.2-02
     * require. Needs `thumbprint`, which binds the referenced certificate to
     * the signature.
     */
    x5u?: boolean;
    /**
     * Thumbprint of the signing certificate: `x5t#S256` (RFC 7515, section
     * 4.1.8) in SD-JWT VC, `x5t` with SHA-256 (RFC 9360, label 34) in the
     * protected header of the mDOC IssuerAuth.
     */
    thumbprint?: boolean;
    /**
     * `x5chain` (RFC 9360, label 33) in the protected header of the mDOC
     * IssuerAuth instead of its unprotected header, as ETSI TS 119 472-1
     * QEAA-6.6.2-04 recommends. ISO/IEC 18013-5 9.1.2.4 places it in the
     * unprotected header, where verifiers that follow only ISO/IEC 18013-5
     * look for it. SD-JWT VC is not affected: its `x5c` is always protected.
     */
    protectedX5chain?: boolean;
}

/**
 * The flags that are set, or undefined when none is, so that a stored value
 * and an export have one form for "off". `x5u` counts only with
 * `thumbprint`, which binds it to the signature.
 */
export function normalizedCredentialHeaders(
    headers: CredentialHeaders | null | undefined,
): CredentialHeaders | undefined {
    const normalized: CredentialHeaders = {};
    if (headers?.x5u && headers.thumbprint) normalized.x5u = true;
    if (headers?.thumbprint) normalized.thumbprint = true;
    if (headers?.protectedX5chain) normalized.protectedX5chain = true;
    return Object.keys(normalized).length > 0 ? normalized : undefined;
}

/**
 * The base64 DER of a PEM certificate: the body of its first certificate
 * block without whitespace, so text around the block, such as OpenSSL bag
 * attributes, does not count.
 */
export function pemToBase64Der(pem: string): string {
    return (pemCertificates(pem)[0] ?? pem)
        .replace(/-----(BEGIN|END) CERTIFICATE-----/g, "")
        .replace(/\s/g, "");
}

/**
 * The base64url SHA-256 thumbprint of a certificate given as base64 DER,
 * as `x5t#S256` holds it (RFC 7515, section 4.1.8).
 */
export function certificateThumbprint(base64Der: string): string {
    return createHash("sha256")
        .update(Buffer.from(base64Der, "base64"))
        .digest("base64url");
}

/**
 * The chain a credential presents, leaf first: without the key chain's
 * root CA certificate when it is the last entry, as HAIP 6.1.1 keeps the
 * trust anchor out of `x5c`, unless the chain is nothing but that
 * certificate.
 */
export function presentedChain(
    pems: string[],
    rootPem: string | null | undefined,
): string[] {
    if (!rootPem || pems.length < 2) return pems;
    return pemToBase64Der(pems.at(-1)!) === pemToBase64Der(rootPem)
        ? pems.slice(0, -1)
        : pems;
}

/**
 * The `x5chain` an mDOC or a status list CWT carries, leaf first: as
 * {@link presentedChain}, but the key chain's root CA certificate is left
 * out only when it is self-issued, a trust anchor the reader holds. An
 * external CA chain may have an intermediate CA as its CA certificate;
 * readers need that one to build the path to their trust anchor.
 */
export function presentedX5chain(
    pems: string[],
    rootPem: string | null | undefined,
): string[] {
    const chain = presentedChain(pems, rootPem);
    if (chain.length === pems.length) return chain;
    let root: x509.X509Certificate;
    try {
        root = new x509.X509Certificate(pems.at(-1)!);
    } catch {
        return pems;
    }
    const selfIssued = Buffer.from(root.subjectName.toArrayBuffer()).equals(
        Buffer.from(root.issuerName.toArrayBuffer()),
    );
    return selfIssued ? chain : pems;
}

/** Characters of a base64url SHA-256 thumbprint. */
const THUMBPRINT = /^[A-Za-z0-9_-]{43}$/;

/** What {@link servedCertificateChain} reads from a key chain. */
export interface ServedChainSource {
    activeCertificate?: string | null;
    rootCertificate?: string | null;
    /** Unexpired retired keys, as `retiredKeysOf` gives them. */
    retiredKeys: RetiredSigningKey[];
}

/**
 * The PEM chain, leaf first, whose leaf has this `x5t#S256` thumbprint: of
 * the active key or of a retired key that has not expired, so that what a
 * retired key signed still resolves. Undefined when no chain matches.
 */
export function servedCertificateChain(
    source: ServedChainSource,
    thumbprint: string,
): string[] | undefined {
    if (!THUMBPRINT.test(thumbprint)) return undefined;
    const chains = [
        source.activeCertificate,
        ...source.retiredKeys.map((key) => key.certificate),
    ];
    for (const chain of chains) {
        const pems = presentedChain(
            pemCertificates(chain),
            source.rootCertificate,
        );
        if (
            pems.length > 0 &&
            certificateThumbprint(pemToBase64Der(pems[0])) === thumbprint
        ) {
            return pems;
        }
    }
    return undefined;
}

/**
 * The public URL of the PEM chain whose leaf has `thumbprint`. The
 * thumbprint names the certificate, so a credential keeps resolving its
 * chain after the key chain rotates.
 */
export function certificateChainUrl(
    publicUrl: string,
    tenantId: string,
    keyChainId: string,
    thumbprint: string,
): string {
    let base = publicUrl;
    while (base.endsWith("/")) base = base.slice(0, -1);
    return `${base}/issuers/${encodeURIComponent(tenantId)}/key-chains/${encodeURIComponent(keyChainId)}/certificates/${thumbprint}`;
}

/** Path suffix of the COSE_X509 form of a chain URL, for mDOC `x5u`. */
export const COSE_CHAIN_SUFFIX = "/cose";

/** The DER bytes of each PEM certificate, in order. */
export function certificateDers(pems: string[]): Uint8Array[] {
    return pems.map(
        (pem) => new Uint8Array(Buffer.from(pemToBase64Der(pem), "base64")),
    );
}

/**
 * The JOSE headers the settings add to a credential signed with the chain
 * `x5c` (base64 DER, leaf first).
 */
export function joseCredentialHeaders(
    headers: CredentialHeaders | null | undefined,
    x5c: string[],
    url: (thumbprint: string) => string,
): { x5u?: string; "x5t#S256"?: string } {
    const settings = normalizedCredentialHeaders(headers);
    if (!settings || x5c.length === 0) return {};
    const thumbprint = certificateThumbprint(x5c[0]);
    return {
        ...(settings.x5u ? { x5u: url(thumbprint) } : {}),
        ...(settings.thumbprint ? { "x5t#S256": thumbprint } : {}),
    };
}
