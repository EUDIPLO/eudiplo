import {
    DISPLAY_COLOR_MESSAGE,
    DISPLAY_COLOR_PATTERN,
    findDuplicateDisplayLocales,
} from "@eudiplo/config-format/display-entries.js";
import { z } from "zod";

// SD-JWT VC Type Metadata that EUDIPLO hosts for a credential configuration
// whose `vct` is an object (draft-ietf-oauth-sd-jwt-vc, "Type Metadata
// Format", "Display Metadata", "Claim Metadata"), with the SCA attestation
// extensions of EUDI Wallet TS12 v1.0 Section 4.1 (`category`,
// `transaction_data_types`). Both allow additional properties, so nested
// objects keep members this schema does not know; the top level stays strict
// to catch misspelled field names.

/** The `category` value that makes wallets process an SCA attestation (TS12 Section 3). */
export const SCA_ATTESTATION_CATEGORY = "urn:eu:europa:ec:eudi:sua:sca";

const SRI_HASH = String.raw`sha(?:256|384|512)-[A-Za-z0-9+/]+={0,2}(?:\?\S*)?`;

const IntegritySchema = z
    .string()
    .regex(
        new RegExp(String.raw`^${SRI_HASH}(?:\s+${SRI_HASH})*$`),
        "Use integrity metadata such as sha256-<base64 digest>.",
    )
    .describe(
        "Integrity metadata of the referenced document (W3C Subresource Integrity, for example sha256-<base64 digest>), as SD-JWT VC Section 7 defines it.",
    );

const RenderingUriSchema = z
    .string()
    .regex(/^(?:https:\/\/|data:)/, "Use an HTTPS URL or a data: URI.")
    .describe("HTTPS URL or data: URI of the resource.");

const ColorSchema = z
    .string()
    .regex(new RegExp(DISPLAY_COLOR_PATTERN), DISPLAY_COLOR_MESSAGE);

const DirSchema = z
    .enum(["ltr", "rtl", "auto"])
    .optional()
    .describe("Base text direction of the strings in this entry.");

const LANGUAGE_TAG =
    "Language tag (RFC 5646) of this entry; each language may appear once.";
const EITHER_LANGUAGE_TAG =
    "Language tag (RFC 5646) of this entry. Set `locale` (SD-JWT VC claim metadata, which TS12 Section 3.3.2 refers to) or `lang` (the TS12 examples), not both; each language may appear once.";

/**
 * The member that holds the language tag: `locale` in SD-JWT VC display
 * metadata, `lang` in the TS12 UI label catalogue (Section 3.3.3). For the
 * labels of transaction data claims TS12 refers to SD-JWT VC claim metadata
 * (`locale`) while its examples use `lang`, so either is accepted there, but
 * only one per entry.
 */
type LanguageKey = "locale" | "lang" | "either";

function languageShape(key: LanguageKey) {
    if (key === "locale")
        return { locale: z.string().min(1).describe(LANGUAGE_TAG) };
    if (key === "lang")
        return { lang: z.string().min(1).describe(LANGUAGE_TAG) };
    return {
        locale: z.string().min(1).optional().describe(EITHER_LANGUAGE_TAG),
        lang: z.string().min(1).optional().describe(EITHER_LANGUAGE_TAG),
    };
}

/** An array of localized entries in which each language appears once. */
function localizedEntries<T extends z.ZodRawShape>(shape: T, key: LanguageKey) {
    return z
        .array(
            z
                .looseObject({ ...languageShape(key), ...shape })
                .superRefine((entry, ctx) => {
                    if (
                        key === "either" &&
                        (entry.locale === undefined) ===
                            (entry.lang === undefined)
                    )
                        ctx.addIssue({
                            code: "custom",
                            message:
                                "Set exactly one of `locale` and `lang` in each entry.",
                        });
                }),
        )
        .superRefine((entries, ctx) => {
            const duplicates = findDuplicateDisplayLocales(
                entries.map((entry) => ({
                    locale:
                        key === "lang"
                            ? entry.lang
                            : (entry.locale ?? entry.lang),
                })),
            );
            for (const { index, firstIndex, locale } of duplicates)
                ctx.addIssue({
                    code: "custom",
                    path: [index],
                    message: `Language ${locale} is already used by entry ${firstIndex + 1}.`,
                });
        });
}

const ImageSchema = z.looseObject({
    uri: RenderingUriSchema,
    "uri#integrity": IntegritySchema.optional().describe(
        "Integrity metadata of the image at uri (W3C Subresource Integrity), so wallets notice when it changes.",
    ),
});

