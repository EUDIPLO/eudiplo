import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import {
    HELD_UNTIL,
    WebhookDeliveryStatus,
    type WebhookEventRecord,
    webhookEventBody,
} from "../domain/webhook-event.js";
import { WEBHOOK_EVENTS, type WebhookEvent } from "../domain/webhook-events.js";

const MAX_WEBHOOK_EVENT_PAGE = 500;

const WebhookEventQuerySchema = z
    .object({
        after: z.coerce.number().int().min(0).default(0),
        limit: z.coerce
            .number()
            .int()
            .min(1)
            .max(MAX_WEBHOOK_EVENT_PAGE)
            .default(100),
        webhookEndpointId: z.string().trim().min(1).max(255).optional(),
        status: z.enum(WebhookDeliveryStatus).optional(),
    })
    .strict();

/** The cursor of the event API. */
export class WebhookEventQueryDto extends createZodDto(
    WebhookEventQuerySchema,
) {
    @ApiPropertyOptional({
        description:
            "Return the events whose sequence is greater than this: 0 for the first page, `next` of the previous page afterwards.",
        default: 0,
        minimum: 0,
    })
    after: number = 0;

    @ApiPropertyOptional({
        description: "Most events per page.",
        default: 100,
        minimum: 1,
        maximum: MAX_WEBHOOK_EVENT_PAGE,
    })
    limit: number = 100;

    @ApiPropertyOptional({
        description:
            "Only the events of this webhook endpoint. `next` then moves over this endpoint's events only.",
    })
    webhookEndpointId?: string;

    @ApiPropertyOptional({
        enum: Object.values(WebhookDeliveryStatus),
        description:
            "Only events in this delivery status, for example `failed`.",
    })
    status?: WebhookDeliveryStatus;
}

const DELIVERY_STATUSES = Object.values(WebhookDeliveryStatus);

export class WebhookEventDeliveryDto {
    @ApiProperty({
        enum: DELIVERY_STATUSES,
        description:
            "`pending` until the receiver answers with 2xx (`delivered`) or the retry window ends (`failed`).",
    })
    status!: WebhookDeliveryStatus;

    @ApiProperty({ description: "Attempts made so far." })
    attempts!: number;

    @ApiPropertyOptional({
        type: String,
        format: "date-time",
        nullable: true,
        description:
            "When the next attempt is due; null when the event is not pending or waits for its paused endpoint.",
    })
    nextAttemptAt!: string | null;

    @ApiPropertyOptional({ type: String, format: "date-time", nullable: true })
    lastAttemptAt!: string | null;

    @ApiPropertyOptional({
        type: String,
        nullable: true,
        description: "Why the last attempt failed.",
    })
    lastError!: string | null;

    @ApiPropertyOptional({ type: String, format: "date-time", nullable: true })
    deliveredAt!: string | null;

    @ApiPropertyOptional({
        type: String,
        nullable: true,
        description:
            "The webhook endpoint the event goes to; null for the webhook of a presentation request.",
    })
    webhookEndpointId!: string | null;
}

export class WebhookEventDto {
    @ApiProperty({
        description:
            "Unique ID of the event, the same in every delivery (`webhook-id` header).",
    })
    event_id!: string;

    @ApiProperty({
        description:
            "Position of the event among the tenant's webhook events: increases by one per event, without gaps.",
    })
    sequence!: number;

    @ApiProperty({ enum: WEBHOOK_EVENTS })
    type!: WebhookEvent;

    @ApiProperty({ type: String, format: "date-time" })
    occurredAt!: string;

    @ApiPropertyOptional({ type: String, nullable: true })
    session!: string | null;

    @ApiPropertyOptional({
        type: String,
        description: "The caller reference of the session, when it has one.",
    })
    reference?: string;

    @ApiProperty({
        type: "object",
        additionalProperties: true,
        description:
            "The body the webhook receives, envelope included, without the raw tokens of `includeRawTokensFor`.",
    })
    body!: Record<string, unknown>;

    @ApiProperty({ type: WebhookEventDeliveryDto })
    delivery!: WebhookEventDeliveryDto;
}

export class WebhookEventPageDto {
    @ApiProperty({ type: [WebhookEventDto] })
    events!: WebhookEventDto[];

    @ApiProperty({
        description:
            "Pass as `after` for the next page. It can be ahead of the last event of the page when events the caller may not read were skipped.",
    })
    next!: number;

    @ApiProperty({
        description: "Whether more events may follow `next` right now.",
    })
    hasMore!: boolean;
}

const iso = (date: Date | null) => (date ? date.toISOString() : null);

/**
 * The body without the raw tokens of `includeRawTokensFor`: they are kept
 * for the retries of the one receiver that asked for them, and no reader of
 * the event API gets them.
 */
function withoutRawTokens(
    body: Record<string, unknown>,
): Record<string, unknown> {
    if (!Array.isArray(body.credentials)) return body;
    return {
        ...body,
        credentials: body.credentials.map((credential: unknown) => {
            if (!credential || typeof credential !== "object")
                return credential;
            const { rawToken: _rawToken, ...rest } = credential as Record<
                string,
                unknown
            >;
            return rest;
        }),
    };
}

export function toWebhookEventDto(event: WebhookEventRecord): WebhookEventDto {
    const body = withoutRawTokens(webhookEventBody(event));
    const pending = event.delivery.status === WebhookDeliveryStatus.Pending;
    return {
        event_id: event.id,
        sequence: event.sequence,
        type: event.type,
        occurredAt: event.occurredAt.toISOString(),
        session: event.sessionId,
        ...(typeof body.reference === "string"
            ? { reference: body.reference }
            : {}),
        body,
        delivery: {
            status: event.delivery.status,
            attempts: event.delivery.attempts,
            nextAttemptAt:
                pending &&
                event.delivery.nextAttemptAt.getTime() < HELD_UNTIL.getTime()
                    ? event.delivery.nextAttemptAt.toISOString()
                    : null,
            lastAttemptAt: iso(event.delivery.lastAttemptAt),
            lastError: event.delivery.lastError,
            deliveredAt: iso(event.delivery.deliveredAt),
            webhookEndpointId:
                event.target.kind === "endpoint"
                    ? event.target.endpointId
                    : null,
        },
    };
}

export class WebhookEndpointEventCountsDto {
    @ApiProperty() pending!: number;
    @ApiProperty() delivered!: number;
    @ApiProperty() failed!: number;
}

export class WebhookEndpointDeliveryDto {
    @ApiProperty({
        description:
            "Whether deliveries carry a `webhook-signature`, i.e. the endpoint has a signing secret.",
    })
    signed!: boolean;

    @ApiPropertyOptional({
        type: String,
        format: "date-time",
        nullable: true,
        description:
            "Set while deliveries are paused after an event failed for the whole retry window.",
    })
    pausedAt!: string | null;

    @ApiPropertyOptional({ type: String, nullable: true })
    pauseReason!: string | null;

    @ApiProperty({
        type: WebhookEndpointEventCountsDto,
        description: "The endpoint's stored events per delivery status.",
    })
    events!: WebhookEndpointEventCountsDto;
}

export class WebhookSigningSecretDto {
    @ApiProperty({
        description:
            "The new signing secret (`whsec_` and the base64 of 32 bytes). It replaces the old one at once and is not shown again.",
    })
    signingSecret!: string;
}

export class WebhookEndpointResumeDto {
    @ApiProperty({ description: "Whether the endpoint was paused." })
    resumed!: boolean;

    @ApiProperty({
        description: "Events of the endpoint that are now pending.",
    })
    pending!: number;
}
