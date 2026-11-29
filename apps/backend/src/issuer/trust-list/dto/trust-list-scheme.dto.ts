import {
    TRUST_LIST_COUNTRY_PATTERN,
    TRUST_LIST_EMAIL_PATTERN,
    TRUST_LIST_PHONE_PATTERN,
    TRUST_LIST_WEBSITE_PATTERN,
} from "@eudiplo/config-format/trust-list-entity-info.js";
import {
    TRUST_LIST_LEGAL_NOTICE_MAX_LENGTH,
    TRUST_LIST_PROFILE_IDENTIFIERS,
    TRUST_LIST_TEXT_MAX_LENGTH,
    TRUST_LIST_SCHEME_COUNTRY_DESCRIPTION,
    TRUST_LIST_SCHEME_INFORMATION_URI_DESCRIPTION,
    TRUST_LIST_SCHEME_LEGAL_NOTICE_DESCRIPTION,
    TRUST_LIST_SCHEME_NAME_DESCRIPTION,
    TRUST_LIST_SCHEME_OPERATOR_ADDRESS_DESCRIPTION,
    TRUST_LIST_SCHEME_OPERATOR_NAME_DESCRIPTION,
    TRUST_LIST_SCHEME_POLICY_URI_DESCRIPTION,
    TRUST_LIST_SCHEME_PREVIOUS_VERSIONS_URI_DESCRIPTION,
    TRUST_LIST_STREET_ADDRESS_DESCRIPTION,
} from "@eudiplo/config-format/trust-list-profile.js";
import { ApiProperty } from "@nestjs/swagger";

/**
 * Address of the scheme operator (ETSI TS 119 602 clause 6.3.5)
 */
export class TrustListSchemeOperatorAddress {
    @ApiProperty({
        description: TRUST_LIST_STREET_ADDRESS_DESCRIPTION,
        maxLength: TRUST_LIST_TEXT_MAX_LENGTH,
    })
    streetAddress!: string;

    @ApiProperty({
        required: false,
        maxLength: TRUST_LIST_TEXT_MAX_LENGTH,
        description: "Optional locality or city.",
    })
    locality?: string;

    @ApiProperty({
        required: false,
        maxLength: TRUST_LIST_TEXT_MAX_LENGTH,
        description: "Optional postal code.",
    })
    postalCode?: string;

    @ApiProperty({
        pattern: TRUST_LIST_COUNTRY_PATTERN,
        description: TRUST_LIST_SCHEME_COUNTRY_DESCRIPTION,
    })
    country!: string;

    @ApiProperty({
        pattern: TRUST_LIST_EMAIL_PATTERN,
        description:
            "E-mail address of the help line of the scheme operator, published as a mailto: URI (ETSI TS 119 602 clause 6.3.5.2).",
    })
    contactUri!: string;

    @ApiProperty({
        format: "uri",
        pattern: TRUST_LIST_WEBSITE_PATTERN,
        description:
            "Web site of the scheme operator, an absolute http or https URI (ETSI TS 119 602 clause 6.3.5.2).",
    })
    website!: string;

    @ApiProperty({
        required: false,
        pattern: TRUST_LIST_PHONE_PATTERN,
        description:
            "Optional telephone number of the help line in international form, published as a tel: URI (ETSI TS 119 602 clause 6.3.5.2).",
    })
    phone?: string;
}

/**
 * Scheme information of a trust list (ETSI TS 119 602 clause 6.3)
 */
export class TrustListScheme {
    @ApiProperty({
        description: TRUST_LIST_SCHEME_NAME_DESCRIPTION,
        maxLength: TRUST_LIST_TEXT_MAX_LENGTH,
    })
    name!: string;

    @ApiProperty({
        required: false,
        maxLength: TRUST_LIST_TEXT_MAX_LENGTH,
        description: TRUST_LIST_SCHEME_OPERATOR_NAME_DESCRIPTION,
    })
    operatorName?: string;

    @ApiProperty({
        description: TRUST_LIST_SCHEME_OPERATOR_ADDRESS_DESCRIPTION,
    })
    operatorAddress!: TrustListSchemeOperatorAddress;

    @ApiProperty({
        required: false,
        format: "uri",
        description: TRUST_LIST_SCHEME_INFORMATION_URI_DESCRIPTION,
    })
    informationUri?: string;

    @ApiProperty({
        required: false,
        format: "uri",
        description: TRUST_LIST_SCHEME_PREVIOUS_VERSIONS_URI_DESCRIPTION,
    })
    previousVersionsUri?: string;

    @ApiProperty({
        required: false,
        format: "uri",
        description: TRUST_LIST_SCHEME_POLICY_URI_DESCRIPTION,
    })
    policyUri?: string;

    @ApiProperty({
        required: false,
        maxLength: TRUST_LIST_LEGAL_NOTICE_MAX_LENGTH,
        description: TRUST_LIST_SCHEME_LEGAL_NOTICE_DESCRIPTION,
    })
    legalNotice?: string;
}

const eaa = TRUST_LIST_PROFILE_IDENTIFIERS["eaa-providers"];

/**
 * Identifiers an `eaa-providers` list publishes instead of the
 * EUDIPLO-defined defaults
 */
export class TrustListIdentifiers {
    @ApiProperty({
        required: false,
        format: "uri",
        description: `LoTEType (clause 6.3.3). Defaults to ${eaa.loteType}.`,
    })
    loteType?: string;

    @ApiProperty({
        required: false,
        format: "uri",
        description: `StatusDeterminationApproach (clause 6.3.8). Defaults to ${eaa.statusDeterminationApproach}.`,
    })
    statusDeterminationApproach?: string;

    @ApiProperty({
        required: false,
        format: "uri",
        description: `SchemeTypeCommunityRules (clause 6.3.9). Defaults to ${eaa.schemeTypeCommunityRules}.`,
    })
    schemeTypeCommunityRules?: string;

    @ApiProperty({
        required: false,
        format: "uri",
        description: `ServiceTypeIdentifier of the issuer certificates. Defaults to ${eaa.issuanceServiceType}.`,
    })
    issuanceServiceType?: string;

    @ApiProperty({
        required: false,
        format: "uri",
        description: `ServiceTypeIdentifier of the revocation certificates. Defaults to ${eaa.revocationServiceType}.`,
    })
    revocationServiceType?: string;
}

/**
 * Why a stored list does not meet the requirements of this release. It is
 * still published as before until an update fixes it.
 */
export class TrustListUpgradeIssue {
    @ApiProperty({
        description:
            "Path of the field in the trust list configuration, for example scheme or entities.0.walletSolution.",
    })
    path!: string;

    @ApiProperty({ description: "Stable code of the issue." })
    code!: string;

    @ApiProperty({ description: "What to change." })
    message!: string;
}
