import type { SessionType } from "../../session/domain/session-list.js";
import type {
    NewWebhookEvent,
    WebhookDeliveryStatus,
    WebhookEventRecord,
} from "../domain/webhook-event.js";

export const WEBHOOK_OUTBOX_STORE = Symbol("WEBHOOK_OUTBOX_STORE");

/** A target with pending events, for the delivery job. */
export interface WebhookTargetRef {
    tenantId: string;
    targetKey: string;
}

/** Delivery settings of a stored webhook endpoint. */
export interface WebhookEndpointDelivery {
    /**
     * Whether the endpoint has stored delivery settings. Pausing stores
     * them and deleting the endpoint deletes them, so a held event whose
     * endpoint has none lost its endpoint.
     */
    stored: boolean;
    /** The signing secret (`whsec_…`); unsigned deliveries without one. */
    signingSecret: string | null;
    /** Set while deliveries to the endpoint are paused. */
    pausedAt: Date | null;
    /** Why the endpoint was paused. */
    pauseReason: string | null;
}

export interface WebhookEventPage {
    events: WebhookEventRecord[];
    /** The highest sequence that was read, filtered out or not. */
    lastSequence: number | null;
}

/**
 * The outbox: events with their delivery state, the per-tenant sequence and
 * the delivery settings of stored endpoints. Every write is atomic, so that
 * several instances can deliver from the same store.
 */
export interface WebhookOutboxStore {
    /**
     * Stores the event with the tenant's next sequence, in one transaction
     * with the increment, so that a sequence is never used twice or skipped.
     */
    append(event: NewWebhookEvent): Promise<WebhookEventRecord>;

    /** The pending event of the target with the lowest sequence. */
    head(
        tenantId: string,
        targetKey: string,
    ): Promise<WebhookEventRecord | null>;

    /**
     * Takes the event for one attempt until `leaseUntil`: only when it is
     * pending, due and not taken by another attempt whose lease is still
     * running. The result decides who delivers.
     */
    claim(id: string, now: Date, leaseUntil: Date): Promise<boolean>;

    /** Ends the attempt: delivered. */
    markDelivered(id: string, at: Date, attempts: number): Promise<void>;
    /** Ends the attempt: failed, retried at `nextAttemptAt`. */
    markRetry(
        id: string,
        update: {
            attempts: number;
            lastAttemptAt: Date;
            lastError: string;
            nextAttemptAt: Date;
        },
    ): Promise<void>;
    /** Ends the attempt: failed for good. */
    markFailed(
        id: string,
        update: { attempts: number; lastAttemptAt: Date; lastError: string },
    ): Promise<void>;

    /** Holds every pending event of the target until it is requeued. */
    holdTarget(tenantId: string, targetKey: string): Promise<void>;
    /**
     * Makes the target's pending and failed events pending and due now,
     * with a new retry window and no last attempt or error.
     * @returns how many events are now pending
     */
    requeueTarget(
        tenantId: string,
        targetKey: string,
        now: Date,
        retryUntil: Date,
    ): Promise<number>;
    /**
     * Makes one event pending and due now, with a new retry window and no
     * last attempt or error, whatever its state.
     * @returns false when the tenant has no such event
     */
    requeue(
        tenantId: string,
        id: string,
        now: Date,
        retryUntil: Date,
    ): Promise<boolean>;

    /**
     * Brings a pending event's next attempt forward to `at`: only when it
     * is pending, its next attempt is later than `at` and it is not held
     * for a paused endpoint.
     * @returns whether the attempt was moved
     */
    retrySooner(id: string, at: Date): Promise<boolean>;

    /**
     * Targets whose head (pending event with the lowest sequence) is due and
     * not taken, longest due first. Later events of a target wait behind its
     * head, so they do not make the target due. Held events are not heads.
     */
    dueTargets(
        now: Date,
        limit: number,
        /** Most targets of one tenant; tenants take turns up to `limit`. */
        perTenant: number,
    ): Promise<WebhookTargetRef[]>;

    /** Events of the tenant after `after`, by sequence. */
    list(
        tenantId: string,
        query: {
            after: number;
            limit: number;
            /** Only events of these session types; all when not set. */
            sessionTypes?: SessionType[];
            /** Only events of this target. */
            targetKey?: string;
            /** Only events in this delivery status. */
            status?: WebhookDeliveryStatus;
        },
    ): Promise<WebhookEventPage>;
    get(tenantId: string, id: string): Promise<WebhookEventRecord | null>;
    /**
     * The session types of a target's events that are not delivered, each
     * once: pending and failed events are sent, or can be sent again, to
     * where the target points.
     */
    undeliveredSessionTypes(
        tenantId: string,
        targetKey: string,
    ): Promise<SessionType[]>;
    /** Events per delivery status of a target. */
    countByStatus(
        tenantId: string,
        targetKey: string,
    ): Promise<Record<WebhookDeliveryStatus, number>>;
    /** Deletes events whose retention ended. @returns how many */
    deleteExpired(now: Date): Promise<number>;

    endpointDelivery(
        tenantId: string,
        endpointId: string,
    ): Promise<WebhookEndpointDelivery>;
    setSigningSecret(
        tenantId: string,
        endpointId: string,
        secret: string,
    ): Promise<void>;
    pauseEndpoint(
        tenantId: string,
        endpointId: string,
        at: Date,
        reason: string,
    ): Promise<void>;
    /** @returns false when the endpoint was not paused */
    resumeEndpoint(tenantId: string, endpointId: string): Promise<boolean>;
}
