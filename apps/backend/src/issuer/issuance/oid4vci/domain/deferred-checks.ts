/**
 * Outcome of the checks a deferred transaction passed before it was
 * deferred, shown to the approver. Only outcomes, no claim values.
 */
export interface DeferredChecks {
    /** A key proof was verified (`verified`), or the configuration needs none. */
    keyProof: "verified" | "not_required";
    /** The key proof carried a verified key attestation (wallet unit). */
    keyAttestation: "verified" | "none";
    /** The token request carried a wallet attestation that was accepted. */
    walletAttestation: "verified" | "none";
    /** A presentation (for example of a PID) was verified during issuance. */
    presentation: "verified" | "none";
}

/** What the checks are derived from. */
export interface DeferredCheckInput {
    holderKeyProven: boolean;
    keyAttestationVerified: boolean;
    /** The session holds the key of an accepted wallet attestation. */
    walletAttestationAccepted: boolean;
    /** Number of credentials presented and verified in the session. */
    presentedCredentials: number;
}

export function deferredChecks(input: DeferredCheckInput): DeferredChecks {
    return {
        keyProof: input.holderKeyProven ? "verified" : "not_required",
        keyAttestation: input.keyAttestationVerified ? "verified" : "none",
        walletAttestation: input.walletAttestationAccepted
            ? "verified"
            : "none",
        presentation: input.presentedCredentials > 0 ? "verified" : "none",
    };
}
