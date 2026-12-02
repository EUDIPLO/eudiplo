import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import {
    MAX_LISTED_CHANGE_EVENTS,
    STATUS_LIST_PUBLICATION_TRIGGERS,
    type StatusListPublicationTrigger,
} from "../domain/status-list-publication-record.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

const PublicationQuerySchema = z
    .object({
        beforeSequence: z.coerce.number().int().min(1).optional(),
        limit: z.coerce
            .number()
            .int()
            .min(1)
            .max(MAX_LIMIT)
            .default(DEFAULT_LIMIT),
    })
    .strict();

/** Query of `GET /api/status-lists/{listId}/publications`. */
export class StatusListPublicationQueryDto extends createZodDto(
    PublicationQuerySchema,
) {
    @ApiPropertyOptional({
        type: Number,
        description:
            "Only publications recorded before this event sequence: pass the last sequence of the previous page to read on.",
    })
    declare beforeSequence?: number;

    @ApiPropertyOptional({
        type: Number,
        description: `Maximum number of publications (1–${MAX_LIMIT}, default ${DEFAULT_LIMIT})`,
    })
    limit: number = DEFAULT_LIMIT;
}

/** The status changes a publication includes. */
export class StatusListPublishedChangesDto {
    @ApiProperty({
        description:
            "Number of `credential.status_changed` events whose values the tokens include and the previous tokens of the list did not",
    })
    count!: number;

    @ApiProperty({
        type: Number,
        nullable: true,
        description: "Sequence of the first of these events, if any",
    })
    firstSequence!: number | null;

    @ApiProperty({
        type: Number,
        nullable: true,
        description: "Sequence of the last of these events, if any",
    })
    lastSequence!: number | null;

    @ApiPropertyOptional({
        type: [String],
        description: `IDs of these events, when there are at most ${MAX_LISTED_CHANGE_EVENTS}`,
    })
    eventIds?: string[];
}

/** One publication of a status list, from its `status_list.published` event. */
export class StatusListPublicationDto {
    @ApiProperty({ description: "ID of the `status_list.published` event" })
    eventId!: string;

    @ApiProperty({ description: "Sequence of the event in the register" })
    sequence!: number;

    @ApiProperty({
        description:
            "When the tokens were stored and served from then on, UTC (`YYYY-MM-DDTHH:mm:ss.sssZ`)",
    })
    timestamp!: string;

    @ApiProperty({
        enum: STATUS_LIST_PUBLICATION_TRIGGERS,
        description: "What led to the new tokens",
    })
    trigger!: StatusListPublicationTrigger;

    @ApiProperty({ description: "List version the tokens were signed from" })
    listVersion!: number;

    @ApiProperty({
        type: Number,
        nullable: true,
        description:
            "List version of the previous recorded publication; null for the first, or when the previous record was not found",
    })
    previousListVersion!: number | null;

    @ApiProperty({ description: "`iat` of both tokens (seconds since epoch)" })
    iat!: number;

    @ApiProperty({ description: "`exp` of both tokens (seconds since epoch)" })
    exp!: number;

    @ApiProperty({ description: "`ttl` of both tokens (seconds)" })
    ttl!: number;

    @ApiProperty({
        description:
            "`sha-256:` and the hex SHA-256 of the JWT as served (`application/statuslist+jwt`)",
    })
    jwtDigest!: string;

    @ApiProperty({
        description:
            "`sha-256:` and the hex SHA-256 of the CWT bytes as served (`application/statuslist+cwt`)",
    })
    cwtDigest!: string;

    @ApiProperty({ type: StatusListPublishedChangesDto })
    changes!: StatusListPublishedChangesDto;
}
