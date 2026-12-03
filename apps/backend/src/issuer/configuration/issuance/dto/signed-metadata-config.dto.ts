import { ApiPropertyOptional } from "@nestjs/swagger";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";

const SignedMetadataConfigSchema = z
    .object({
        enabled: z.boolean().optional(),
        keyChainId: z.string().min(1).optional(),
        lifetimeSeconds: z.coerce
            .number()
            .int()
            .min(60)
            .max(31536000)
            .optional(),
    })
    .strict();

/**
 * Settings for signed Credential Issuer metadata (OpenID4VCI 1.0 Section
 * 12.2.3). Without them, the tenant's default access key chain signs.
 */
export class SignedMetadataConfig extends createZodDto(
    SignedMetadataConfigSchema,
) {
    @ApiPropertyOptional({
        description:
            "Whether a request with Accept: application/jwt gets the metadata as a signed JWT. false serves unsigned JSON only.",
        default: true,
    })
    enabled?: boolean;

    @ApiPropertyOptional({
        description:
            'ID of a key chain with usage type "access" and a certificate issued by a CA (not self-signed) that signs the Credential Issuer metadata, instead of the tenant\'s default access key chain. Its certificate chain goes into the x5c header.',
        example: "issuer-access",
    })
    keyChainId?: string;

    @ApiPropertyOptional({
        description:
            "Lifetime (exp - iat) of the signed metadata in seconds. Defaults to 86400.",
        minimum: 60,
        maximum: 31536000,
        default: 86400,
    })
    lifetimeSeconds?: number;
}
