// The profile of a managed trust list (`profile` of a TrustList, v3) decides
// the identifiers its LoTE document (ETSI TS 119 602 V1.1.1) publishes and
// the entity fields it needs. Shared by the backend, the CLI, the Web Client
// and the TrustList v2 -> v3 migration.

/**
 * The profiles of a managed trust list:
 *
 * - `eaa-providers`: providers of electronic attestations of attributes. No
 *   ETSI document defines such a list, so its identifiers are EUDIPLO-defined
 *   defaults that a scheme or rulebook may replace (`identifiers`).
 * - `pid-providers`: providers of person identification data, ETSI TS 119 602
 *   Annex D.
 * - `wallet-providers`: wallet providers, ETSI TS 119 602 Annex E.
 */
export const TRUST_LIST_PROFILES = [
    "eaa-providers",
    "pid-providers",
    "wallet-providers",
] as const;

export type TrustListProfile = (typeof TRUST_LIST_PROFILES)[number];

/** The profile of a list that names none. */
export const DEFAULT_TRUST_LIST_PROFILE: TrustListProfile = "eaa-providers";

export const TRUST_LIST_PROFILE_DESCRIPTION =
    'Profile of the list, which decides the identifiers it publishes: "eaa-providers" (default) for providers of electronic attestations of attributes, with EUDIPLO-defined identifiers that `identifiers` can replace; "pid-providers" for PID providers (ETSI TS 119 602 Annex D); "wallet-providers" for wallet providers (Annex E). Every entity of the list is published under this profile.';

/**
 * The ISO 3166-1 alpha-2 codes of the EU Member States, which Tables D.2 and
 * E.2 c) put into TEInformationURI: `GR` for Greece, unlike the `EL` of
 * clause 6.1.5 for postal addresses.
 */
export const TRUST_LIST_MEMBER_STATES: readonly string[] = [
    ..."AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK".split(
        " ",
    ),
];

export const TRUST_LIST_MEMBER_STATE_DESCRIPTION =
    'The EU Member State responsible for the provider, as ISO 3166-1 alpha-2 code (GR for Greece), published in TEInformationURI as http://uri.etsi.org/19602/ListOfTrustedEntities/PIDProvider/<code> or .../WalletProvider/<code> (ETSI TS 119 602 Tables D.2 and E.2 c). Required on "pid-providers" and "wallet-providers" lists and refused on others.';

export const TRUST_LIST_MEMBER_STATE_MESSAGE =
    "Use the ISO 3166-1 alpha-2 code of an EU Member State, for example DE, and GR for Greece (ETSI TS 119 602 Tables D.2 and E.2 c).";

/** Upper bounds of the free-text fields of a trust list, against oversized lists. */
export const TRUST_LIST_TEXT_MAX_LENGTH = 512;
export const TRUST_LIST_LEGAL_NOTICE_MAX_LENGTH = 8192;

/** The identifiers a list of a profile publishes. */
export interface TrustListProfileIdentifiers {
    /** `LoTEType` (clause 6.3.3). */
    loteType: string;
    /** `StatusDeterminationApproach` (clause 6.3.8). */
    statusDeterminationApproach: string;
    /** The one `SchemeTypeCommunityRules` URI (clause 6.3.9). */
    schemeTypeCommunityRules: string;
    /** `ServiceTypeIdentifier` of the issuer certificates (clause 6.6.1). */
    issuanceServiceType: string;
    /** `ServiceTypeIdentifier` of the revocation certificates. */
    revocationServiceType: string;
}

/** The keys of {@link TrustListProfileIdentifiers}, in publication order. */
export const TRUST_LIST_IDENTIFIER_KEYS = [
    "loteType",
    "statusDeterminationApproach",
    "schemeTypeCommunityRules",
    "issuanceServiceType",
    "revocationServiceType",
] as const satisfies readonly (keyof TrustListProfileIdentifiers)[];

