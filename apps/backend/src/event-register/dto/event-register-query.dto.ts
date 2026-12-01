import { ApiPropertyOptional } from "@nestjs/swagger";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import {
    orderedRange,
    repeatable,
    timestamp,
} from "../../shared/common/zod/query-params.js";
import { EVENT_TYPE_NAMES, type EventType } from "../domain/event-types.js";

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 1000;

const RangeSchema = z
    .object({
        from: timestamp.optional(),
        to: timestamp.optional(),
    })
    .strict()
    .refine(...orderedRange("from", "to"));

/** Time range of `GET /api/events/export` and `GET /api/events/verify`. */
export class EventRangeQueryDto extends createZodDto(RangeSchema) {
    @ApiPropertyOptional({
        type: String,
        format: "date-time",
        description:
            "Only events recorded at or after this time (ISO 8601 with offset). Without it, the range starts at the tenant's first stored event.",
    })
    declare from?: Date;

    @ApiPropertyOptional({
        type: String,
        format: "date-time",
        description:
            "Only events recorded at or before this time (ISO 8601 with offset). Without it, the range ends at the tenant's last event.",
    })
    declare to?: Date;
}

const ListSchema = z
    .object({
        sessionId: z.string().trim().min(1).max(255).optional(),
        type: repeatable(
            z.enum(EVENT_TYPE_NAMES as [EventType, ...EventType[]]),
        ).optional(),
        afterSequence: z.coerce.number().int().min(0).optional(),
        limit: z.coerce
            .number()
            .int()
            .min(1)
            .max(MAX_LIMIT)
            .default(DEFAULT_LIMIT),
    })
    .strict();

/** Query of `GET /api/events`. */
export class EventListQueryDto extends createZodDto(ListSchema) {
    @ApiPropertyOptional({ description: "Only events of this session" })
    declare sessionId?: string;

    @ApiPropertyOptional({
        enum: EVENT_TYPE_NAMES,
        isArray: true,
        description:
            "Only events of these types. Repeat the parameter for several.",
    })
    declare type?: EventType[];

    @ApiPropertyOptional({
        type: Number,
        description:
            "Only events with a greater sequence number: pass the last sequence of the previous page to read on.",
    })
    declare afterSequence?: number;

    @ApiPropertyOptional({
        type: Number,
        description: `Maximum number of events (1–${MAX_LIMIT}, default ${DEFAULT_LIMIT})`,
    })
    limit: number = DEFAULT_LIMIT;
}
