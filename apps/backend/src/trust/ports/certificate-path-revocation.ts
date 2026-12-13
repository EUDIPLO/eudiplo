import type * as x509 from "@peculiar/x509";

/** Revocation status of one certificate of a certificate path. */
export interface CertificateRevocationStatus {
    /**
     * Whether the certificate was checked and is not revoked. `false`
     * without `revokedAt` means the status could not be determined.
     */
    isValid: boolean;
    /** If revoked, the revocation date */
    revokedAt?: Date;
    /** If revoked, the reason code */
    reason?: string;
    /** Why the status could not be determined */
    error?: string;
}

/**
 * Checks a certificate of a path against the revocation data published by
 * the CA that issued it, for example the CRLs its CRL distribution points
 * name (RFC 5280, section 6.3). The revocation data must be signed by
 * `issuer`.
 *
 * Status that cannot be determined resolves with `isValid: false` and an
 * `error`. The verifier treats a rejected check the same way, as a status
 * that could not be determined, never as a pass.
 */
export interface CertificatePathRevocation {
    checkRevocation(
        cert: x509.X509Certificate,
        issuer: x509.X509Certificate,
    ): Promise<CertificateRevocationStatus>;
}

export const CERTIFICATE_PATH_REVOCATION = Symbol(
    "CERTIFICATE_PATH_REVOCATION",
);
