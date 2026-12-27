import * as x509 from "@peculiar/x509";

/** A certificate to check against the CRLs `issuer` signs. */
export interface CrlCheck {
    cert: x509.X509Certificate;
    issuer: x509.X509Certificate;
}

const isCa = (cert: x509.X509Certificate) =>
    cert.getExtension(x509.BasicConstraintsExtension)?.ca === true;

/**
 * The listed certificates that end the CRL check of an issuer path: the
 * certificates below one of them are checked, the trust list vouches for the
 * certificate itself. They are the listed CAs, but once the list names the
 * signing certificate itself, it vouches for that one too, and only the CAs
 * it names before count. The order decides because a list can name both, and
 * the presenter must not be the one to choose.
 *
 * In `pathEnd` mode a listed certificate that is no CA is not matched as
 * signing certificate but as path end, so every listed certificate counts.
 * @param listed The certificates listed for credential issuers, in
 * trust-list order
 */
export function crlCheckEnds(
    leaf: x509.X509Certificate,
    listed: readonly x509.X509Certificate[],
    pinnedCertMode: "leaf" | "pathEnd",
): x509.X509Certificate[] {
    if (pinnedCertMode === "pathEnd") {
        return [...listed];
    }
    const pin = listed.findIndex((cert) => !isCa(cert) && cert.equal(leaf));
    return (pin === -1 ? listed : listed.slice(0, pin)).filter(isCa);
}

/**
 * The certificates of `path` below the topmost of `ends` in it, each with
 * the next one as its issuer; none when the path holds none of `ends`.
 * @param path The path, signing certificate first
 */
export function crlChecksBelow(
    path: readonly x509.X509Certificate[],
    ends: readonly x509.X509Certificate[],
): CrlCheck[] {
    const top = path.findLastIndex((cert) =>
        ends.some((end) => end.equal(cert)),
    );
    return path
        .slice(0, Math.max(top, 0))
        .map((cert, index) => ({ cert, issuer: path[index + 1] }));
}
