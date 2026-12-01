import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import { StatusChangeReasonFields } from "./status-update.dto.js";

/** The most references one bulk revocation names. */
const MAX_BULK_REVOCATION_REFERENCES = 1000;

const CreateBulkRevocationSchema = z
    .object({
        keyChainId: z
            .string()
            .min(1)
            .optional()
            .describe(
                "Revoke the credentials signed with this key chain, for example after a key compromise. Credentials issued before EUDIPLO recorded the signing key chain with the status entry are not matched; revoke those by credentialConfigurationId.",
            ),
        credentialConfigurationId: z
            .string()
            .min(1)
            .optional()
            .describe(
                "Revoke the credentials of this credential configuration.",
            ),
        issuedFrom: z.iso
            .datetime({ offset: true })
            .optional()
            .describe(
                "Revoke only credentials issued at or after this time (ISO 8601). Credentials issued before EUDIPLO recorded the issuance time are not matched by a time range.",
            ),
        issuedTo: z.iso
            .datetime({ offset: true })
            .optional()
            .describe(
                "Revoke only credentials issued at or before this time (ISO 8601).",
            ),
        references: z
            .array(z.string().min(1).max(255))
            .min(1)
            .max(MAX_BULK_REVOCATION_REFERENCES)
            .optional()
            .describe(
                "Revoke the credentials issued for offers with one of these `reference`s. Credentials issued before EUDIPLO recorded the reference with the status entry are not matched; revoke those with POST /api/session/revoke-by-reference.",
            ),
        reason: StatusChangeReasonFields.reason.unwrap(),
        comment: StatusChangeReasonFields.comment,
    })
    .strict()
    .refine(
        (value) =>
            value.keyChainId !== undefined ||
            value.credentialConfigurationId !== undefined ||
            value.issuedFrom !== undefined ||
            value.issuedTo !== undefined ||
            value.references !== undefined,
        {
            message:
                "Name at least one of keyChainId, credentialConfigurationId, issuedFrom, issuedTo and references.",
        },
    )
    .refine(
        (value) =>
            value.issuedFrom === undefined ||
            value.issuedTo === undefined ||
            Date.parse(value.issuedFrom) <= Date.parse(value.issuedTo),
        {
            message: "issuedFrom must not be after issuedTo.",
            path: ["issuedTo"],
        },
    )
    .describe(
        "A bulk revocation: every credential of the tenant that matches all given filters and was issued before the job was created is revoked.",
    );

export class CreateBulkRevocationDto extends createZodDto(
    CreateBulkRevocationSchema,
) {}

/** The filter of a bulk revocation job, as stored. */
export class BulkRevocationFilterDto {
    @ApiPropertyOptional()
    keyChainId?: string;

    @ApiPropertyOptional()
    credentialConfigurationId?: string;

    @ApiPropertyOptional({ format: "date-time" })
    issuedFrom?: string;

    @ApiPropertyOptional({ format: "date-time" })
    issuedTo?: string;

    @ApiPropertyOptional({ type: [String] })
    references?: string[];
}

/** A bulk revocation job and its progress. */
export class BulkRevocationDto {
    @ApiProperty()
    id!: string;

    @ApiProperty({
        description:
            "`pending` until a worker picks the job up, `running`, then `completed` or `failed`. A job interrupted by a restart is continued by the next worker within a few minutes.",
        enum: ["pending", "running", "completed", "failed"],
    })
    state!: "pending" | "running" | "completed" | "failed";

    @ApiProperty({ type: () => BulkRevocationFilterDto })
    filter!: BulkRevocationFilterDto;

    @ApiProperty()
    reason!: string;

    @ApiPropertyOptional()
    comment?: string;

    @ApiProperty({
        description:
            "Credentials that matched the filter when the job was created.",
    })
    requested!: number;

    @ApiProperty({
        description:
            "Matching credentials handled so far. Equals `requested` once the job is completed.",
    })
    processed!: number;

    @ApiProperty({
        description:
            "Credentials this job revoked; the other processed credentials were revoked already.",
    })
    revoked!: number;

    @ApiProperty({
        description:
            "Processed credentials whose status list tokens were signed again right away. Stays 0 when the tenant does not publish on every update (`immediateUpdate: false`); the lists are then signed on the first fetch after their TTL.",
    })
    published!: number;

    @ApiPropertyOptional({ description: "Why the job failed." })
    error?: string;

    @ApiProperty({
        description: "Who created the job.",
        enum: ["user", "client", "system"],
    })
    createdByType!: "user" | "client" | "system";

    @ApiPropertyOptional()
    createdById?: string;

    @ApiProperty({ format: "date-time" })
    createdAt!: string;

    @ApiProperty({ format: "date-time" })
    updatedAt!: string;

    @ApiPropertyOptional({ format: "date-time" })
    completedAt?: string;
}
