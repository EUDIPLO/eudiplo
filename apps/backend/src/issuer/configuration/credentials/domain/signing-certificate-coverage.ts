/**
 * Credentials are signed without a trusted timestamp, so verifiers check them
 * against the signing certificate chain as it is when they check, and must
 * not rely on `iat`. A credential must therefore never be valid after its
 * signing certificate chain expires: once the certificate expired, the only
 * way to accept the credential would be to trust `iat`, and a leaked old key
 * could then sign backdated credentials.
 */

/**
 * The credential's configured lifetime would end after the signing
 * certificate chain expires. The key chain has to be rotated, or the
 * lifetime shortened; the expiry is not shortened silently.
 */
export class CredentialOutlivesSigningCertificate extends Error {
    constructor(
        readonly keyChainId: string,
        /** Epoch seconds. */
        readonly expiresAt: number,
        readonly certificateEnd: Date,
    ) {
        super(
            `The credential would be valid until ${new Date(expiresAt * 1000).toISOString()}, after the certificate chain of key chain ${JSON.stringify(keyChainId)} expires (${certificateEnd.toISOString()}). Rotate the key chain, or shorten the lifeTime of the credential configuration.`,
        );
        this.name = "CredentialOutlivesSigningCertificate";
    }
}

/**
 * The expiry to issue, within the validity of the signing certificate chain.
 *
 * @param expiresAt The expiry, epoch seconds
 * @param certificateEnd End of the signing certificate chain's validity;
 * undefined when the key chain has no certificate to check against
 * @param options.configured True when the expiry follows from the
 * configuration's `lifeTime`: such an expiry is never shortened. Otherwise,
 * for a default or derived expiry, it is capped at the certificate's end.
 * @param options.now Epoch seconds, default the current time
 * @throws CredentialOutlivesSigningCertificate when a configured expiry ends
 * after the certificate chain, or when the certificate chain has already
 * expired, so that capping would issue an expired credential
 */
export function credentialExpiryWithinCertificate(
    expiresAt: number,
    certificateEnd: Date | undefined,
    options: { configured: boolean; keyChainId: string; now?: number },
): number {
    if (!certificateEnd) return expiresAt;
    const end = Math.floor(certificateEnd.getTime() / 1000);
    if (expiresAt <= end) return expiresAt;
    const now = options.now ?? Math.floor(Date.now() / 1000);
    if (options.configured || end <= now) {
        throw new CredentialOutlivesSigningCertificate(
            options.keyChainId,
            expiresAt,
            certificateEnd,
        );
    }
    return end;
}