/**
 * The identifiers of each profile. For `pid-providers` and
 * `wallet-providers` they are the ones of ETSI TS 119 602 Annexes D and E.
 * For `eaa-providers` they are the URIs EUDIPLO has published since 8.0: they
 * use ETSI's `http://uri.etsi.org/19602/` radix but no ETSI document
 * registers them (TS 119 602 Annex C.2 has no EAA list), so they are
 * EUDIPLO-defined defaults that a list may replace (`identifiers`).
 */
export const TRUST_LIST_PROFILE_IDENTIFIERS = {
    "eaa-providers": {
        loteType: "http://uri.etsi.org/19602/LoTEType/EUEAAProvidersList", // NOSONAR: identifier URI, not fetched
        statusDeterminationApproach:
            "http://uri.etsi.org/19602/EUEAAProvidersList/StatusDetn/EU", // NOSONAR: identifier URI, not fetched
        schemeTypeCommunityRules:
            "http://uri.etsi.org/19602/EUEAAProviders/schemerules/EU", // NOSONAR: identifier URI, not fetched
        issuanceServiceType: "http://uri.etsi.org/19602/SvcType/EAA/Issuance", // NOSONAR: identifier URI, not fetched
        revocationServiceType:
            "http://uri.etsi.org/19602/SvcType/EAA/Revocation", // NOSONAR: identifier URI, not fetched
    },
    "pid-providers": {
        loteType: "http://uri.etsi.org/19602/LoTEType/EUPIDProvidersList", // NOSONAR: ETSI identifier URI, not fetched
        statusDeterminationApproach:
            "http://uri.etsi.org/19602/PIDProvidersList/StatusDetn/EU", // NOSONAR: ETSI identifier URI, not fetched
        schemeTypeCommunityRules:
            "http://uri.etsi.org/19602/PIDProviders/schemerules/EU", // NOSONAR: ETSI identifier URI, not fetched
        issuanceServiceType: "http://uri.etsi.org/19602/SvcType/PID/Issuance", // NOSONAR: ETSI identifier URI, not fetched
        revocationServiceType:
            "http://uri.etsi.org/19602/SvcType/PID/Revocation", // NOSONAR: ETSI identifier URI, not fetched
    },
    "wallet-providers": {
        loteType: "http://uri.etsi.org/19602/LoTEType/EUWalletProvidersList", // NOSONAR: ETSI identifier URI, not fetched
        statusDeterminationApproach:
            "http://uri.etsi.org/19602/WalletProvidersList/StatusDetn/EU", // NOSONAR: ETSI identifier URI, not fetched
        schemeTypeCommunityRules:
            "http://uri.etsi.org/19602/WalletProvidersList/schemerules/EU", // NOSONAR: ETSI identifier URI, not fetched
        issuanceServiceType:
            "http://uri.etsi.org/19602/SvcType/WalletSolution/Issuance", // NOSONAR: ETSI identifier URI, not fetched
        revocationServiceType:
            "http://uri.etsi.org/19602/SvcType/WalletSolution/Revocation", // NOSONAR: ETSI identifier URI, not fetched
    },
} as const satisfies Readonly<
    Record<TrustListProfile, Readonly<TrustListProfileIdentifiers>>
>;

/**
 * The `TEInformationURI` prefix of Annexes D and E (Tables D.2 and E.2 c):
 * followed by the ISO 3166-1 alpha-2 code of the Member State responsible
 * for the provider.
 */
export const TRUST_LIST_ENTITY_INFORMATION_URI_PREFIX: Readonly<
    Partial<Record<TrustListProfile, string>>
> = {
    "pid-providers":
        "http://uri.etsi.org/19602/ListOfTrustedEntities/PIDProvider/", // NOSONAR: ETSI identifier URI, not fetched
    "wallet-providers":
        "http://uri.etsi.org/19602/ListOfTrustedEntities/WalletProvider/", // NOSONAR: ETSI identifier URI, not fetched
};

