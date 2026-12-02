import type { SessionData } from "../../../../session/domain/session-data.js";
import type { AuthorizationIdentity } from "./authorization-identity.js";

export interface CredentialClaimsRequest {
    credentialConfigurationId: string;
    session: SessionData;
    identity?: AuthorizationIdentity;
    credentials?: unknown[];
    requireProvider?: boolean;
}

/** Polling interval in seconds suggested to the wallet when nothing else is. */
export const DEFAULT_DEFERRED_INTERVAL = 5;

export interface CredentialClaimsResult {
    claims?: Record<string, unknown>;
    deferred: boolean;
    interval?: number;
    /** Whether a remote source (attribute provider or offer webhook) answered. */
    remote?: boolean;
    /** Session ID the remote source's answer carried in `session`, if any. */
    session?: string;
    /** Deferred by the subject-binding check, not by the source. */
    heldForReview?: boolean;
}

export type CredentialClaimsResolutionErrorCode =
    | "credential_configuration_not_found"
    | "attribute_provider_not_found"
    | "provider_required"
    /** A dynamic source answered without claims for the configuration. */
    | "claims_missing";

export class CredentialClaimsResolutionError extends Error {
    constructor(
        readonly code: CredentialClaimsResolutionErrorCode,
        message: string,
    ) {
        super(message);
        this.name = "CredentialClaimsResolutionError";
    }
}

export interface CredentialClaimsProvider {
    /**
     * Resolves the claims of the one source that applies. Resolves undefined
     * only when no dynamic source applies; the static defaults are issued then.
     * @throws CredentialClaimsResolutionError
     * @throws SubjectBindingSessionMismatch when the answer is for another session
     */
    resolveClaims(
        request: CredentialClaimsRequest,
    ): Promise<CredentialClaimsResult | undefined>;
}

export const CREDENTIAL_CLAIMS_PROVIDER = Symbol("CREDENTIAL_CLAIMS_PROVIDER");
