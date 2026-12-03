import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { createZodDto } from "nestjs-zod";
import { S3StatusListPublicationSchema } from "../../../auth/tenant/schemas/status-list-publication.schema.js";

/**
 * The tenant's status list publication target. In responses, a literal
 * `secretAccessKey` is `<redacted>`; a secret reference is shown.
 */
export class StatusListPublicationTargetDto extends createZodDto(
    S3StatusListPublicationSchema,
) {}

/** The state of the push of one status list to the publication target. */
export class StatusListPublicationStateDto {
    @ApiProperty({
        description:
            "Whether the list's current tokens still have to be pushed to the publication target.",
    })
    pending!: boolean;

    @ApiPropertyOptional({
        description: "When the tokens were last pushed.",
        type: String,
        format: "date-time",
        nullable: true,
    })
    publishedAt!: Date | null;

    @ApiProperty({
        description: "Failed pushes since the last successful one.",
        example: 0,
    })
    attempts!: number;

    @ApiPropertyOptional({
        description: "When a failed push is tried again.",
        type: String,
        format: "date-time",
        nullable: true,
    })
    retryAt!: Date | null;

    @ApiPropertyOptional({
        description: "Why the last push failed; null after a successful one.",
        type: String,
        nullable: true,
    })
    error!: string | null;
}
