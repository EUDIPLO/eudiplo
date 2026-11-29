import {
    isTrustListEntityUri,
    isTrustListWebsite,
    TRUST_LIST_COUNTRY_CODES,
    TRUST_LIST_COUNTRY_DESCRIPTION,
    TRUST_LIST_COUNTRY_MESSAGE,
    TRUST_LIST_EMAIL_DESCRIPTION,
    TRUST_LIST_EMAIL_MESSAGE,
    TRUST_LIST_EMAIL_PATTERN,
    TRUST_LIST_LANGUAGE_DESCRIPTION,
    TRUST_LIST_LANGUAGE_MESSAGE,
    TRUST_LIST_LANGUAGE_TAG_PATTERN,
    TRUST_LIST_PHONE_DESCRIPTION,
    TRUST_LIST_PHONE_MESSAGE,
    TRUST_LIST_PHONE_PATTERN,
    TRUST_LIST_URI_DESCRIPTION,
    TRUST_LIST_URI_MESSAGE,
    TRUST_LIST_WEBSITE_DESCRIPTION,
    TRUST_LIST_WEBSITE_MESSAGE,
    TRUST_LIST_WEBSITE_PATTERN,
} from "@eudiplo/config-format/trust-list-entity-info.js";
import {
    TRUST_LIST_IDENTIFIER_KEYS,
    TRUST_LIST_IDENTIFIERS_DESCRIPTION,
    TRUST_LIST_LEGAL_NOTICE_MAX_LENGTH,
    TRUST_LIST_MEMBER_STATE_DESCRIPTION,
    TRUST_LIST_MEMBER_STATE_MESSAGE,
    TRUST_LIST_MEMBER_STATES,
    TRUST_LIST_PROFILE_DESCRIPTION,
    TRUST_LIST_PROFILE_IDENTIFIERS,
    TRUST_LIST_PROFILES,
    TRUST_LIST_SCHEME_COUNTRY_DESCRIPTION,
    TRUST_LIST_SCHEME_DESCRIPTION,
    TRUST_LIST_SCHEME_INFORMATION_URI_DESCRIPTION,
    TRUST_LIST_SCHEME_LEGAL_NOTICE_DESCRIPTION,
    TRUST_LIST_SCHEME_NAME_DESCRIPTION,
    TRUST_LIST_SCHEME_OPERATOR_ADDRESS_DESCRIPTION,
    TRUST_LIST_SCHEME_OPERATOR_NAME_DESCRIPTION,
    TRUST_LIST_SCHEME_POLICY_MESSAGE,
    TRUST_LIST_SCHEME_POLICY_URI_DESCRIPTION,
    TRUST_LIST_SCHEME_PREVIOUS_VERSIONS_URI_DESCRIPTION,
    TRUST_LIST_STREET_ADDRESS_DESCRIPTION,
    TRUST_LIST_STREET_ADDRESS_REQUIRED_NOTE,
    TRUST_LIST_TEXT_MAX_LENGTH,
    TRUST_LIST_TRADE_NAME_DESCRIPTION,
    TRUST_LIST_WALLET_SOLUTION_DESCRIPTION,
    TRUST_LIST_WALLET_SOLUTION_IDENTIFIER_DESCRIPTION,
    TRUST_LIST_WALLET_SOLUTION_NAME_DESCRIPTION,
    trustListProfileIssues,
} from "@eudiplo/config-format/trust-list-profile.js";
import { z } from "zod";

/** An absolute URI in serialized form, as a trust list publishes it. */
const trustListUri = (description: string) =>
    z
        // abort: a value that is no URL gets one error, not two.
        .url({ abort: true })
        .refine(isTrustListEntityUri, TRUST_LIST_URI_MESSAGE)
        .describe(description);

