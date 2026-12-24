/**
 * The `reason` texts of the event register. The register is never pruned, so
 * it keeps no text that came with a request: a message of an error can quote
 * a token claim, a name or whatever else a wallet, a claim source or an
 * operator sent. {@link EventReason} makes the compiler refuse a plain
 * string; the original text goes to `diagnosis` of the event.
 */
export const EVENT_REASONS = {
    authenticSourceFailed: "The sign-in at the authentic source failed",
    claimSourceFailed: "The claim source call failed",
    deferralNotEncrypted: "The deferral could not be encrypted for the wallet",
    deferredMarkedFailed: "The transaction was marked as failed",
    internalError: "Internal error",
    presentationCancelled: "The presentation session is cancelled",
    presentationExpired: "The presentation session is expired",
    presentationNotVerified: "The presentation could not be verified",
    resultNotDelivered: "The result could not be delivered",
    signingFailed: "Signing the credential failed",
    walletAttestationRefused: "The wallet attestation was refused",
    walletError: "The wallet returned an error",
} as const;

/** Reasons of a refused wallet request by its OAuth or OID4VCI error code. */
const REJECTION_REASONS = {
    credential_request_denied: "The credential request was denied",
    invalid_authorization_details: "The authorization details were refused",
    invalid_client: "The client authentication was refused",
    invalid_credential_request: "The credential request was refused",
    invalid_dpop_proof: "The DPoP proof was refused",
    invalid_encryption_parameters: "The encryption parameters were refused",
    invalid_grant: "The grant was refused",
    invalid_nonce: "The nonce of the key proof was refused",
    invalid_proof: "The key proof was refused",
    invalid_request: "The request was malformed or not allowed",
    invalid_scope: "The scope was refused",
    invalid_tx_code: "The transaction code was refused",
    server_error: "The issuer could not process the request",
    unauthorized_client: "The client may not use this grant type",
    unknown_credential_configuration:
        "The credential configuration is not available",
    unknown_credential_identifier: "The credential identifier is unknown",
    unsupported_grant_type: "The grant type is not supported",
} as const;

const REFUSED = "The request was refused";

/** Text that passed {@link configuredReason}. */
export type ConfiguredReason = string & {
    readonly __configured: unique symbol;
};

/** A `reason` the event register accepts. */
export type EventReason =
    | (typeof EVENT_REASONS)[keyof typeof EVENT_REASONS]
    | (typeof REJECTION_REASONS)[keyof typeof REJECTION_REASONS]
    | typeof REFUSED
    | ConfiguredReason;

/**
 * Accepts a text EUDIPLO composed from its own words, the tenant's
 * configuration (claim paths, accepted values) or an error of a service of
 * the operator that concerns no person. Never for text that came with a
 * wallet request, a claim source answer or an API call.
 */
export function configuredReason(text: string): ConfiguredReason {
    return text as ConfiguredReason;
}

/** The reason of a refused wallet request; a code not listed gets a general one. */
export function rejectionReason(code: string): EventReason {
    return Object.hasOwn(REJECTION_REASONS, code)
        ? REJECTION_REASONS[code as keyof typeof REJECTION_REASONS]
        : REFUSED;
}
