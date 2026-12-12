import { z } from "zod";

/**
 * Per-claim source rules of a credential configuration: which sources may
 * supply each claim, in order, how old a value may be, what happens when no
 * source supplies one, and an optional check of the value at an authentic
 * source (ETSI TS 119 478 I2 Verify).
 */

const CLAIM_SOURCE_TYPES = ["attributeProvider", "etsi-119478"] as const;

const SOURCE_ID = z.string().min(1).max(255);

/**
 * An attribute identifier: a URI (ETSI TS 119 478 REQ-ASIP-6.1.1.1-06-01),
 * for example a URN from the catalogue of attributes.
 */
export const AttributeIdentifierSchema = z
    .string()
    .min(1)
    .max(2048)
    .refine(
        (value) => /^[a-z][a-z0-9+.-]*:\S+$/i.test(value) && !!URL.parse(value),
        { message: "must be a URI" },
    )
    .describe(
        "Attribute identifier (a URI, for example a URN from the catalogue of attributes) at the authentic source.",
    );

/** Claim path of a configured field, object keys only. */
export const ClaimSourcePathSchema = z
    .array(
        z
            .string()
            .min(1)
            .max(256)
            .refine(
                (segment) =>
                    !["__proto__", "prototype", "constructor"].includes(
                        segment,
                    ),
                { message: "is not allowed as a claim path segment" },
            ),
    )
    .min(1)
    .max(16)
    .describe(
        'Claim path as in `fields[].path`, object keys only, for example ["address", "locality"].',
    );

const ClaimSourceRefSchema = z
    .object({
        type: z
            .enum(CLAIM_SOURCE_TYPES)
            .describe(
                "`attributeProvider`: an attribute provider of the tenant (the HTTP attribute provider contract). `etsi-119478`: an authentic source of the issuance configuration (`authenticSources`), called with I3 Retrieve.",
            ),
        id: SOURCE_ID.describe(
            "ID of the attribute provider or of the authentic source.",
        ),
    })
    .strict()
    .describe("One permitted source of a claim.");

export type ClaimSourceRef = z.output<typeof ClaimSourceRefSchema>;

const ClaimVerificationSchema = z
    .object({
        source: SOURCE_ID.describe(
            "ID of the authentic source (`authenticSources` of the issuance configuration) that checks the value with I2 Verify. It needs a `verifyEndpoint`.",
        ),
        attributeIdentifier: AttributeIdentifierSchema,
        useAuthenticSourceValue: z
            .boolean()
            .optional()
            .describe(
                "On `MatchWithVariation`, issue the value the authentic source returned instead of the one checked. Default true.",
            ),
        onUnverified: z
            .enum(["fail", "defer"])
            .optional()
            .describe(
                "What happens on `NoMatch`, `Unknown`, a missing result or an error: `fail` (default) refuses the credential request, `defer` answers the wallet with a deferred transaction.",
            ),
    })
    .strict()
    .describe(
        "Check the value at an authentic source (ETSI TS 119 478 I2 Verify) before it is issued. The value must be a JSON object that follows the attribute's schema in the catalogue of attributes.",
    );

const ClaimSourceRuleSchema = z
    .object({
        path: ClaimSourcePathSchema,
        sources: z
            .array(ClaimSourceRefSchema)
            .min(1)
            .max(8)
            .describe(
                "Permitted sources of the claim, tried in order until one supplies a value that is recent enough. A source that errors or times out counts as unavailable.",
            ),
        maxAgeSeconds: z
            .number()
            .int()
            .positive()
            .optional()
            .describe(
                "Oldest acceptable value in seconds, measured from the time the source says it retrieved the data (`retrieved_at` of an attribute provider answer; the time of the answer when it gives none).",
            ),
        onMissing: z
            .enum(["fail", "defer", "omit"])
            .optional()
            .describe(
                "What happens when no permitted source supplies a recent enough value: `fail` (default) refuses the credential request, `defer` answers the wallet with a deferred transaction, `omit` issues the credential without the claim.",
            ),
        verify: ClaimVerificationSchema.optional(),
    })
    .strict()
    .describe("Where one claim comes from.");

export type ClaimSourceRule = z.output<typeof ClaimSourceRuleSchema>;

export const ClaimSourcesSchema = z
    .object({
        claims: z
            .array(ClaimSourceRuleSchema)
            .min(1)
            .max(64)
            .describe(
                "Rules per claim. Claims without a rule keep their `defaultValue`. Each source is called at most once per credential request.",
            ),
        deferInterval: z
            .number()
            .int()
            .positive()
            .max(86400)
            .optional()
            .describe(
                "Polling interval in seconds suggested to the wallet when a rule defers the credential. Default 5.",
            ),
    })
    .strict()
    .superRefine((value, context) => {
        const paths = new Set<string>();
        const verified = new Set<string>();
        value.claims.forEach((rule, index) => {
            const key = JSON.stringify(rule.path);
            if (paths.has(key)) {
                context.addIssue({
                    code: "custom",
                    path: ["claims", index, "path"],
                    message: `claim ${rule.path.join(".")} has more than one rule`,
                });
            }
            paths.add(key);
            const sources = new Set<string>();
            rule.sources.forEach((source, sourceIndex) => {
                const sourceKey = `${source.type}\u0000${source.id}`;
                if (sources.has(sourceKey)) {
                    context.addIssue({
                        code: "custom",
                        path: ["claims", index, "sources", sourceIndex],
                        message: `source ${source.type} '${source.id}' is listed twice`,
                    });
                }
                sources.add(sourceKey);
            });
            if (rule.verify) {
                // One I2 request per source carries every verified claim, and
                // results are matched by attribute identifier.
                const pair = JSON.stringify([
                    rule.verify.source,
                    rule.verify.attributeIdentifier,
                ]);
                if (verified.has(pair)) {
                    context.addIssue({
                        code: "custom",
                        path: ["claims", index, "verify"],
                        message: `attribute '${rule.verify.attributeIdentifier}' is verified at source '${rule.verify.source}' by another claim`,
                    });
                }
                verified.add(pair);
            }
        });
    })
    .describe(
        "Per-claim source rules: permitted sources in order, maximum age, what happens when no source answers, and an optional verification at an authentic source. Without them, claims come from `attributeProviderId` or the offer as before.",
    );

export type ClaimSources = z.output<typeof ClaimSourcesSchema>;