/**
 * Whether lists of the profile follow an ETSI TS 119 602 annex (D or E): they
 * point to themselves in `PointersToOtherLoTE`, and each entity needs a
 * country, a telephone number and an information URI.
 */
export function isEtsiTrustListProfile(profile: TrustListProfile): boolean {
    return profile !== "eaa-providers";
}

/** Whether `value` is a trust list profile. */
export function isTrustListProfile(value: unknown): value is TrustListProfile {
    return (TRUST_LIST_PROFILES as readonly unknown[]).includes(value);
}

/**
 * The profile that TrustList v2 published for entities with these
 * `providerType` values: `wallet-providers` when every entity is a wallet
 * provider, `eaa-providers` when none is, and `undefined` for a mixed list,
 * which v3 refuses. A list without entities was published as a wallet
 * providers list by v2, but v2 refused such a list on write; it becomes
 * `eaa-providers`, the default.
 */
export function trustListProfileOfProviderTypes(
    providerTypes: readonly unknown[],
): TrustListProfile | undefined {
    const wallet = providerTypes.filter((type) => type === "wallet-provider");
    if (wallet.length === 0) return "eaa-providers";
    return wallet.length === providerTypes.length
        ? "wallet-providers"
        : undefined;
}

export const TRUST_LIST_STREET_ADDRESS_REQUIRED_NOTE =
    'Required on "pid-providers" and "wallet-providers" lists (Tables D.2 and E.2 a).';

export const TRUST_LIST_PROFILE_MIXED_MESSAGE =
    'A trust list has one profile now: split the list into one with the wallet providers (profile "wallet-providers") and one with the attestation providers (profile "eaa-providers" or "pid-providers"), and point configurations that use the list to the right one.';

export const TRUST_LIST_SCHEME_DESCRIPTION =
    "Scheme information of the list (ETSI TS 119 602 clause 6.3): the scheme name, the address of the scheme operator, the scheme information URI and the policy or legal notice, which clause 6.3.0 requires on every list with explicit scheme information.";

export const TRUST_LIST_SCHEME_NAME_DESCRIPTION =
    'Name of the scheme, unique among the schemes of the operator, without a territory prefix: the list publishes it in English as "EU:<name>" (ETSI TS 119 602 clause 6.3.6).';

export const TRUST_LIST_SCHEME_OPERATOR_NAME_DESCRIPTION =
    "Optional name of the scheme operator (SchemeOperatorName, clause 6.3.4). Defaults to the tenant name.";

export const TRUST_LIST_SCHEME_INFORMATION_URI_DESCRIPTION =
    "URI of a page where relying parties find information about the scheme and the list: its scope, the approval process and criteria, and contacts (SchemeInformationURI, clause 6.3.7; Tables D.1 and E.1 a).";

export const TRUST_LIST_SCHEME_PREVIOUS_VERSIONS_URI_DESCRIPTION =
    'Optional URI where relying parties retrieve all previous instances of the list, published as a second SchemeInformationURI (Tables D.1 and E.1 b). A "pid-providers" or "wallet-providers" list without one publishes the public endpoint that serves its previous versions, <PUBLIC_URL>/issuers/<tenant>/trust-list/<id>/versions.';

export const TRUST_LIST_TRADE_NAME_DESCRIPTION =
    "Optional official registration identifier of the entity, for example its organizationIdentifier such as VATDE-123456789, published as TETradeName (ETSI TS 119 602 clause 6.5.2; Tables D.2 and E.2 require it where such an identifier exists).";

export const TRUST_LIST_SCHEME_POLICY_URI_DESCRIPTION =
    "URI of the policy under which the scheme operator operates, published as LoTEPolicy (PolicyOrLegalNotice, clause 6.3.11). Set either policyUri or legalNotice.";

