import {
    CLAIM_FIELD_FORMAT_TYPE_MESSAGE,
    CLAIM_FIELD_FORMATS,
    claimFieldFormatAllowed,
} from "@eudiplo/config-format/claim-formats.js";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import { ClaimConstraintsSchema } from "../schemas/claim-constraints.schema.js";

const FieldDisplaySchema = z
    .object({
        locale: z.string(),
        name: z.string(),
        description: z.string().optional(),
    })
    .strict();

const ClaimFieldDefinitionSchema: z.ZodType<any> = z.lazy(() =>
    z
        .object({
            path: z.array(z.union([z.string(), z.number(), z.null()])),
            type: z.enum([
                "string",
                "number",
                "integer",
                "boolean",
                "object",
                "array",
            ]),
            format: z.enum(CLAIM_FIELD_FORMATS).optional(),
            defaultValue: z.unknown().optional(),
            mandatory: z.boolean().optional(),
            disclosable: z.boolean().optional(),
            namespace: z.string().optional(),
            display: z.array(FieldDisplaySchema).optional(),
            constraints: ClaimConstraintsSchema.optional(),
            children: z.array(ClaimFieldDefinitionSchema).optional(),
        })
        .strict()
        .refine(claimFieldFormatAllowed, {
            path: ["format"],
            message: CLAIM_FIELD_FORMAT_TYPE_MESSAGE,
        }),
);

export class FieldDisplayDto extends createZodDto(FieldDisplaySchema) {
    locale!: string;

    @ApiProperty({ description: "Display name", example: "Given Name" })
    name!: string;

    @ApiPropertyOptional({
        description: "Optional display description",
        example: "Primary first name",
    })
    description?: string;
}

export class ClaimFieldDefinitionDto extends createZodDto(
    ClaimFieldDefinitionSchema,
) {
    @ApiProperty({
        description:
            "Path to claim value. For nested child fields this can be relative to the parent path.",
        example: ["address", "locality"],
        type: "array",
        items: {
            oneOf: [{ type: "string" }, { type: "number" }, { type: "null" }],
        },
    })
    path!: Array<string | number | null>;

    @ApiProperty({
        description: "Claim value type",
        enum: ["string", "number", "integer", "boolean", "object", "array"],
    })
    type!: "string" | "number" | "integer" | "boolean" | "object" | "array";

    @ApiPropertyOptional({
        description:
            'JSON Schema format of a "string" claim. "date" requires an RFC 3339 full-date (YYYY-MM-DD), "date-time" an RFC 3339 date-time and "byte" a base64 or base64url value (not a data URL); claims that do not match are refused at issuance. mDOC credentials encode the claim as full-date (CBOR tag 1004, RFC 8943), tdate (CBOR tag 0, in UTC with whole seconds) or a byte string (bstr) of the decoded bytes, SD-JWT VC credentials issue the string unchanged. Without a format, mDOC credentials issue the claim as a text string. mDOC image elements (portrait and signature_usual_mark of the mDL, portrait of org.iso.23220.1 and of the PID) require "byte".',
        enum: CLAIM_FIELD_FORMATS,
    })
    format?: "date" | "date-time" | "byte";

    @ApiPropertyOptional({
        description: "Default value",
        oneOf: [
            { type: "string" },
            { type: "number" },
            { type: "boolean" },
            { type: "object", additionalProperties: true },
            { type: "array", items: {} },
            { type: "null" },
        ],
    })
    defaultValue?: unknown;

    @ApiPropertyOptional({ description: "Whether claim is mandatory" })
    mandatory?: boolean;

    @ApiPropertyOptional({
        description: "Whether claim is disclosable in SD-JWT",
    })
    disclosable?: boolean;

    @ApiPropertyOptional({
        description:
            "Namespace for mDOC field. When omitted, a child field takes the namespace set on its parent; otherwise the first segment of a nested path is used (for a child, its full path including the parent). Set it on every top-level field: a default value without a namespace is not issued.",
        example: "eu.europa.ec.eudi.pid.1",
    })
    namespace?: string;

    @ApiPropertyOptional({ type: () => [FieldDisplayDto] })
    display?: FieldDisplayDto[];

    @ApiPropertyOptional({
        description:
            "JSON Schema 2020-12 validation keywords for this field. Only the JSON Schema keywords listed under Constraints in the claims documentation are accepted (validation keywords such as pattern, minLength or enum, subschemas such as items or properties, and annotations); other keys, such as $ref or format (use the field's format instead), are refused.",
        type: Object,
    })
    constraints?: Record<string, unknown>;

    @ApiPropertyOptional({
        description:
            "Optional nested child fields. Child paths may be specified relative to the parent field path.",
        type: () => [ClaimFieldDefinitionDto],
    })
    children?: ClaimFieldDefinitionDto[];
}
