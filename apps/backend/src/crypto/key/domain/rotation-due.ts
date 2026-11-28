const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/**
 * Time a rotation is started ahead of the moment the active certificate can
 * no longer cover the longest signed lifetime: one run of the daily rotation
 * check, plus the hour by which credential expiry is rounded up.
 */
export const ROTATION_TAIL_MARGIN_MS = DAY_MS + HOUR_MS;

export interface RotationDueInput {
    now: Date;
    /** Creation or last rotation of the key chain. */
    lastRotation: Date;
    intervalDays?: number | null;
    /** End of the active certificate chain's validity. */
    activeCertificateEnd?: Date;
    /**
     * End of the certificate chain a rotation at `now` would create: the
     * configured certificate validity, capped by the CA certificate.
     */
    newCertificateEnd: Date;
    /**
     * Longest lifetime in seconds of what the key chain signs, such as the
     * `lifeTime` of the credential configurations that use it; undefined
     * when none configures one.
     */
    longestSignedLifetimeSeconds?: number;
}

export interface RotationDue {
    due: boolean;
    /**
     * `interval`: `intervalDays` have passed. `tail`: the active certificate
     * has less validity left than the longest signed lifetime needs.
     */
    reason?: "interval" | "tail";
    /**
     * The active certificate cannot cover the longest signed lifetime any
     * more, and a new certificate could not either: rotating does not help,
     * the configuration has to change.
     */
    uncoveredTail: boolean;
}

/**
 * Whether a key chain with rotation enabled is due for rotation.
 *
 * A signing certificate has to outlive everything its key signs: verifiers
 * check an attestation without a trusted timestamp, against the certificate
 * as it is when they check. The key therefore stops signing once its
 * certificate has less than the longest signed lifetime left, which makes the
 * usage period of a key `min(intervalDays, certificate validity - longest
 * lifetime)`. The rotation is due at the end of that usage period, not when
 * the certificate expires.
 */
export function rotationDue(input: RotationDueInput): RotationDue {
    const {
        now,
        lastRotation,
        intervalDays,
        activeCertificateEnd,
        newCertificateEnd,
        longestSignedLifetimeSeconds,
    } = input;

    const intervalDue =
        !!intervalDays &&
        now.getTime() >= lastRotation.getTime() + intervalDays * DAY_MS;

    if (longestSignedLifetimeSeconds !== undefined && activeCertificateEnd) {
        const needed =
            longestSignedLifetimeSeconds * 1000 + ROTATION_TAIL_MARGIN_MS;
        const activeLeft = activeCertificateEnd.getTime() - now.getTime();
        if (activeLeft < needed) {
            const newLeft = newCertificateEnd.getTime() - now.getTime();
            if (newLeft < needed) {
                return intervalDue
                    ? { due: true, reason: "interval", uncoveredTail: true }
                    : { due: false, uncoveredTail: true };
            }
            return {
                due: true,
                reason: intervalDue ? "interval" : "tail",
                uncoveredTail: false,
            };
        }
    }

    return intervalDue
        ? { due: true, reason: "interval", uncoveredTail: false }
        : { due: false, uncoveredTail: false };
}