export const TRUST_LIST_SCHEME_LEGAL_NOTICE_DESCRIPTION =
    "Text of the legal notice of the scheme, published in English as LoTELegalNotice (PolicyOrLegalNotice, clause 6.3.11). Set either policyUri or legalNotice.";

export const TRUST_LIST_SCHEME_POLICY_MESSAGE =
    "Set either policyUri or legalNotice: ETSI TS 119 602 clause 6.3.11 requires a policy or a legal notice, and a list carries one kind.";

export const TRUST_LIST_SCHEME_OPERATOR_ADDRESS_DESCRIPTION =
    "Postal and electronic address of the scheme operator, where it provides a help line for matters of the list (SchemeOperatorAddress, clause 6.3.5). Published in English.";

export const TRUST_LIST_STREET_ADDRESS_DESCRIPTION =
    "Street address of the scheme operator (clause 6.3.5.1).";

export const TRUST_LIST_SCHEME_COUNTRY_DESCRIPTION =
    'Country of the scheme operator: an ISO 3166-1 alpha-2 code in capital letters, with "UK" for the United Kingdom, "EL" for Greece and "EU" for the European Union (ETSI TS 119 602 clause 6.1.5).';

export const TRUST_LIST_IDENTIFIERS_DESCRIPTION =
    'Optional identifiers an "eaa-providers" list publishes instead of the EUDIPLO-defined defaults, for a scheme or rulebook that defines its own (ETSI TS 119 602 clause 6.6.1 and Annex C.1): LoTE type, status determination approach, scheme rules and the issuance and revocation service types, each an absolute URI. Only for profile "eaa-providers"; PID and wallet providers lists publish the identifiers of their annex.';

export const TRUST_LIST_IDENTIFIERS_PROFILE_MESSAGE =
    'Only an "eaa-providers" list can replace its identifiers; PID and wallet providers lists publish the ones of ETSI TS 119 602 Annexes D and E.';

export const TRUST_LIST_WALLET_SOLUTION_DESCRIPTION =
    'The wallet solution of a wallet provider (ETSI TS 119 602 Table E.3): its name, published as ServiceName, and its reference number as a URI, published in the ServiceUniqueIdentifier extension, both as the Commission publishes them in the Official Journal. Required on every entity of a "wallet-providers" list and refused on others.';

export const TRUST_LIST_WALLET_SOLUTION_NAME_DESCRIPTION =
    "Name of the wallet solution, published as ServiceName of both services of the entity (ETSI TS 119 602 Table E.3).";

export const TRUST_LIST_WALLET_SOLUTION_IDENTIFIER_DESCRIPTION =
    "Reference number of the wallet solution as an absolute URI, for example a URN, published in the ServiceUniqueIdentifier extension of both services (ETSI TS 119 602 clause 6.6.9.1 and Table E.3).";

/** A requirement of the profile that an entity of a list does not meet. */
export interface TrustListProfileIssue {
    /** Path in the spec, for example `["entities", 0, "info", "phone"]`. */
    path: (string | number)[];
    code:
        | "TRUST_LIST_ENTITY_COUNTRY_MISSING"
        | "TRUST_LIST_ENTITY_PHONE_MISSING"
        | "TRUST_LIST_ENTITY_URI_MISSING"
        | "TRUST_LIST_ENTITY_STREET_ADDRESS_MISSING"
        | "TRUST_LIST_ENTITY_MEMBER_STATE_MISSING"
        | "TRUST_LIST_MEMBER_STATE_NOT_ALLOWED"
        | "TRUST_LIST_WALLET_SOLUTION_MISSING"
        | "TRUST_LIST_WALLET_SOLUTION_NOT_ALLOWED"
        | "TRUST_LIST_IDENTIFIERS_NOT_ALLOWED";
    message: string;
}

function annex(profile: TrustListProfile): string {
    return profile === "pid-providers" ? "D.2" : "E.2";
}

/**
 * The fields a list of `spec.profile` needs, or refuses, beyond what every
 * list needs. Values are not checked here; the schema does that.
 */
