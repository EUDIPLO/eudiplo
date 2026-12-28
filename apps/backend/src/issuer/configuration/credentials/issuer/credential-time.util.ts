import { DEFAULT_CREDENTIAL_TIME_GRANULARITY_SECONDS } from "../domain/credential-lifetime.js";

/**
 * Issuance time rounded down and expiry rounded up, so validity never shrinks.
 *
 * @param granularitySeconds The configuration's `timeGranularity`; the hour
 * when it sets none
 */
export function roundedCredentialValidity(
    lifeTimeSeconds: number,
    granularitySeconds: number | null | undefined,
    nowMs = Date.now(),
): { issuedAt: number; expiresAt: number } {
    const now = Math.floor(nowMs / 1000);
    const g = granularitySeconds ?? DEFAULT_CREDENTIAL_TIME_GRANULARITY_SECONDS;
    return {
        issuedAt: Math.floor(now / g) * g,
        expiresAt: Math.ceil((now + lifeTimeSeconds) / g) * g,
    };
}

/**
 * Keeps a rounded credential validity inside the signing certificate's validity,
 * as ISO 18013-5 requires the MSO signed date to lie within it. Clamping to the
 * certificate bounds leaks nothing, since the certificate travels with the
 * credential. Throws when the certificate is not valid right now.
 */
export function clampCredentialValidityToCertificate(
    validity: { issuedAt: number; expiresAt: number },
    certificate: { notBefore: Date; notAfter: Date },
    nowMs = Date.now(),
): { issuedAt: number; expiresAt: number } {
    const notBefore = Math.ceil(certificate.notBefore.getTime() / 1000);
    const notAfter = Math.floor(certificate.notAfter.getTime() / 1000);
    const now = Math.floor(nowMs / 1000);

    if (now < notBefore || now > notAfter) {
        throw new Error(
            `Signing certificate is not valid at issuance time (${new Date(nowMs).toISOString()}); validity is ${certificate.notBefore.toISOString()} to ${certificate.notAfter.toISOString()}`,
        );
    }

    return {
        issuedAt: Math.max(validity.issuedAt, notBefore),
        expiresAt: Math.min(validity.expiresAt, notAfter),
    };
}
