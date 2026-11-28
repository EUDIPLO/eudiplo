import { parseX509Certificate } from "../../../shared/utils/x509-certificate-cache.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The end of a certificate chain's validity: the earliest `notAfter` of its
 * certificates. Attestations are signed without a trusted timestamp, so a
 * verifier checks the whole chain at the time it validates; nothing the chain
 * signs may stay valid after this.
 *
 * @param pems Certificates in PEM or base64 DER, in any order; empty values
 * are skipped
 * @returns undefined when no certificate is given
 * @throws When a value is not a certificate
 */
export function certificateChainValidityEnd(
    pems: Iterable<string | null | undefined>,
): Date | undefined {
    let end: Date | undefined;
    for (const pem of pems) {
        if (!pem) continue;
        const { notAfter } = parseX509Certificate(pem);
        if (!end || notAfter < end) end = notAfter;
    }
    return end;
}

/**
 * The `notAfter` of a signing certificate created at `now` with a validity of
 * `validityDays`, but no later than the issuing CA certificate: a leaf that
 * outlives its CA fails path validation once the CA has expired. A CA
 * certificate that has already expired does not shorten it; such a chain
 * fails validation anyway.
 */
export function signingCertificateNotAfter(
    now: Date,
    validityDays: number,
    caCertificatePem?: string | null,
): Date {
    const requested = new Date(now.getTime() + validityDays * DAY_MS);
    const caEnd = certificateChainValidityEnd([caCertificatePem]);
    return caEnd && caEnd > now && caEnd < requested ? caEnd : requested;
}
