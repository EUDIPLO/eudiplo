/** Validity of an mDOC whose configuration sets no `lifeTime`: one year. */
export const DEFAULT_MDOC_LIFETIME_SECONDS = 365 * 24 * 60 * 60;

/**
 * Longest credential lifetime an offer may set at all, one hundred years:
 * also an SD-JWT VC without `lifeTime` gets an expiry `Date` can represent.
 */
export const MAX_OFFER_CREDENTIAL_LIFETIME_SECONDS = 100 * 365 * 24 * 60 * 60;

/**
 * Granularity in seconds of the issuance and expiry time of a credential whose
 * configuration sets no `timeGranularity`, so that batch credentials are not
 * linkable by them (RFC 9901 Section 10.1).
 */
export const DEFAULT_CREDENTIAL_TIME_GRANULARITY_SECONDS = 3600;

/**
 * Coarsest `timeGranularity` a configuration may set: a key chain is rotated
 * early enough for an expiry rounded up by at most this
 * (`ROTATION_TAIL_MARGIN_MS`).
 */
export const MAX_CREDENTIAL_TIME_GRANULARITY_SECONDS = 3600;

/** Where the lifetime a credential is issued with comes from. */
type CredentialLifetimeSource = "offer" | "configuration" | "default";

/** The lifetime a credential is issued with, before rounding and caps. */
export interface CredentialLifetime {
    /** Seconds from issuance; undefined issues an SD-JWT VC without `exp`. */
    seconds?: number;
    source?: CredentialLifetimeSource;
}

interface LifetimeConfiguration {
    lifeTime?: number | null;
    /** Absent only in partial configurations, which are not mDOC. */
    config?: { format: string };
}

const MSO_MDOC = "mso_mdoc";

/**
 * The lifetime a configuration issues without an offer lifetime: its
 * `lifeTime`, else one year for mDOC (which needs a `validUntil`); an SD-JWT
 * VC without `lifeTime` has none.
 */
function configuredLifetime(
    configuration: LifetimeConfiguration,
): CredentialLifetime {
    if (configuration.lifeTime) {
        return { seconds: configuration.lifeTime, source: "configuration" };
    }
    if (configuration.config?.format === MSO_MDOC) {
        return { seconds: DEFAULT_MDOC_LIFETIME_SECONDS, source: "default" };
    }
    return {};
}

/**
 * The longest credential lifetime an offer may set for a configuration: the
 * shorter of its lifetime without an offer (see `configuredLifetime`) and the
 * `maxCredentialLifetimeSeconds` of its issuance policy. Undefined when
 * neither limits it (an SD-JWT VC without `lifeTime` and without such a
 * policy rule).
 */
export function longestOfferCredentialLifetime(
    configuration: LifetimeConfiguration,
    policyMaximumSeconds?: number,
): number | undefined {
    const configured = configuredLifetime(configuration).seconds;
    if (configured === undefined) return policyMaximumSeconds;
    if (policyMaximumSeconds === undefined) return configured;
    return Math.min(configured, policyMaximumSeconds);
}

/**
 * The lifetime a credential is issued with: the offer's lifetime when it set
 * one, but never longer than the configuration's lifetime at signing time
 * (it may have been shortened since the offer was created).
 */
export function effectiveCredentialLifetime(
    configuration: LifetimeConfiguration,
    offerSeconds?: number,
): CredentialLifetime {
    const configured = configuredLifetime(configuration);
    // Only a lifetime the offer could have set applies; anything else, such
    // as a value stored by hand, leaves the configured one.
    if (
        offerSeconds === undefined ||
        !Number.isSafeInteger(offerSeconds) ||
        offerSeconds < 1 ||
        offerSeconds > MAX_OFFER_CREDENTIAL_LIFETIME_SECONDS
    )
        return configured;
    if (configured.seconds !== undefined && configured.seconds <= offerSeconds)
        return configured;
    return { seconds: offerSeconds, source: "offer" };
}
