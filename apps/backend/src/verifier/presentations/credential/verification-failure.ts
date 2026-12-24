/**
 * Shared verification-failure taxonomy.
 *
 * The failure classification originates in {@link CredentialChainValidationService.validateChain}
 * (`ChainValidationResult.error`) and is therefore common to every credential
 * format — mDOC (ISO 18013-5) and SD-JWT-VC alike — and to every trust-list
 * format (LoTE JSON and ETSI TS 119 612 XML). The list/credential format only
 * matters at the load/parse boundary; the trust decision runs on the normalized
 * trust store. Keep this module free of format-specific imports.
 */

/**
 * Machine-readable classification of why a credential verification failed.
 * Surfaced as the `error` code so relying parties can branch on it without
 * parsing prose.
 */
export type VerificationFailureType =
    | "signature_invalid"
    | "no_trust_chain_to_root"
    | "trust_chain_not_trusted"
    | "trust_list_unavailable"
    | "certificate_expired"
    | "certificate_revoked"
    | "x5c_missing"
    | "credential_revoked"
    | "credential_suspended"
    | "verification_error";

// Kept apart from issuer/status-list/domain/status-value.ts so that the
// verifier does not depend on the issuer.
/** Token Status List status `0x01` (INVALID): revoked. */
const STATUS_INVALID = 1;
/** Token Status List status `0x02` (SUSPENDED). */
const STATUS_SUSPENDED = 2;

/**
 * Failure type of a credential whose status list entry is not Valid:
 * `credential_revoked` for INVALID (`0x01`), which the relying party should
 * treat as final, `credential_suspended` for SUSPENDED (`0x02`), which may
 * become Valid again, and `verification_error` for the application-specific
 * and unassigned values, whose meaning EUDIPLO does not know (Token Status
 * List Section 7.1).
 */
export function statusFailureType(status: number): VerificationFailureType {
    switch (status) {
        case STATUS_INVALID:
            return "credential_revoked";
        case STATUS_SUSPENDED:
            return "credential_suspended";
        default:
            return "verification_error";
    }
}

/**
 * Map a {@link ChainValidationResult.error} code to a stable failure type.
 * Unknown/absent codes fall back to the generic `verification_error`.
 */
export function mapChainErrorToFailureType(
    errorCode?: string,
): VerificationFailureType {
    switch (errorCode) {
        case "x5c_required":
            return "x5c_missing";
        case "chain_build_failed":
        case "certificate_path_invalid":
            return "no_trust_chain_to_root";
        case "no_trusted_entity_match":
            return "trust_chain_not_trusted";
        case "trust_list_unavailable":
            return "trust_list_unavailable";
        case "certificate_expired":
            return "certificate_expired";
        case "certificate_revoked":
            return "certificate_revoked";
        // A CRL of the issuer's certificate path that cannot be fetched,
        // used or verified, or not within the deadline, under a strict
        // status check. Reported like an unavailable trust or status list:
        // a verifier-side problem, not a fault of the credential.
        case "certificate_revocation_unavailable":
            return "trust_list_unavailable";
        default:
            return "verification_error";
    }
}

/**
 * Whether the presentation was at fault, not the verifier, which could not
 * load a trust list, status list or certificate revocation list.
 */
export function isPresentationFault(type: VerificationFailureType): boolean {
    return type !== "trust_list_unavailable";
}

/**
 * Log level of a verification failure: a refusal is a warning, a list that
 * could not be loaded an error.
 */
export function failureLogLevel(type: VerificationFailureType): FailureLevel {
    return isPresentationFault(type) ? "warn" : "error";
}

export type FailureLevel = "warn" | "error";

/**
 * Short, user-facing message for a failure type. Intended for the DC API /
 * `direct_post` response and `session.errorReason` — safe to show in a UI. The
 * verbose reason (certificate subjects, thumbprints, configured lists) stays in
 * logs/audit only.
 */
export function shortVerificationMessage(
    failureType?: VerificationFailureType,
): string {
    switch (failureType) {
        case "signature_invalid":
            return "The credential signature is invalid.";
        case "no_trust_chain_to_root":
            return "The credential issuer does not chain to a trusted root.";
        case "trust_chain_not_trusted":
            return "The credential issuer is not in the trusted list.";
        case "trust_list_unavailable":
            return "The trusted list, a status list or a certificate revocation list could not be loaded, so the credential could not be validated.";
        case "certificate_expired":
            return "The credential issuer certificate is expired or not yet valid.";
        case "certificate_revoked":
            return "The credential issuer certificate has been revoked.";
        case "x5c_missing":
            return "The credential is missing its issuer certificate chain.";
        case "credential_revoked":
            return "The credential has been revoked.";
        case "credential_suspended":
            return "The credential is suspended.";
        default:
            return "The credential could not be verified.";
    }
}

/** Caller-facing view of a verification failure, shared by all presentation flows. */
interface VerificationFailureDetails {
    /** Stable code for `failureCode` and the outcome's `error` fields. */
    code: VerificationFailureType;
    /** Short message, safe to show in a UI. */
    message: string;
    /** Verbose reason for logs/audit only. */
    verbose?: string;
}

/**
 * Structured code and short message of a verification failure. An unknown
 * failure type falls back to the generic `verification_error`.
 */
export function verificationFailureDetails(
    failureType?: VerificationFailureType,
    verboseReason?: string,
): VerificationFailureDetails {
    return {
        code: failureType ?? "verification_error",
        message: shortVerificationMessage(failureType),
        verbose: verboseReason,
    };
}
