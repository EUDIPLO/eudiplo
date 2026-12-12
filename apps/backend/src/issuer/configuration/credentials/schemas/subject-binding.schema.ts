import { z } from "zod";

/**
 * The subject-binding rule: which claims of the presented PID must equal
 * which claims of the source (attribute provider or deferred completion)
 * before a credential is issued. Self-contained, so that an issuance policy
 * can reference the same block later.
 */

const SUBJECT_BINDING_NORMALIZATIONS = [
    "case",
    "diacritics",
    "whitespace",
    "date",
] as const;

const SUBJECT_BINDING_ACTIONS = ["issue", "defer", "reject"] as const;

const ClaimPathSchema = z
    .array(z.union([z.string().min(1).max(256), z.number().int().min(0)]))
    .min(1)
    .max(16)
    .describe(
        'Claim path: object keys and array indices from the top of the claims, for example ["address", "locality"].',
    );

const SubjectBindingFieldSchema = z
    .object({
        presented: ClaimPathSchema.describe(
            'Path of the claim in the presented credential, for example ["family_name"]. For mDOC, the element identifier without its namespace.',
        ),
        source: ClaimPathSchema.describe(
            'Path of the claim in the claims to issue (from the attribute provider, the offer or the deferred completion), for example ["surname"].',
        ),
        normalize: z
            .array(z.enum(SUBJECT_BINDING_NORMALIZATIONS))
            .max(SUBJECT_BINDING_NORMALIZATIONS.length)
            .optional()
            .describe(
                "Normalisations applied to both values before they are compared: case (lower case), diacritics (accents removed), whitespace (trimmed, inner runs collapsed to one space), date (dates in YYYY-MM-DD, YYYYMMDD, DD.MM.YYYY or ISO 8601 date-time compared by calendar date). Without any, the values must be equal after Unicode NFC normalisation.",
            ),
    })
    .strict()
    .describe("One pair of claims that must hold the same value.");

export const SubjectBindingActionSchema = z.enum(SUBJECT_BINDING_ACTIONS);

export const SubjectBindingSchema = z
    .object({
        credentialQueryId: z
            .string()
            .min(1)
            .max(256)
            .optional()
            .describe(
                "Credential query ID (DCQL `credentials[].id`) of the presented PID. Optional when the wallet presented exactly one credential query.",
            ),
        fields: z
            .array(SubjectBindingFieldSchema)
            .min(1)
            .max(32)
            .describe("Claim pairs to compare (at most 32); all must match."),
        onMatch: SubjectBindingActionSchema.optional().describe(
            "Action when every pair matches: issue (default), defer or reject.",
        ),
        onMismatch: SubjectBindingActionSchema.optional().describe(
            "Action when a pair differs: issue, defer or reject (default).",
        ),
        onIncomplete: SubjectBindingActionSchema.optional().describe(
            "Action when a claim is missing on either side, or no presented credential is found: issue, defer or reject (default).",
        ),
    })
    .strict()
    .describe(
        "Checks that the claims to issue (from the attribute provider, the offer or a deferred completion) belong to the person whose credential (usually the PID) was presented before issuance. The attribute provider response then has to carry the session ID.",
    );

export type SubjectBindingRule = z.output<typeof SubjectBindingSchema>;
export type SubjectBindingNormalization =
    (typeof SUBJECT_BINDING_NORMALIZATIONS)[number];
