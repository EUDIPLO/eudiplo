import type * as x509 from "@peculiar/x509";
import { CertificateChainTooLong } from "../../shared/utils/certificate-chain-length.util.js";
import { CertificatePathLimitExceeded } from "../../shared/utils/certificate-path.util.js";
import {
    assertCertificatePathConstraints,
    CertificatePathConstraintViolation,
} from "../../shared/utils/certificate-path-constraints.util.js";
import {
    certificateValidityAt,
    formatCertificateDate,
    type ValidityPeriod,
} from "../../shared/utils/certificate-validity.util.js";

/** Where a certificate sits in the path of a wallet or key attestation. */
export type AttestationCertificatePosition =
    | "signing"
    | "intermediate"
    | "trust list";

const positionNames: Record<AttestationCertificatePosition, string> = {
    signing: "Signing certificate",
    intermediate: "Intermediate certificate",
    "trust list": "Trust list certificate",
};

/**
 * A certificate of a wallet or key attestation's path, from the certificate
 * that signs the attestation to the one listed in the wallet-provider trust
 * list, is outside its validity period at the time of the check. The same
 * for the path of the attestation's status list, from the certificate that
 * signs the list to the provider's status list signer.
 *
 * The message names the certificate by its place in the path and gives its
 * period, not its subject: it reaches the wallet as an OAuth
 * `error_description`, which must not carry characters a subject may hold.
 */
export class AttestationCertificateNotValid extends Error {
    constructor(
        readonly position: AttestationCertificatePosition,
        readonly validity: "expired" | "not_yet_valid",
        readonly period: ValidityPeriod,
        readonly checkedAt: Date,
    ) {
        const checked = `checked at ${formatCertificateDate(checkedAt)}`;
        super(
            validity === "expired"
                ? `${positionNames[position]} has expired (notAfter ${formatCertificateDate(period.notAfter)}, ${checked})`
                : `${positionNames[position]} is not yet valid (notBefore ${formatCertificateDate(period.notBefore)}, ${checked})`,
        );
        this.name = "AttestationCertificateNotValid";
    }
}

/**
 * A certificate of a wallet or key attestation's path, or of the path of its
 * status list, breaks a constraint of RFC 5280 section 6.1.4 that
 * {@link assertCertificatePathConstraints} checks: a certificate above the
 * signing certificate is no CA, does not assert keyCertSign, or has more CA
 * certificates below it than its pathLenConstraint allows, or a certificate
 * carries a critical extension EUDIPLO does not process.
 *
 * As {@link AttestationCertificateNotValid}, the message names the
 * certificate by its place in the path, not by its subject: it reaches the
 * wallet as an OAuth `error_description`. The violation with the subject is
 * the `cause`.
 */
export class AttestationCertificatePathConstraintViolation extends Error {
    constructor(
        readonly position: AttestationCertificatePosition,
        readonly reason: string,
        options?: { cause?: CertificatePathConstraintViolation },
    ) {
        super(
            `${positionNames[position]} breaks a certificate path constraint: ${reason}`,
            options,
        );
        this.name = "AttestationCertificatePathConstraintViolation";
    }
}

/**
 * Whether `error` rejects the certificate chain of a wallet or key
 * attestation, or of its status list, for a reason the wallet may read: a
 * certificate outside its validity period ({@link AttestationCertificateNotValid}),
 * a certificate that breaks an RFC 5280 path constraint
 * ({@link AttestationCertificatePathConstraintViolation}), an `x5c` with too
 * many certificates ({@link CertificateChainTooLong}), or a path that cannot
 * be built within the path limits ({@link CertificatePathLimitExceeded}). No
 * message names a subject, URL or address.
 */
export function isAttestationChainRejection(
    error: unknown,
): error is
    | AttestationCertificateNotValid
    | AttestationCertificatePathConstraintViolation
    | CertificateChainTooLong
    | CertificatePathLimitExceeded {
    return (
        error instanceof AttestationCertificateNotValid ||
        error instanceof AttestationCertificatePathConstraintViolation ||
        error instanceof CertificateChainTooLong ||
        error instanceof CertificatePathLimitExceeded
    );
}

/**
 * Check the validity period of every certificate an attestation's trust
 * rests on: the signing certificate, the intermediates and the certificate
 * listed in the trust list, both ends of each period included
 * ({@link certificateValidityAt}). Certificates above the listed one, such
 * as the issuer of a pinned signing certificate, are not part of the trust
 * decision and are not checked.
 * @param path The certificate path, signing certificate first
 * @param listedIndex Index in `path` of the certificate listed in the trust
 * list: 0 for a pinned signing certificate, the last for a CA
 * @param now The time to check at
 * @throws AttestationCertificateNotValid for the first certificate outside
 * its period, from the signing certificate up
 */
export function assertAttestationPathValidAt(
    path: readonly ValidityPeriod[],
    listedIndex: number,
    now: Date,
): void {
    for (let index = 0; index <= listedIndex; index++) {
        const { notBefore, notAfter } = path[index];
        const validity = certificateValidityAt({ notBefore, notAfter }, now);
        if (validity === "valid") continue;
        throw new AttestationCertificateNotValid(
            positionAt(index, listedIndex),
            validity,
            { notBefore, notAfter },
            now,
        );
    }
}

/** The place of the certificate at `index` in a path listed at `listedIndex`. */
function positionAt(
    index: number,
    listedIndex: number,
): AttestationCertificatePosition {
    if (index === 0) return "signing";
    return index === listedIndex ? "trust list" : "intermediate";
}

/**
 * Check the RFC 5280 constraints ({@link assertCertificatePathConstraints})
 * of the certificates an attestation's trust rests on: from the signing
 * certificate up to and including the certificate listed in the trust list.
 * Every certificate above the signing certificate issues the one below it,
 * so it must be a CA with keyCertSign and a pathLenConstraint the path
 * keeps. Certificates above the listed one, such as the issuer of a pinned
 * signing certificate, are not part of the trust decision and are not
 * checked: for a pinned signing certificate, only its critical extensions
 * are.
 * @param path The certificate path, signing certificate first
 * @param listedIndex Index in `path` of the certificate listed in the trust
 * list: 0 for a pinned signing certificate, the last for a CA
 * @throws AttestationCertificatePathConstraintViolation for the first
 * certificate, from the signing certificate up, that breaks a constraint
 */
export function assertAttestationPathConstraints(
    path: readonly x509.X509Certificate[],
    listedIndex: number,
): void {
    try {
        assertCertificatePathConstraints(path.slice(0, listedIndex + 1));
    } catch (error) {
        if (!(error instanceof CertificatePathConstraintViolation)) throw error;
        throw new AttestationCertificatePathConstraintViolation(
            positionAt(error.index, listedIndex),
            error.reason,
            { cause: error },
        );
    }
}
