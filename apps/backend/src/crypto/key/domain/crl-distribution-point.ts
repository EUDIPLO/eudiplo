import * as x509 from "@peculiar/x509";

/** issuerAltName (RFC 5280 4.2.1.7). */
const ID_CE_ISSUER_ALT_NAME = "2.5.29.18";

/**
 * URL at which EUDIPLO publishes the CRL of a key chain's internal CA. The
 * document signer certificates the CA issues name it in their
 * CRLDistributionPoints extension (ISO/IEC 18013-5 Annex B, Table B.3).
 * @param publicUrl EUDIPLO's `PUBLIC_URL`.
 */
export function keyChainCrlUrl(
    publicUrl: string,
    tenantId: string,
    keyChainId: string,
): string {
    return `${withoutTrailingSlash(publicUrl)}/issuers/${encodeURIComponent(tenantId)}/key-chains/${encodeURIComponent(keyChainId)}/crl`;
}

/**
 * Whether EUDIPLO is the issuing authority of the CA and so publishes its
 * CRL: the CA certificate names `publicUrl` as a uniformResourceIdentifier
 * of its IssuerAlternativeName. Every CA EUDIPLO creates does. An imported
 * CA does only when its operator put EUDIPLO's URL there; a CA that also
 * issues elsewhere keeps its own CRL, which an empty one signed by EUDIPLO
 * must not stand in for.
 */
export function eudiploPublishesCrl(
    caCertPem: string,
    publicUrl: string,
): boolean {
    let names: x509.GeneralNames;
    try {
        const ian = new x509.X509Certificate(caCertPem).extensions.find(
            (extension) => extension.type === ID_CE_ISSUER_ALT_NAME,
        );
        if (!ian) return false;
        names = new x509.GeneralNames(ian.value);
    } catch {
        return false;
    }
    const own = withoutTrailingSlash(publicUrl);
    return names.items.some(
        (name) =>
            name.type === "url" && withoutTrailingSlash(name.value) === own,
    );
}

function withoutTrailingSlash(url: string): string {
    let end = url.length;
    while (end > 0 && url[end - 1] === "/") end--;
    return url.slice(0, end);
}
