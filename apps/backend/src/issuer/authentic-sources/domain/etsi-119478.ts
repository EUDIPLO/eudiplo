import { z } from "zod";

/**
 * Messages of the HTTP / OAuth authentic source interface, ETSI TS 119 478
 * V1.1.1 clause 6.1 and Annex B. Field names as in its OpenAPI; unknown
 * fields are kept, so that the evidence digest covers the whole answer.
 */

/** Prefix of the verification result URIs: an identifier, never fetched. */
const RESULT = "http://uri.etsi.org/19478/VerificationResult/"; // NOSONAR: identifier from ETSI TS 119 478, never fetched

const VerificationResult = {
    Match: `${RESULT}Match`,
    NoMatch: `${RESULT}NoMatch`,
    MatchWithVariation: `${RESULT}MatchWithVariation`,
    Unknown: `${RESULT}Unknown`,
} as const;

const JsonObject = z.record(z.string(), z.unknown());

/** `provider` and `authenticSource` of an answer. */
const ProviderSchema = z.looseObject({
    legalName: z.string(),
});

const AttributeSchema = z.looseObject({
    attributeIdentifier: z.string(),
    attributeValue: JsonObject,
});

const AttributeVerificationResultSchema = z.looseObject({
    attributeIdentifier: z.string(),
    attributeVerificationResult: z.enum([
        VerificationResult.Match,
        VerificationResult.NoMatch,
        VerificationResult.MatchWithVariation,
        VerificationResult.Unknown,
    ]),
    attributeValue: JsonObject.optional(),
});

export const VerifyResponseSchema = z.looseObject({
    attributeVerificationResults: z
        .array(AttributeVerificationResultSchema)
        .optional(),
    provider: ProviderSchema,
    authenticSource: ProviderSchema.optional(),
});

export type VerifyResponse = z.infer<typeof VerifyResponseSchema>;

export const RetrieveResponseSchema = z.looseObject({
    attributes: z.array(AttributeSchema).optional(),
    provider: ProviderSchema,
    authenticSource: ProviderSchema.optional(),
});

export type RetrieveResponse = z.infer<typeof RetrieveResponseSchema>;

/** The legal names an answer gives, for the evidence. */
export function providerNames(body: {
    provider: { legalName: string };
    authenticSource?: { legalName: string };
}): { provider: string; authenticSource?: string } {
    return {
        provider: body.provider.legalName,
        ...(body.authenticSource
            ? { authenticSource: body.authenticSource.legalName }
            : {}),
    };
}
