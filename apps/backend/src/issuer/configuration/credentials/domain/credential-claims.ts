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
    /**
     * When the data the claims rest on stops being valid (`valid_until` of
     * the answer): the credential expires then at the latest.
     */
    validUntil?: Date;
    /** Deferred by the subject-binding check, not by the source. */
    heldForReview?: boolean;
}

/** The answer of a remote source with what its evidence needs. */
export interface RemoteCredentialClaimsResult extends CredentialClaimsResult {
    /** The answer as received, for its digest in the event register. */
    raw?: unknown;
    /**
     * When the source retrieved the data (`retrieved_at` of the answer);
     * undefined when it gave none or an invalid one.
     */
    retrievedAt?: Date;
    /** The answer carried a `retrieved_at` that is not an RFC 3339 time. */
    invalidRetrievedAt?: boolean;
}

export type CredentialClaimsResolutionErrorCode =
    | "credential_configuration_not_found"
    | "attribute_provider_not_found"
    | "provider_required"
    /** A dynamic source answered without claims for the configuration. */
    | "claims_missing"
    /** Claim source rules found no usable value for a required claim. */
    | "claims_unavailable"
    /** The source's `valid_until` is not an RFC 3339 time. */
    | "valid_until_invalid";

export class CredentialClaimsResolutionError extends Error {
    constructor(
        readonly code: CredentialClaimsResolutionErrorCode,
        message: string,
    ) {
        super(message);
        this.name = "CredentialClaimsResolutionError";
    }
}

/**
 * The attribute provider or offer webhook did not answer usably. The message
 * names no host and is meant for the wallet and the operator.
 */
export class CredentialClaimsSourceFailed extends Error {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "CredentialClaimsSourceFailed";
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
