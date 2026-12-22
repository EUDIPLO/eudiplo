/**
 * The status maintenance period of the attestations a credential follows
 * bounds its technical validity (TS3 1.5 section 2.4.3: "The technical
 * validity period of a PID SHALL end before the `client_status.exp` of the
 * WIA and the `key_storage_status.exp` of the KA"). Once the provider stops
 * maintaining an attestation's status, revocation chaining can no longer
 * revoke the credential, so the credential must have expired by then.
 */

/** Which attestation's maintenance period bounds the credential. */
export type MaintainedAttestation = "key" | "wallet";

/** The earliest end of the maintenance periods a credential follows. */
export interface MaintenancePeriodEnd {
    /** Epoch seconds; the credential must expire before it. */
    end: number;
    attestation: MaintainedAttestation;
}

const NO_VALIDITY: Record<MaintainedAttestation | "source", string> = {
    key: "The status maintenance period of the key attestation (key_storage_status.exp) leaves the credential no validity",
    wallet: "The status maintenance period of the wallet attestation (client_status.exp) leaves the credential no validity",
    source: "The claim source's valid_until, rounded down to the hour, leaves the credential no validity",
};

/**
 * The maintenance period, or the end of validity the claim source gave,
 * would leave the credential no validity: it has ended, or ends before the
 * credential could be valid for a second.
 */
export class CredentialLifetimeExhausted extends Error {
    constructor(readonly bound: MaintainedAttestation | "source") {
        super(NO_VALIDITY[bound]);
        this.name = "CredentialLifetimeExhausted";
    }
}

/**
 * The end of the maintenance periods that bound a credential, or undefined
 * when nothing bounds it. Only a configuration with `revokeWithWalletUnit`
 * follows its attestations after issuance; for the others, TS3 1.5 section
 * 2.4.3 lets the issuer choose the validity independently.
 *
 * @param keyAttestation The key attestation the credential follows
 * @param walletAttestation The wallet attestation it follows
 */
export function maintenancePeriodEnd(
    revokeWithWalletUnit: boolean | undefined,
    keyAttestation: { maintainedUntil?: number } | undefined,
    walletAttestation: { maintainedUntil?: number } | null | undefined,
): MaintenancePeriodEnd | undefined {
    if (!revokeWithWalletUnit) return undefined;
    const ends: MaintenancePeriodEnd[] = [];
    if (keyAttestation?.maintainedUntil !== undefined)
        ends.push({ end: keyAttestation.maintainedUntil, attestation: "key" });
    if (walletAttestation?.maintainedUntil !== undefined)
        ends.push({
            end: walletAttestation.maintainedUntil,
            attestation: "wallet",
        });
    return ends.reduce<MaintenancePeriodEnd | undefined>(
        (earliest, candidate) =>
            !earliest || candidate.end < earliest.end ? candidate : earliest,
        undefined,
    );
}

/**
 * The latest expiry a credential may have: one second before the end of the
 * maintenance period, so that it ends before it.
 *
 * @throws CredentialLifetimeExhausted when that is not after `now`
 */
function latestCredentialExpiry(
    bound: MaintenancePeriodEnd,
    nowSeconds = Math.floor(Date.now() / 1000),
): number {
    const latest = Math.floor(bound.end) - 1;
    if (latest <= nowSeconds)
        throw new CredentialLifetimeExhausted(bound.attestation);
    return latest;
}

/**
 * @throws CredentialLifetimeExhausted when the maintenance period leaves no
 * validity
 */
export function assertMaintenancePeriodOpen(
    bound: MaintenancePeriodEnd,
    nowSeconds = Math.floor(Date.now() / 1000),
): void {
    latestCredentialExpiry(bound, nowSeconds);
}

/**
 * A credential's expiry within its maintenance period bound.
 *
 * @param expiresAt The expiry the configuration gives, epoch seconds;
 * undefined for a credential without expiry, which then gets the bound
 * @returns The expiry to issue, undefined only without bound and expiry
 * @throws CredentialLifetimeExhausted when the bound leaves no validity
 */
export function boundCredentialExpiry(
    expiresAt: number | undefined,
    bound: MaintenancePeriodEnd | undefined,
    nowSeconds = Math.floor(Date.now() / 1000),
): number | undefined {
    if (!bound) return expiresAt;
    const latest = latestCredentialExpiry(bound, nowSeconds);
    return expiresAt === undefined ? latest : Math.min(expiresAt, latest);
}

/** Granularity of the end of validity a claim source gives, in seconds. */
const SOURCE_VALIDITY_GRANULARITY = 3600;

/**
 * The latest expiry the end of validity of a claim source (`valid_until`)
 * allows, in epoch seconds: rounded down to the hour, or to one second before
 * it for an end such as 23:59:59. Every credential of a batch carries it, so
 * a value of its own per person or request would link their presentations
 * (RFC 9901 Section 10.1).
 */
function latestSourceExpiry(validUntil: Date): number {
    const seconds = Math.floor(validUntil.getTime() / 1000);
    const hour =
        Math.floor((seconds + 1) / SOURCE_VALIDITY_GRANULARITY) *
        SOURCE_VALIDITY_GRANULARITY;
    return Math.min(hour, seconds);
}

/** Whether the claim source's end of validity, rounded down, is ahead or absent. */
export function sourceValidityOpen(
    validUntil: Date | undefined,
    nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
    return !validUntil || latestSourceExpiry(validUntil) > nowSeconds;
}

/** @throws CredentialLifetimeExhausted unless {@link sourceValidityOpen} */
export function assertSourceValidityOpen(
    validUntil: Date | undefined,
    nowSeconds = Math.floor(Date.now() / 1000),
): void {
    if (!sourceValidityOpen(validUntil, nowSeconds))
        throw new CredentialLifetimeExhausted("source");
}

/**
 * A credential's expiry within the end of validity its claim source gave
 * (`valid_until`), which is rounded down, so the credential never outlives it.
 *
 * @param expiresAt The expiry so far, epoch seconds; undefined for a
 * credential without expiry, which then gets the source's
 * @throws CredentialLifetimeExhausted when the source's end has passed
 */
export function expiryWithinSourceValidity(
    expiresAt: number | undefined,
    validUntil: Date | undefined,
    nowSeconds = Math.floor(Date.now() / 1000),
): number | undefined {
    if (!validUntil) return expiresAt;
    assertSourceValidityOpen(validUntil, nowSeconds);
    const latest = latestSourceExpiry(validUntil);
    return expiresAt === undefined ? latest : Math.min(expiresAt, latest);
}
