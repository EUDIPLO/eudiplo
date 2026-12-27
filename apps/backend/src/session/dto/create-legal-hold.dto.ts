import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";

const CreateLegalHoldSchema = z
    .object({
        sessionId: z.string().trim().pipe(z.guid()).optional(),
        reference: z.string().trim().min(1).max(255).optional(),
        reason: z.string().trim().min(1).max(500),
    })
    .strict()
    .refine(
        (hold) =>
            (hold.sessionId === undefined) !== (hold.reference === undefined),
        { message: "Name exactly one of sessionId or reference" },
    );

/**
 * DTO for setting a legal hold on one session or on every session with a
 * reference.
 */
export class CreateLegalHoldDto extends createZodDto(CreateLegalHoldSchema) {
    @ApiPropertyOptional({
        description:
            "The ID of the session to hold. Name exactly one of sessionId or reference.",
        format: "uuid",
    })
    sessionId?: string;

    @ApiPropertyOptional({
        description:
            "The session reference to hold: every session of the tenant with this reference, also sessions created later. Name exactly one of sessionId or reference.",
        maxLength: 255,
    })
    reference?: string;

    @ApiProperty({
        description:
            "Why the hold is set, for example a case number. Stored in plaintext with the hold and in the audit log: never put personal data into it.",
        maxLength: 500,
        example: "case 2026-114",
    })
    reason!: string;
}
