import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import { UUID_TEXT_PATTERN } from "../../shared/utils/uuid-text.js";

const CreateLegalHoldSchema = z
    .object({
        sessionId: z
            .string()
            .trim()
            .regex(new RegExp(UUID_TEXT_PATTERN), "Invalid session UUID")
            .optional(),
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
            "The UUID of a stored session to hold. PostgreSQL UUID spellings are accepted; SQLite requires the exact stored ID. Name exactly one of sessionId or reference.",
        pattern: String.raw`^\s*${UUID_TEXT_PATTERN.slice(1, -1)}\s*$`,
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
