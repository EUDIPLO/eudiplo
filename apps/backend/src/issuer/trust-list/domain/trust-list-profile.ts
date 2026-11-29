import {
    DEFAULT_TRUST_LIST_PROFILE,
    TRUST_LIST_PROFILE_IDENTIFIERS,
    type TrustListProfile,
    type TrustListProfileIdentifiers,
} from "@eudiplo/config-format/trust-list-profile.js";

/** The identifiers an `eaa-providers` list may publish instead of the defaults. */
export type TrustListIdentifierOverrides = Partial<TrustListProfileIdentifiers>;

/**
 * The identifiers a list publishes: those of its profile, with the
 * `identifiers` of an `eaa-providers` list in place of the defaults. Other
 * profiles publish their annex's identifiers only.
 */
export function trustListIdentifiers(
    profile: TrustListProfile,
    overrides: TrustListIdentifierOverrides | undefined | null,
): TrustListProfileIdentifiers {
    const defaults = TRUST_LIST_PROFILE_IDENTIFIERS[profile];
    if (profile !== "eaa-providers" || !overrides) return { ...defaults };
    return {
        loteType: overrides.loteType ?? defaults.loteType,
        statusDeterminationApproach:
            overrides.statusDeterminationApproach ??
            defaults.statusDeterminationApproach,
        schemeTypeCommunityRules:
            overrides.schemeTypeCommunityRules ??
            defaults.schemeTypeCommunityRules,
        issuanceServiceType:
            overrides.issuanceServiceType ?? defaults.issuanceServiceType,
        revocationServiceType:
            overrides.revocationServiceType ?? defaults.revocationServiceType,
    };
}

/** The parts of a stored list that say whether it publishes wallet providers. */
export interface StoredTrustListProfile {
    profile?: TrustListProfile | null;
    entityConfig?: readonly unknown[] | null;
}

/**
 * Whether a stored list publishes wallet providers: a wallet providers list,
 * or a list of 10.x that still mixes them with attestation providers.
 */
export function publishesWalletProviders(
    list: StoredTrustListProfile,
): boolean {
    return (
        list.profile === "wallet-providers" ||
        (list.entityConfig ?? []).some(
            (entity) =>
                (entity as { providerType?: unknown } | null)?.providerType ===
                "wallet-provider",
        )
    );
}

/**
 * Whether saving the list with `profile` (default when unset) takes the
 * wallet providers it publishes away: wallet and key attestations that the
 * issuance configuration checks against it would then all fail.
 */
export function takesWalletProviders(
    stored: StoredTrustListProfile,
    profile: TrustListProfile | undefined,
): boolean {
    return (
        (profile ?? DEFAULT_TRUST_LIST_PROFILE) !== "wallet-providers" &&
        publishesWalletProviders(stored)
    );
}