const SimpleRenderingSchema = z
    .looseObject({
        logo: ImageSchema.extend({
            alt_text: z
                .string()
                .optional()
                .describe("Alternative text for the logo."),
        })
            .optional()
            .describe("Logo of the credential type."),
        background_image: ImageSchema.optional().describe(
            "Background image of the credential.",
        ),
        background_color: ColorSchema.optional().describe(
            "Background color of the credential.",
        ),
        text_color: ColorSchema.optional().describe(
            "Text color of the credential.",
        ),
    })
    .refine(
        (simple) =>
            ["logo", "background_image", "background_color", "text_color"].some(
                (key) => key in simple,
            ),
        "The simple rendering needs at least one of logo, background_image, background_color and text_color.",
    )
    .describe("Rendering for wallets without SVG support.");

const SvgTemplateSchema = ImageSchema.extend({
    properties: z
        .looseObject({
            orientation: z
                .enum(["portrait", "landscape"])
                .optional()
                .describe("Orientation the template is made for."),
            color_scheme: z
                .enum(["light", "dark"])
                .optional()
                .describe("Color scheme the template is made for."),
            contrast: z
                .enum(["normal", "high"])
                .optional()
                .describe("Contrast the template is made for."),
        })
        .optional()
        .describe(
            "What the template is optimized for. Required when there is more than one template.",
        ),
});

const RenderingSchema = z
    .looseObject({
        simple: SimpleRenderingSchema.optional(),
        svg_templates: z
            .array(SvgTemplateSchema)
            .min(1)
            .refine(
                (templates) =>
                    templates.length === 1 ||
                    templates.every((template) => template.properties),
                "Every SVG template needs `properties` when there is more than one.",
            )
            .optional()
            .describe("SVG templates of the credential."),
    })
    .describe("Rendering information, one member per rendering method.");

const TypeMetadataDisplaySchema = localizedEntries(
    {
        name: z.string().min(1).describe("Name of the type for end users."),
        description: z
            .string()
            .optional()
            .describe("Description of the type for end users."),
        dir: DirSchema,
        rendering: RenderingSchema.optional(),
    },
    "locale",
).describe("Display information for the type, one entry per language.");

const ClaimPathSchema = z
    .array(z.union([z.string(), z.null(), z.number().int().min(0)]))
    .min(1)
    .describe(
        "Claim path: strings select object members, non-negative integers array elements, null all elements of an array.",
    );

const claimDisplay = (key: LanguageKey) =>
    localizedEntries(
        {
            label: z
                .string()
                .min(1)
                .describe("Label of the claim for end users."),
            description: z
                .string()
                .optional()
                .describe("Description of the claim for end users."),
            dir: DirSchema,
        },
        key,
    ).describe("Labels of the claim for end users, one entry per language.");

const SVG_ID = /^[A-Za-z_]\w*$/;

const TypeMetadataClaimSchema = z.looseObject({
    path: ClaimPathSchema,
    display: claimDisplay("locale").optional(),
    mandatory: z
        .boolean()
        .optional()
        .describe(
            "Whether the issuer must include the claim. Wallets check this, so keep it in line with the claims the configuration issues.",
        ),
    sd: z
        .enum(["always", "allowed", "never"])
        .optional()
        .describe(
            "Whether the claim is selectively disclosable. Wallets check this, so keep it in line with the disclosure frame.",
        ),
    svg_id: z
        .string()
        .regex(
            SVG_ID,
            "Use letters, digits and underscores, not starting with a digit.",
        )
        .optional()
        .describe("ID of the claim in the SVG templates; unique."),
});

const TypeMetadataClaimsSchema = z
    .array(TypeMetadataClaimSchema)
    .superRefine((claims, ctx) => {
        const seen = new Set<string>();
        claims.forEach((claim, index) => {
            if (claim.svg_id === undefined) return;
            if (claim.path.includes(null))
                ctx.addIssue({
                    code: "custom",
                    path: [index, "svg_id"],
                    message:
                        "A claim whose path contains null can select several values and cannot have an svg_id.",
                });
            if (seen.has(claim.svg_id))
                ctx.addIssue({
                    code: "custom",
                    path: [index, "svg_id"],
                    message: `svg_id ${claim.svg_id} is used by another claim.`,
                });
            seen.add(claim.svg_id);
        });
    })
    .describe("Metadata of the claims of the type.");

/** Maximum lengths of the UI labels TS12 Section 3.3.3 defines. */
const SCA_UI_LABEL_MAX_LENGTH: Readonly<Record<string, number>> = {
    affirmative_action_label: 30,
    denial_action_label: 30,
    transaction_title: 50,
    security_hint: 250,
};

const UiLabelsSchema = z
    .record(
        z.string().min(1),
        localizedEntries(
            { value: z.string().min(1).describe("Localized label.") },
            "lang",
        ).min(1),
    )
    .superRefine((labels, ctx) => {
        if (!("affirmative_action_label" in labels))
            ctx.addIssue({
                code: "custom",
                message:
                    "The UI labels need affirmative_action_label (TS12 Section 3.3.3).",
            });
        for (const [key, max] of Object.entries(SCA_UI_LABEL_MAX_LENGTH)) {
            labels[key]?.forEach((entry, index) => {
                if (entry.value.length > max)
                    ctx.addIssue({
                        code: "custom",
                        path: [key, index, "value"],
                        message: `${key} may have at most ${max} characters.`,
                    });
            });
        }
    })
    .describe(
        "Localized labels of the wallet's UI elements, by UI element identifier (TS12 Section 3.3.3).",
    );

