type CredentialProofType = "jwt" | "attestation";

export interface ResolvedCredentialProofs {
    proofType: CredentialProofType;
    values: string[];
}

export class CredentialProofResolutionError extends Error {
    constructor(
        message: string,
        /** The OID4VCI error the wallet gets (OpenID4VCI 1.0 Section 8.3.1.2). */
        readonly code:
            | "invalid_proof"
            | "invalid_credential_request" = "invalid_proof",
    ) {
        super(message);
        this.name = "CredentialProofResolutionError";
    }
}

export class ResolveCredentialProofs {
    /**
     * The key proofs of a credential request. A configuration that needs no
     * key proof (`requiresKeyProof`) publishes no `proof_types_supported`,
     * so `proofs` is optional for it (OpenID4VCI 1.0 Section 8.2). Proofs a
     * wallet sends anyway are ignored, not verified: they bind nothing, and
     * ignoring them keeps them from deciding how many credentials are issued
     * or consuming a nonce. Returns undefined then.
     *
     * A request gets one credential per JWT proof, so it may carry at most
     * `batchSize` of them, the published `batch_size` (Section 12.2.4), and
     * none twice: checked here, before a proof is verified or a nonce used.
     */
    execute(
        proofs: unknown,
        options: { required: boolean; batchSize?: number },
    ): ResolvedCredentialProofs | undefined {
        if (!options.required) return undefined;
        const proofRecord =
            typeof proofs === "object" && proofs !== null
                ? (proofs as Record<string, unknown>)
                : undefined;
        const jwtProofs = proofRecord?.jwt;
        const attestationProofs = proofRecord?.attestation;
        const validJwtProofs = Array.isArray(jwtProofs)
            ? jwtProofs.filter(
                  (proof): proof is string => typeof proof === "string",
              )
            : [];
        const validAttestationProofs = Array.isArray(attestationProofs)
            ? attestationProofs.filter(
                  (proof): proof is string => typeof proof === "string",
              )
            : [];
        const hasJwtProofs = validJwtProofs.length > 0;
        const hasAttestationProofs = validAttestationProofs.length > 0;

        if (hasJwtProofs && hasAttestationProofs) {
            throw new CredentialProofResolutionError(
                "Credential request must include exactly one supported proof type (jwt or attestation)",
            );
        }
        if (hasJwtProofs) {
            const limit = Math.max(options.batchSize ?? 1, 1);
            if (validJwtProofs.length > limit) {
                throw new CredentialProofResolutionError(
                    `The request contains ${validJwtProofs.length} key proofs; at most ${limit} can be sent in one request`,
                    "invalid_credential_request",
                );
            }
            if (new Set(validJwtProofs).size !== validJwtProofs.length) {
                throw new CredentialProofResolutionError(
                    "The request contains the same key proof more than once",
                );
            }
            return { proofType: "jwt", values: validJwtProofs };
        }
        if (hasAttestationProofs) {
            if (validAttestationProofs.length !== 1) {
                throw new CredentialProofResolutionError(
                    "Attestation proof type requires exactly one key attestation JWT",
                );
            }
            return { proofType: "attestation", values: validAttestationProofs };
        }

        throw new CredentialProofResolutionError(
            "The proofs parameter is missing or does not contain supported proof types (jwt, attestation)",
        );
    }
}