const TrustListWalletSolutionSchema = z
    .object({
        name: z
            .string()
            .min(1)
            .max(TRUST_LIST_TEXT_MAX_LENGTH)
            .describe(TRUST_LIST_WALLET_SOLUTION_NAME_DESCRIPTION),
        uniqueIdentifier: trustListUri(
            TRUST_LIST_WALLET_SOLUTION_IDENTIFIER_DESCRIPTION,
        ),
    })
    .describe(TRUST_LIST_WALLET_SOLUTION_DESCRIPTION)
    .strict();

const TrustListSchemeOperatorAddressSchema = z
    .object({
        streetAddress: z
            .string()
            .min(1)
            .max(TRUST_LIST_TEXT_MAX_LENGTH)
            .describe(TRUST_LIST_STREET_ADDRESS_DESCRIPTION),
        locality: z
            .string()
            .max(TRUST_LIST_TEXT_MAX_LENGTH)
            .optional()
            .describe("Optional locality or city."),
        postalCode: z
            .string()
            .max(TRUST_LIST_TEXT_MAX_LENGTH)
            .optional()
            .describe("Optional postal code."),
        country: z
            .enum(TRUST_LIST_COUNTRY_CODES as [string, ...string[]], {
                error: TRUST_LIST_COUNTRY_MESSAGE,
            })
            .describe(TRUST_LIST_SCHEME_COUNTRY_DESCRIPTION),
        contactUri: z
            .string({ error: TRUST_LIST_EMAIL_MESSAGE })
            .regex(
                new RegExp(TRUST_LIST_EMAIL_PATTERN),
                TRUST_LIST_EMAIL_MESSAGE,
            )
            .describe(
                "E-mail address of the help line of the scheme operator, published as a mailto: URI (ETSI TS 119 602 clause 6.3.5.2).",
            ),
        website: z
            .url({
                protocol: /^https?$/,
                abort: true,
                error: TRUST_LIST_WEBSITE_MESSAGE,
            })
            .regex(new RegExp(TRUST_LIST_WEBSITE_PATTERN), {
                error: TRUST_LIST_WEBSITE_MESSAGE,
                abort: true,
            })
            .refine(isTrustListWebsite, TRUST_LIST_WEBSITE_MESSAGE)
            .describe(
                "Web site of the scheme operator, an absolute http or https URI (ETSI TS 119 602 clause 6.3.5.2).",
            ),
        phone: z
            .string({ error: TRUST_LIST_PHONE_MESSAGE })
            .regex(
                new RegExp(TRUST_LIST_PHONE_PATTERN),
                TRUST_LIST_PHONE_MESSAGE,
            )
            .optional()
            .describe(
                "Optional telephone number of the help line in international form, published as a tel: URI (ETSI TS 119 602 clause 6.3.5.2).",
            ),
    })
    .describe(TRUST_LIST_SCHEME_OPERATOR_ADDRESS_DESCRIPTION)
    .strict();

const TrustListSchemeSchema = z
    .object({
        name: z
            .string()
            .min(1)
            .max(TRUST_LIST_TEXT_MAX_LENGTH)
            .describe(TRUST_LIST_SCHEME_NAME_DESCRIPTION),
        operatorName: z
            .string()
            .min(1)
            .max(TRUST_LIST_TEXT_MAX_LENGTH)
            .optional()
            .describe(TRUST_LIST_SCHEME_OPERATOR_NAME_DESCRIPTION),
        operatorAddress: TrustListSchemeOperatorAddressSchema,
        informationUri: trustListUri(
            TRUST_LIST_SCHEME_INFORMATION_URI_DESCRIPTION,
        ),
        previousVersionsUri: trustListUri(
            TRUST_LIST_SCHEME_PREVIOUS_VERSIONS_URI_DESCRIPTION,
        ).optional(),
        policyUri: trustListUri(
            TRUST_LIST_SCHEME_POLICY_URI_DESCRIPTION,
        ).optional(),
        legalNotice: z
            .string()
            .min(1)
            .max(TRUST_LIST_LEGAL_NOTICE_MAX_LENGTH)
            .optional()
            .describe(TRUST_LIST_SCHEME_LEGAL_NOTICE_DESCRIPTION),
    })
    .describe(TRUST_LIST_SCHEME_DESCRIPTION)
    .strict()
    .superRefine((scheme, ctx) => {
        if (
            (scheme.policyUri === undefined) ===
            (scheme.legalNotice === undefined)
        ) {
            ctx.addIssue({
                code: "custom",
                path: [
                    scheme.policyUri === undefined
                        ? "policyUri"
                        : "legalNotice",
                ],
                message: TRUST_LIST_SCHEME_POLICY_MESSAGE,
            });
        }
    });

