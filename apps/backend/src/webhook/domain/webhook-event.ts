import type { SessionType } from "../../session/domain/session-list.js";
import type { WebhookConfiguration } from "./webhook-configuration.js";
import type { WebhookEvent } from "./webhook-events.js";

/** Where an event goes: a stored webhook endpoint or a request's webhook. */
export type WebhookEventTarget =
    | { kind: "endpoint"; endpointId: string }
    /** The webhook passed with a presentation request, API key included. */
    | { kind: "inline"; webhook: WebhookConfiguration };

/**
 * The key that orders deliveries: the events of one key are delivered one
 * after the other in sequence order. A stored endpoint is one key; the
 * webhook of a request belongs to one session, so the session is the key.
 */
export function targetKeyOf(
    target: WebhookEventTarget,
    sessionId: string | null,
): string {
    return target.kind === "endpoint"
        ? `endpoint:${target.endpointId}`
        : `session:${sessionId}`;
}

export const WebhookDeliveryStatus = {
    /** Not delivered yet; retried until the retry window ends. */
    Pending: "pending",
    /** The receiver answered with 2xx. */
    Delivered: "delivered",
    /** The retry window ended without a 2xx answer. */
    Failed: "failed",
} as const;
export type WebhookDeliveryStatus =
    (typeof WebhookDeliveryStatus)[keyof typeof WebhookDeliveryStatus];

export interface WebhookDeliveryState {
    status: WebhookDeliveryStatus;
    /** Attempts made so far. */
    attempts: number;
    /** When the next attempt is due, while pending. */
    nextAttemptAt: Date;
    /** Attempts stop after this time; the event is then `failed`. */
    retryUntil: Date;
    lastAttemptAt: Date | null;
    /** Why the last attempt failed, in words without receiver details. */
    lastError: string | null;
    deliveredAt: Date | null;
}

/**
 * Who may read an event: the session type and the configurations, as for
 * reading the session (`sessionReadScope`, `sessionConfigLimits`).
 */
export interface WebhookEventScope {
    sessionType: SessionType;
    /** Presentation configuration of a presentation session. */
    requestId: string | null;
    /** Credential configurations of an issuance session. */
    credentialConfigurationIds: string[] | null;
}

/** An event as stored in the outbox. */
export interface WebhookEventRecord {
    /** The `event_id`, also the `webhook-id` header. */
    id: string;
    tenantId: string;
    /** Monotonic per tenant, without gaps. */
    sequence: number;
    type: WebhookEvent;
    occurredAt: Date;
    sessionId: string | null;
    scope: WebhookEventScope;
    /** The body without the envelope fields; see {@link webhookEventBody}. */
    payload: Record<string, unknown>;
    target: WebhookEventTarget;
    targetKey: string;
    delivery: WebhookDeliveryState;
    /** Deleted after this time, delivered or not. */
    expiresAt: Date;
}

/** An event before the store gave it its sequence. */
export type NewWebhookEvent = Omit<WebhookEventRecord, "sequence">;

/**
 * The body of a delivery and of the event API: the envelope (`event_id`,
 * `sequence`, `occurredAt`) followed by the event's own fields, which
 * include `type`, `session` and, when set, `reference`.
 */
export function webhookEventBody(
    event: Pick<
        WebhookEventRecord,
        "id" | "sequence" | "occurredAt" | "payload"
    >,
): Record<string, unknown> {
    return {
        event_id: event.id,
        sequence: event.sequence,
        occurredAt: event.occurredAt.toISOString(),
        ...event.payload,
    };
}

/**
 * `nextAttemptAt` of the pending events of a paused endpoint: never due
 * until the endpoint is resumed. The largest instant a `Date` can hold.
 */
export const HELD_UNTIL = new Date(8_640_000_000_000_000);