const TransactionDataClaimSchema = z.looseObject({
    path: ClaimPathSchema,
    display: claimDisplay("either").optional(),
    mandatory: z
        .boolean()
        .optional()
        .describe("Whether the payload must contain the parameter."),
    visualisation: z
        .number()
        .int()
        .min(1)
        .max(4)
        .optional()
        .describe(
            "How prominently wallets show the parameter, from 1 (prominent) to 4 (may be omitted); 3 when absent.",
        ),
});

/** Members of a transaction data type of which at most one may be set (TS12 Section 4.1). */
const EXCLUSIVE_PAIRS = [
    ["schema", "schema_uri"],
    ["claims", "claims_uri"],
    ["ui_labels", "ui_labels_uri"],
] as const;

const TransactionDataTypeSchema = z
    .looseObject({
        schema: z
            .union([z.string().min(1), z.record(z.string(), z.unknown())])
            .optional()
            .describe(
                "JSON Schema of the transaction data payload, embedded or as an identifier the wallet knows such as urn:eudi:sca:payment:1. Not with schema_uri.",
            ),
        schema_uri: z
            .string()
            .min(1)
            .optional()
            .describe("URI of the payload's JSON Schema. Not with schema."),
        "schema_uri#integrity": IntegritySchema.optional().describe(
            "Integrity metadata of the document at schema_uri (TS12 Section 4.1.2).",
        ),
        claims: z
            .array(TransactionDataClaimSchema)
            .optional()
            .describe(
                "Labels and visualisation levels of the payload parameters. Not with claims_uri.",
            ),
        claims_uri: z
            .string()
            .min(1)
            .optional()
            .describe("URI of the claims array. Not with claims."),
        "claims_uri#integrity": IntegritySchema.optional().describe(
            "Integrity metadata of the document at claims_uri (TS12 Section 4.1.2).",
        ),
        ui_labels: UiLabelsSchema.optional(),
        ui_labels_uri: z
            .string()
            .min(1)
            .optional()
            .describe("URI of the UI label catalogue. Not with ui_labels."),
        "ui_labels_uri#integrity": IntegritySchema.optional().describe(
            "Integrity metadata of the document at ui_labels_uri (TS12 Section 4.1.2).",
        ),
    })
    .superRefine((type, ctx) => {
        for (const [embedded, referenced] of EXCLUSIVE_PAIRS) {
            if (type[embedded] !== undefined && type[referenced] !== undefined)
                ctx.addIssue({
                    code: "custom",
                    path: [referenced],
                    message: `Set either ${embedded} or ${referenced}, not both.`,
                });
        }
    });

const TransactionDataTypesSchema = z
    .record(
        z.string().min(1).describe("Transaction data type URI."),
        TransactionDataTypeSchema,
    )
    .describe(
        "Transaction data types a relying party may request with this credential, by type URI (EUDI Wallet TS12 Section 4.1). Required for SCA attestations.",
    );

export const VctSchema = z
    .object({
        vct: z.string().optional().describe("VCT identifier."),
        name: z.string().optional().describe("Human-readable VCT name."),
        description: z
            .string()
            .optional()
            .describe("Optional VCT description."),
        extends: z.string().optional().describe("Optional base VCT reference."),
        // Kept as plain strings: CredentialConfig v11 accepted any string here,
        // so the SRI check of IntegritySchema would refuse stored documents.
        "extends#integrity": z
            .string()
            .optional()
            .describe("Integrity hash for the extends reference."),
        schema_uri: z
            .string()
            .optional()
            .describe("Optional schema URI for the VCT."),
        "schema_uri#integrity": z
            .string()
            .optional()
            .describe("Integrity hash for schema_uri."),
        display: TypeMetadataDisplaySchema.optional(),
        claims: TypeMetadataClaimsSchema.optional(),
        category: z
            .string()
            .min(1)
            .optional()
            .describe(
                `Category of the attestation. ${SCA_ATTESTATION_CATEGORY} makes wallets process it as an SCA attestation (EUDI Wallet TS12 Section 3).`,
            ),
        transaction_data_types: TransactionDataTypesSchema.optional(),
    })
    .describe("Structured VCT metadata.")
    .strict()
    .superRefine((metadata, ctx) => {
        if (
            metadata.category === SCA_ATTESTATION_CATEGORY &&
            Object.keys(metadata.transaction_data_types ?? {}).length === 0
        )
            ctx.addIssue({
                code: "custom",
                path: ["transaction_data_types"],
                message:
                    "An SCA attestation needs at least one transaction data type (TS12 Section 4.1).",
            });
    });