const eaaDefaults = TRUST_LIST_PROFILE_IDENTIFIERS["eaa-providers"];

const identifierDescriptions: Record<
    (typeof TRUST_LIST_IDENTIFIER_KEYS)[number],
    string
> = {
    loteType: "LoTEType (clause 6.3.3)",
    statusDeterminationApproach: "StatusDeterminationApproach (clause 6.3.8)",
    schemeTypeCommunityRules:
        "SchemeTypeCommunityRules (clause 6.3.9): a URI that identifies the policy or rules the providers are approved against",
    issuanceServiceType:
        "ServiceTypeIdentifier of the issuer certificates (clause 6.6.1)",
    revocationServiceType:
        "ServiceTypeIdentifier of the revocation certificates (clause 6.6.1)",
};

const TrustListIdentifiersSchema = z
    .object(
        Object.fromEntries(
            TRUST_LIST_IDENTIFIER_KEYS.map((key) => [
                key,
                trustListUri(
                    `Optional ${identifierDescriptions[key]}. Defaults to ${eaaDefaults[key]}, which EUDIPLO defines.`,
                ).optional(),
            ]),
        ) as Record<
            (typeof TRUST_LIST_IDENTIFIER_KEYS)[number],
            z.ZodOptional<ReturnType<typeof trustListUri>>
        >,
    )
    .describe(TRUST_LIST_IDENTIFIERS_DESCRIPTION)
    .strict();

const TrustListEntityInfoSchema = z
    .object({
        name: z.string().min(1).describe("Display name of the trusted entity."),
        lang: z
            .string()
            .regex(
                new RegExp(TRUST_LIST_LANGUAGE_TAG_PATTERN),
                TRUST_LIST_LANGUAGE_MESSAGE,
            )
            .optional()
            .describe(TRUST_LIST_LANGUAGE_DESCRIPTION),
        locale: z.string().optional().describe("Optional locale identifier."),
        uri: z
            // abort: a value that is no URL gets one error, not two.
            .url({ abort: true })
            .refine(isTrustListEntityUri, TRUST_LIST_URI_MESSAGE)
            .optional()
            .describe(TRUST_LIST_URI_DESCRIPTION),
        country: z
            .enum(TRUST_LIST_COUNTRY_CODES as [string, ...string[]], {
                error: TRUST_LIST_COUNTRY_MESSAGE,
            })
            .optional()
            .describe(TRUST_LIST_COUNTRY_DESCRIPTION),
        locality: z.string().optional().describe("Optional locality or city."),
        postalCode: z.string().optional().describe("Optional postal code."),
        streetAddress: z
            .string()
            .optional()
            .describe(
                `Optional street address. ${TRUST_LIST_STREET_ADDRESS_REQUIRED_NOTE}`,
            ),
        tradeName: z
            .string()
            .min(1)
            .max(TRUST_LIST_TEXT_MAX_LENGTH)
            .optional()
            .describe(TRUST_LIST_TRADE_NAME_DESCRIPTION),
        memberState: z
            .enum(TRUST_LIST_MEMBER_STATES as [string, ...string[]], {
                error: TRUST_LIST_MEMBER_STATE_MESSAGE,
            })
            .optional()
            .describe(TRUST_LIST_MEMBER_STATE_DESCRIPTION),
        contactUri: z
            .string({ error: TRUST_LIST_EMAIL_MESSAGE })
            .regex(
                new RegExp(TRUST_LIST_EMAIL_PATTERN),
                TRUST_LIST_EMAIL_MESSAGE,
            )
            .describe(TRUST_LIST_EMAIL_DESCRIPTION),
        website: z
            // abort: a value that is no URL gets one error, not two.
            .url({
                protocol: /^https?$/,
                abort: true,
                error: TRUST_LIST_WEBSITE_MESSAGE,
            })
            // The pattern carries the rule into the generated JSON Schema,
            // which the CLI and editors check; isTrustListWebsite adds the
            // serialized-form check they cannot express.
            .regex(new RegExp(TRUST_LIST_WEBSITE_PATTERN), {
                error: TRUST_LIST_WEBSITE_MESSAGE,
                abort: true,
            })
            .refine(isTrustListWebsite, TRUST_LIST_WEBSITE_MESSAGE)
            .describe(TRUST_LIST_WEBSITE_DESCRIPTION),
        phone: z
            .string({ error: TRUST_LIST_PHONE_MESSAGE })
            .regex(
                new RegExp(TRUST_LIST_PHONE_PATTERN),
                TRUST_LIST_PHONE_MESSAGE,
            )
            .optional()
            .describe(TRUST_LIST_PHONE_DESCRIPTION),
    })
    .describe("Human-readable metadata for a trust list entity.")
    .strict();