export function trustListProfileIssues(spec: {
    profile?: unknown;
    identifiers?: unknown;
    entities?: unknown;
}): TrustListProfileIssue[] {
    const profile = isTrustListProfile(spec.profile)
        ? spec.profile
        : DEFAULT_TRUST_LIST_PROFILE;
    const issues: TrustListProfileIssue[] = [];
    if (profile !== "eaa-providers" && spec.identifiers !== undefined) {
        issues.push({
            path: ["identifiers"],
            code: "TRUST_LIST_IDENTIFIERS_NOT_ALLOWED",
            message: TRUST_LIST_IDENTIFIERS_PROFILE_MESSAGE,
        });
    }
    if (!Array.isArray(spec.entities)) return issues;
    spec.entities.forEach((entity: unknown, index) => {
        if (!entity || typeof entity !== "object") return;
        const { info, walletSolution } = entity as {
            info?: Record<string, unknown>;
            walletSolution?: unknown;
        };
        if (profile === "wallet-providers") {
            if (walletSolution === undefined) {
                issues.push({
                    path: ["entities", index, "walletSolution"],
                    code: "TRUST_LIST_WALLET_SOLUTION_MISSING",
                    message:
                        "Add walletSolution with the name and reference number of the wallet solution: a wallet providers list publishes them as ServiceName and ServiceUniqueIdentifier (ETSI TS 119 602 Table E.3).",
                });
            }
        } else if (walletSolution !== undefined) {
            issues.push({
                path: ["entities", index, "walletSolution"],
                code: "TRUST_LIST_WALLET_SOLUTION_NOT_ALLOWED",
                message:
                    'Only an entity of a "wallet-providers" list has a wallet solution; remove walletSolution or change the profile.',
            });
        }
        if (!info) return;
        if (!isEtsiTrustListProfile(profile)) {
            if (info.memberState !== undefined) {
                issues.push({
                    path: ["entities", index, "info", "memberState"],
                    code: "TRUST_LIST_MEMBER_STATE_NOT_ALLOWED",
                    message:
                        'Only an entity of a "pid-providers" or "wallet-providers" list names a Member State; remove memberState or change the profile.',
                });
            }
            return;
        }
        const table = `ETSI TS 119 602 Table ${annex(profile)}`;
        if (info.memberState === undefined) {
            issues.push({
                path: ["entities", index, "info", "memberState"],
                code: "TRUST_LIST_ENTITY_MEMBER_STATE_MISSING",
                message: `Add memberState: the list publishes the ISO 3166-1 alpha-2 code of the EU Member State responsible for the provider in TEInformationURI (${table} c).`,
            });
        }
        if (info.country === undefined) {
            issues.push({
                path: ["entities", index, "info", "country"],
                code: "TRUST_LIST_ENTITY_COUNTRY_MISSING",
                message: `Add country: TEAddress needs the postal address of the provider, its country included (${table} a).`,
            });
        }
        if (info.phone === undefined) {
            issues.push({
                path: ["entities", index, "info", "phone"],
                code: "TRUST_LIST_ENTITY_PHONE_MISSING",
                message: `Add phone: TEAddress needs the contact telephone number of the provider (${table} b).`,
            });
        }
        if (info.streetAddress === undefined) {
            issues.push({
                path: ["entities", index, "info", "streetAddress"],
                code: "TRUST_LIST_ENTITY_STREET_ADDRESS_MISSING",
                message: `Add streetAddress: TEAddress needs the postal address of the provider (${table} a).`,
            });
        }
        if (info.uri === undefined) {
            issues.push({
                path: ["entities", index, "info", "uri"],
                code: "TRUST_LIST_ENTITY_URI_MISSING",
                message: `Add uri: TEInformationURI needs the web page with the policies, terms and conditions of the provider (${table} a).`,
            });
        }
    });
    return issues;
}
