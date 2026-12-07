import { ApiProperty } from "@nestjs/swagger";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";

export const KmsProviderMoveSchema = z
    .object({
        to: z
            .string()
            .trim()
            .min(1)
            .max(255)
            .describe(
                "ID of the provider of the global kms.json the key chains move to. Its tenants must list only this tenant, and it must have the source's type.",
            ),
    })
    .strict()
    .describe(
        "Moves the tenant's key chains on one of its own KMS providers to a provider of the global kms.json.",
    );

/** Body of `POST /api/tenant/{id}/kms-providers/{provider}/move`. */
export class KmsProviderMoveDto extends createZodDto(KmsProviderMoveSchema) {
    @ApiProperty({
        description:
            "ID of the provider of the global kms.json the key chains move to. Its tenants must list only this tenant, and it must have the source's type.",
        example: "hsm-globex",
    })
    to!: string;
}

/** Response of a move: the key chains that now name the target provider. */
export class KmsProviderMoveResponseDto {
    @ApiProperty({
        description: "ID of the tenant's own provider the key chains left.",
        example: "hsm",
    })
    from!: string;

    @ApiProperty({
        description: "ID of the provider of the global kms.json they now use.",
        example: "hsm-globex",
    })
    to!: string;

    @ApiProperty({
        description:
            "IDs of the key chains that moved, sorted. Empty when no key chain of the tenant used the source.",
        type: [String],
        example: ["pid-signing", "status-list"],
    })
    keyChains!: string[];
}