const InternalTrustListEntitySchema = z
    .object({
        type: z
            .literal("internal")
            .describe(
                "`internal` references key chains of this tenant; `external` carries the certificates directly, as PEM or Base64 DER.",
            ),
        issuerKeyChainId: z
            .string()
            .min(1)
            .describe("Key chain id for issuer certificate material."),
        revocationKeyChainId: z
            .string()
            .min(1)
            .describe(
                "Key chain id for revocation/status list certificate material.",
            ),
        info: TrustListEntityInfoSchema.describe("Entity metadata."),
        walletSolution: TrustListWalletSolutionSchema.optional(),
    })
    .describe("Trust list entity referencing internal key chains.")
    .strict();

const ExternalTrustListEntitySchema = z
    .object({
        type: z
            .literal("external")
            .describe(
                "`internal` references key chains of this tenant; `external` carries the certificates directly, as PEM or Base64 DER.",
            ),
        issuerCertPem: z
            .string()
            .min(1)
            .describe("Issuer certificate as PEM or Base64 DER."),
        revocationCertPem: z
            .string()
            .min(1)
            .describe("Revocation/status certificate as PEM or Base64 DER."),
        info: TrustListEntityInfoSchema.describe("Entity metadata."),
        walletSolution: TrustListWalletSolutionSchema.optional(),
    })
    .describe("Trust list entity using externally supplied PEM certificates.")
    .strict();

export const TrustListCreateSchema = z
    .object({
        id: z
            .string()
            .min(1)
            .optional()
            .describe(
                "Optional trust list id. If omitted, one may be generated.",
            ),
        description: z
            .string()
            .optional()
            .describe("Optional trust list description."),
        profile: z
            .enum(TRUST_LIST_PROFILES)
            .optional()
            .describe(TRUST_LIST_PROFILE_DESCRIPTION),
        scheme: TrustListSchemeSchema,
        identifiers: TrustListIdentifiersSchema.optional(),
        keyChainId: z
            .string()
            .min(1)
            .optional()
            .describe(
                "Optional key chain id used to sign trust list payloads.",
            ),
        entities: z
            .array(
                z.discriminatedUnion("type", [
                    InternalTrustListEntitySchema,
                    ExternalTrustListEntitySchema,
                ]),
            )
            .min(1)
            .describe("One or more entities included in this trust list."),
        data: z
            .record(z.string(), z.unknown())
            .optional()
            .describe("Optional additional custom payload data."),
    })
    .describe("Payload for creating a trust list configuration.")
    .strict()
    .superRefine((config, ctx) => {
        for (const issue of trustListProfileIssues(config)) {
            ctx.addIssue({
                code: "custom",
                path: issue.path,
                message: issue.message,
            });
        }
    });
