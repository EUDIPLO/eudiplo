/**
 * The certificate chain that signs a status list token has expired: a token
 * signed now could not be valid at any time.
 */
export class StatusListSigningCertificateExpired extends Error {
    constructor(readonly certificateEnd: Date) {
        super(
            `The certificate chain that signs the status list expired on ${certificateEnd.toISOString()}. Rotate the key chain or renew its certificate.`,
        );
        this.name = "StatusListSigningCertificateExpired";
    }
}

/**
 * The `exp` of a status list token signed at `now`: `now + ttl`, but no later
 * than the end of the signing certificate chain's validity. Verifiers check
 * the token without a trusted timestamp, so it must not stay valid after its
 * certificate. Unlike a credential, a status list token is signed again on
 * the next request after it expires, so a shorter token loses nothing.
 *
 * @param now Epoch seconds
 * @param ttl Seconds
 * @param certificateEnd End of the signing chain's validity, if known
 * @returns Epoch seconds, always after `now`
 * @throws StatusListSigningCertificateExpired when the chain has expired
 */
export function statusListTokenExpiry(
    now: number,
    ttl: number,
    certificateEnd: Date | undefined,
): number {
    const exp = now + ttl;
    if (!certificateEnd) return exp;
    const end = Math.floor(certificateEnd.getTime() / 1000);
    if (end <= now)
        throw new StatusListSigningCertificateExpired(certificateEnd);
    return Math.min(exp, end);
}
