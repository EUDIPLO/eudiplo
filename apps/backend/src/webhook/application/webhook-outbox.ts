import { randomUUID } from "node:crypto";
import type { WebhookEndpointRepository } from "../../issuer/configuration/webhook-endpoint/ports/webhook-endpoint.repository.js";
import type { SessionData } from "../../session/domain/session-data.js";
import { typeOfSession } from "../../session/domain/session-list.js";
import { NotFoundError } from "../../shared/domain/not-found-error.js";
import {
    storedWebhook,
    type WebhookConfiguration,
} from "../domain/webhook-configuration.js";
import {
    HELD_UNTIL,
    targetKeyOf,
    WebhookDeliveryStatus,
    type WebhookEventRecord,
    type WebhookEventScope,
    type WebhookEventTarget,
    webhookEventBody,
} from "../domain/webhook-event.js";
import {
    mayReadWebhookEvent,
    type WebhookEventReader,
} from "../domain/webhook-event-access.js";
import type { WebhookEventPayload } from "../domain/webhook-event-payloads.js";
import { wantsWebhookEvent } from "../domain/webhook-events.js";
import {
    latestAttemptWhileWaiting,
    nextAttemptAt,
} from "../domain/webhook-retry-policy.js";
import {
    generateSigningSecret,
    signWebhook,
} from "../domain/webhook-signature.js";
import type {
    WebhookEndpointDelivery,
    WebhookOutboxStore,
} from "../ports/webhook-outbox-store.js";
import type {
    WebhookDeliveryReporter,
    WebhookTransport,
} from "../ports/webhook-transport.js";

export interface WebhookOutboxSettings {
    /** How long failed deliveries are retried before the event fails. */
    retryWindowMs: number;
    /** How long events are kept, delivered or not. */
    retentionMs: number;
    /** How long one attempt holds an event; longer than a delivery may take. */
    leaseMs: number;
}

/** The session an event is about, for its scope and its `session` field. */
type WebhookEventSession = Pick<
    SessionData,
    "id" | "requestId" | "credentialConfigurationIds"
>;

/** An event to record: its webhook, its session and its body fields. */
export interface PublishWebhookEvent {
    tenantId: string;
    webhook: WebhookConfiguration;
    /** The session, or only its ID when it no longer exists. */
    session: WebhookEventSession | { id: string; scope: WebhookEventScope };
    /** The body without the envelope; `type` names the event. */
    payload: WebhookEventPayload;
}

/** The webhook endpoint does not exist. */
class WebhookEndpointNotFound extends NotFoundError {
    constructor(id: string) {
        super(`Webhook endpoint ${id} not found`);
    }
}

/** The event does not exist or its retention ended. */
class WebhookEventNotFound extends NotFoundError {
    constructor(id: string) {
        super(`Webhook event ${id} not found`);
    }
}

type Attempt =
    | { kind: "delivered"; data: unknown }
    | { kind: "failed"; error: string }
    /** Failed for good without an attempt; the next event can go. */
    | { kind: "discarded"; error: string }
    | { kind: "skipped" };

/** Most events one run delivers to a target before it lets others go. */
const MAX_EVENTS_PER_RUN = 100;
/** Targets one run of the job delivers to at the same time. */
const TARGET_CONCURRENCY = 8;
/**
 * Targets of one tenant that this instance delivers to right away at the
 * same time; further new events wait for the delivery job. So a burst of
 * events, such as the session cleanup expiring many sessions, does not open
 * one connection per event at once.
 */
export const MAX_IMMEDIATE_DELIVERIES_PER_TENANT = 8;
/** Targets of one tenant in one run of the delivery job. */
export const MAX_DUE_TARGETS_PER_TENANT = 8;

function scopeOf(session: PublishWebhookEvent["session"]): WebhookEventScope {
    if ("scope" in session) return session.scope;
    return {
        sessionType: typeOfSession(session),
        requestId: session.requestId ?? null,
        credentialConfigurationIds: session.credentialConfigurationIds?.length
            ? [...session.credentialConfigurationIds]
            : null,
    };
}

function targetOf(webhook: WebhookConfiguration): WebhookEventTarget {
    if (webhook.storedAs?.kind === "WebhookEndpoint") {
        return { kind: "endpoint", endpointId: webhook.storedAs.id };
    }
    if (webhook.storedAs) {
        // An attribute provider answers claim requests and receives no events.
        throw new Error(
            `a ${webhook.storedAs.kind} receives no webhook events`,
        );
    }
    const { storedAs: _storedAs, ...inline } = webhook;
    return { kind: "inline", webhook: inline };
}

/** Failed events a resume reads at a time. */
const FAILED_EVENTS_PAGE = 200;

/**
 * The webhook outbox. Every event a webhook receives is stored with an
 * `event_id` and the tenant's next `sequence` before it is sent, and sent
 * until the receiver answers with 2xx or the retry window ends. The events
 * of one target (a webhook endpoint, or the webhook of one presentation
 * request) are delivered one after the other in sequence order; while
 * later events wait behind a failed one, it is retried at least every
 * minute instead of by its backoff. When the
 * retry window of an endpoint's event ends, the endpoint is paused: its
 * events stay in the outbox until it is resumed.
 */
export class WebhookOutbox {
    /** Immediate deliveries running per tenant in this process. */
    private readonly immediate = new Map<string, number>();

    constructor(
        private readonly store: WebhookOutboxStore,
        private readonly transport: WebhookTransport,
        private readonly endpoints: Pick<
            WebhookEndpointRepository,
            "findForTenant"
        >,
        private readonly reporter: WebhookDeliveryReporter,
        private readonly settings: WebhookOutboxSettings,
        private readonly clock: () => Date = () => new Date(),
    ) {}

    /**
     * Records the event when the webhook receives it, by its `events`.
     * @returns the stored event, or undefined when the webhook leaves it out
     */
    async record(
        input: PublishWebhookEvent,
    ): Promise<WebhookEventRecord | undefined> {
        if (!wantsWebhookEvent(input.webhook, input.payload.type)) {
            return undefined;
        }
        const now = this.clock();
        const target = targetOf(input.webhook);
        const paused =
            target.kind === "endpoint" &&
            (
                await this.store.endpointDelivery(
                    input.tenantId,
                    target.endpointId,
                )
            ).pausedAt !== null;
        const event = await this.store.append({
            id: randomUUID(),
            tenantId: input.tenantId,
            type: input.payload.type,
            occurredAt: now,
            sessionId: input.session.id,
            scope: scopeOf(input.session),
            payload: input.payload,
            target,
            targetKey: targetKeyOf(target, input.session.id),
            delivery: {
                status: "pending",
                attempts: 0,
                nextAttemptAt: paused ? HELD_UNTIL : now,
                retryUntil: new Date(
                    now.getTime() + this.settings.retryWindowMs,
                ),
                lastAttemptAt: null,
                lastError: null,
                deliveredAt: null,
            },
            expiresAt: new Date(now.getTime() + this.settings.retentionMs),
        });
        if (!paused) await this.retryHeadSooner(event, now);
        return event;
    }

    /**
     * The event waits behind an earlier event of its target that failed:
     * that one is retried at most a minute after its last attempt instead of
     * at the end of its backoff, so a receiver that is back gets the waiting
     * events soon.
     */
    private async retryHeadSooner(
        event: WebhookEventRecord,
        now: Date,
    ): Promise<void> {
        const head = await this.store.head(event.tenantId, event.targetKey);
        const lastAttemptAt = head?.delivery.lastAttemptAt;
        if (!head || head.id === event.id || !lastAttemptAt) return;
        const at = latestAttemptWhileWaiting(lastAttemptAt);
        await this.store.retrySooner(head.id, at < now ? now : at);
    }

    /**
     * Records the event and starts delivering its target without waiting:
     * once the event is stored, nothing is lost when the process stops.
     */
    async publish(input: PublishWebhookEvent): Promise<void> {
        const event = await this.record(input);
        if (event) this.kick(event.tenantId, event.targetKey);
    }

    /**
     * Records the event and, when it is the next one of its target, delivers
     * it now and returns the receiver's answer. When earlier events of the
     * target are still waiting, the event waits behind them and there is no
     * answer. A failed attempt is retried later like any other.
     * @throws Error when the attempt failed
     */
    async publishAndAwaitAnswer(input: PublishWebhookEvent): Promise<unknown> {
        const event = await this.record(input);
        if (!event) return undefined;
        const head = await this.store.head(event.tenantId, event.targetKey);
        if (head?.id !== event.id) {
            this.kick(event.tenantId, event.targetKey);
            return undefined;
        }
        const attempt = await this.attempt(head);
        if (attempt.kind === "failed") {
            throw new Error(`Error sending webhook: ${attempt.error}`);
        }
        this.kick(event.tenantId, event.targetKey);
        return attempt.kind === "delivered" ? attempt.data : undefined;
    }

    /** Delivers the target's due events in the background. */
    private kick(tenantId: string, targetKey: string): void {
        const running = this.immediate.get(tenantId) ?? 0;
        // The event stays pending; the delivery job sends it.
        if (running >= MAX_IMMEDIATE_DELIVERIES_PER_TENANT) return;
        this.immediate.set(tenantId, running + 1);
        this.deliverTarget(tenantId, targetKey)
            .catch((error: unknown) => this.reporter.unexpected(error))
            .finally(() => {
                const left = (this.immediate.get(tenantId) ?? 1) - 1;
                if (left > 0) this.immediate.set(tenantId, left);
                else this.immediate.delete(tenantId);
            });
    }

    /**
     * Delivers the target's pending events in sequence order until one is not
     * due, fails or is taken by another instance.
     */
    async deliverTarget(tenantId: string, targetKey: string): Promise<void> {
        for (let i = 0; i < MAX_EVENTS_PER_RUN; i++) {
            const head = await this.store.head(tenantId, targetKey);
            if (!head) return;
            const attempt = await this.attempt(head);
            if (attempt.kind !== "delivered" && attempt.kind !== "discarded") {
                return;
            }
        }
    }

    /**
     * One run of the delivery job: every target with a due event.
     * @returns how many targets were delivered to
     */
    async deliverDue(limit = 100): Promise<number> {
        // Tenants take turns and each gets at most a few targets, so that
        // one tenant's failing receivers do not take every slot of a run.
        const targets = await this.store.dueTargets(
            this.clock(),
            limit,
            MAX_DUE_TARGETS_PER_TENANT,
        );
        let next = 0;
        const worker = async () => {
            while (next < targets.length) {
                const target = targets[next++];
                await this.deliverTarget(
                    target.tenantId,
                    target.targetKey,
                ).catch((error: unknown) => this.reporter.unexpected(error));
            }
        };
        await Promise.all(
            Array.from(
                { length: Math.min(TARGET_CONCURRENCY, targets.length) },
                worker,
            ),
        );
        return targets.length;
    }

    /** The webhook of a target now, or why there is none. */
    private async resolve(
        event: WebhookEventRecord,
    ): Promise<
        | { webhook: WebhookConfiguration; delivery: WebhookEndpointDelivery }
        | { gone: true }
        | { paused: true }
    > {
        if (event.target.kind === "inline") {
            return {
                webhook: event.target.webhook,
                delivery: {
                    stored: false,
                    signingSecret: null,
                    pausedAt: null,
                    pauseReason: null,
                },
            };
        }
        const endpoint = await this.endpoints.findForTenant(
            event.tenantId,
            event.target.endpointId,
        );
        if (!endpoint) return { gone: true };
        const delivery = await this.store.endpointDelivery(
            event.tenantId,
            event.target.endpointId,
        );
        if (delivery.pausedAt) return { paused: true };
        return {
            webhook: storedWebhook("WebhookEndpoint", endpoint),
            delivery,
        };
    }

    private async attempt(event: WebhookEventRecord): Promise<Attempt> {
        const now = this.clock();
        const held = event.delivery.nextAttemptAt >= HELD_UNTIL;
        if (held) return this.discardIfEndpointDeleted(event, now);
        if (event.delivery.nextAttemptAt > now) return { kind: "skipped" };
        const resolved = await this.resolve(event);
        if ("paused" in resolved) {
            await this.store.holdTarget(event.tenantId, event.targetKey);
            return { kind: "skipped" };
        }
        const lease = new Date(now.getTime() + this.settings.leaseMs);
        if (!(await this.store.claim(event.id, now, lease))) {
            return { kind: "skipped" };
        }
        const attempts = event.delivery.attempts + 1;
        if ("gone" in resolved) {
            const error = "the webhook endpoint no longer exists";
            await this.store.markFailed(event.id, {
                attempts: event.delivery.attempts,
                lastAttemptAt: now,
                lastError: error,
            });
            await this.report(() => this.reporter.failed(event, error, true));
            return { kind: "discarded", error };
        }

        const body = JSON.stringify(webhookEventBody(event));
        const timestamp = Math.floor(now.getTime() / 1000);
        const headers: Record<string, string> = {
            "webhook-id": event.id,
            "webhook-timestamp": String(timestamp),
        };
        if (resolved.delivery.signingSecret) {
            headers["webhook-signature"] = signWebhook(
                resolved.delivery.signingSecret,
                event.id,
                timestamp,
                body,
            );
        }
        let data: unknown;
        try {
            data = await this.transport.post(resolved.webhook, body, headers);
            await this.store.markDelivered(event.id, this.clock(), attempts);
        } catch (err) {
            const error = err instanceof Error ? err.message : String(err);
            await this.recordFailure(event, attempts, error);
            return { kind: "failed", error };
        }
        // Outside the try: an error of the reporter must not send the event,
        // and the claims in it, a second time.
        await this.report(() => this.reporter.delivered(event, attempts));
        return { kind: "delivered", data };
    }

    /** An error of the reporter does not change what happens to the event. */
    private async report(report: () => Promise<void>): Promise<void> {
        try {
            await report();
        } catch (error) {
            this.reporter.unexpected(error);
        }
    }

    /**
     * An event held for a paused endpoint whose endpoint was deleted since:
     * deleting it also deleted the pause, so nothing would ever release the
     * event, and a new endpoint with the same ID would wait behind it. It
     * fails; an event of an endpoint that is still paused stays held.
     */
    private async discardIfEndpointDeleted(
        event: WebhookEventRecord,
        now: Date,
    ): Promise<Attempt> {
        if (event.target.kind !== "endpoint") return { kind: "skipped" };
        const [endpoint, delivery] = await Promise.all([
            this.endpoints.findForTenant(
                event.tenantId,
                event.target.endpointId,
            ),
            this.store.endpointDelivery(
                event.tenantId,
                event.target.endpointId,
            ),
        ]);
        if (endpoint && delivery.stored) {
            // Still paused: an event stored while the pause began may not be
            // held yet; hold it, so the target does not stay due.
            if (delivery.pausedAt) {
                await this.store.holdTarget(event.tenantId, event.targetKey);
            }
            return { kind: "skipped" };
        }
        const error = "the webhook endpoint was deleted while it was paused";
        await this.store.markFailed(event.id, {
            attempts: event.delivery.attempts,
            lastAttemptAt: now,
            lastError: error,
        });
        await this.report(() => this.reporter.failed(event, error, true));
        return { kind: "discarded", error };
    }

    private async recordFailure(
        event: WebhookEventRecord,
        attempts: number,
        error: string,
    ): Promise<void> {
        const at = this.clock();
        if (at < event.delivery.retryUntil) {
            const backoff = nextAttemptAt(at, attempts);
            const waiting =
                (
                    await this.store.countByStatus(
                        event.tenantId,
                        event.targetKey,
                    )
                ).pending > 1;
            const soonest = latestAttemptWhileWaiting(at);
            await this.store.markRetry(event.id, {
                attempts,
                lastAttemptAt: at,
                lastError: error,
                nextAttemptAt: waiting && soonest < backoff ? soonest : backoff,
            });
            await this.report(() => this.reporter.failed(event, error, false));
            return;
        }
        await this.store.markFailed(event.id, {
            attempts,
            lastAttemptAt: at,
            lastError: error,
        });
        await this.report(() => this.reporter.failed(event, error, true));
        if (event.target.kind === "endpoint") {
            await this.store.pauseEndpoint(
                event.tenantId,
                event.target.endpointId,
                at,
                `event ${event.sequence} could not be delivered within the retry window: ${error}`,
            );
            await this.store.holdTarget(event.tenantId, event.targetKey);
        }
    }

    private async assertEndpoint(tenantId: string, endpointId: string) {
        if (!(await this.endpoints.findForTenant(tenantId, endpointId))) {
            throw new WebhookEndpointNotFound(endpointId);
        }
    }

    /**
     * A new signing secret for the endpoint, replacing the old one at once.
     * @returns the secret; it is not shown again
     */
    async rotateSigningSecret(
        tenantId: string,
        endpointId: string,
    ): Promise<string> {
        await this.assertEndpoint(tenantId, endpointId);
        const secret = generateSigningSecret();
        await this.store.setSigningSecret(tenantId, endpointId, secret);
        return secret;
    }

    /**
     * Resumes a paused endpoint: its waiting events and the failed ones the
     * reader may redeliver are pending again, with a new retry window, and
     * delivered in sequence order. Waiting events are not filtered: they are
     * not sent a second time, and one left held would block all later ones.
     * @param reader who resumes, as for {@link redeliver}
     * @returns whether it was paused and how many events are pending
     */
    async resumeEndpoint(
        tenantId: string,
        endpointId: string,
        reader: WebhookEventReader,
    ): Promise<{ resumed: boolean; pending: number }> {
        await this.assertEndpoint(tenantId, endpointId);
        const targetKey = targetKeyOf({ kind: "endpoint", endpointId }, null);
        const resumed = await this.store.resumeEndpoint(tenantId, endpointId);
        // After the pause ended, so that an event that failed until then counts.
        const failed = await this.failedEvents(tenantId, targetKey, reader);
        const now = this.clock();
        const pending = await this.store.requeueTarget(
            tenantId,
            targetKey,
            failed,
            now,
            new Date(now.getTime() + this.settings.retryWindowMs),
        );
        this.kick(tenantId, targetKey);
        return { resumed, pending };
    }

    /** IDs of the target's failed events the reader may redeliver. */
    private async failedEvents(
        tenantId: string,
        targetKey: string,
        reader: WebhookEventReader,
    ): Promise<string[]> {
        const ids: string[] = [];
        for (let after = 0; ; ) {
            const page = await this.store.list(tenantId, {
                after,
                limit: FAILED_EVENTS_PAGE,
                sessionTypes: [...reader.types],
                targetKey,
                status: WebhookDeliveryStatus.Failed,
            });
            ids.push(
                ...page.events
                    .filter((event) => mayReadWebhookEvent(reader, event))
                    .map((event) => event.id),
            );
            if (
                page.events.length < FAILED_EVENTS_PAGE ||
                page.lastSequence === null
            ) {
                return ids;
            }
            after = page.lastSequence;
        }
    }

    /** The endpoint's signing, pause and event counts. */
    async endpointState(tenantId: string, endpointId: string) {
        await this.assertEndpoint(tenantId, endpointId);
        const [delivery, counts] = await Promise.all([
            this.store.endpointDelivery(tenantId, endpointId),
            this.store.countByStatus(
                tenantId,
                targetKeyOf({ kind: "endpoint", endpointId }, null),
            ),
        ]);
        return {
            signed: delivery.signingSecret !== null,
            pausedAt: delivery.pausedAt,
            pauseReason: delivery.pauseReason,
            events: counts,
        };
    }

    /**
     * The events after `after` that the reader may see, by sequence.
     * `next` is the cursor for the following page; it moves past events the
     * reader may not see.
     */
    async listEvents(
        tenantId: string,
        reader: WebhookEventReader,
        query: {
            after: number;
            limit: number;
            /** Only the events of this webhook endpoint. */
            webhookEndpointId?: string;
            status?: WebhookDeliveryStatus;
        },
    ): Promise<{
        events: WebhookEventRecord[];
        next: number;
        hasMore: boolean;
    }> {
        const page = await this.store.list(tenantId, {
            after: query.after,
            limit: query.limit,
            sessionTypes: [...reader.types],
            ...(query.webhookEndpointId
                ? {
                      targetKey: targetKeyOf(
                          {
                              kind: "endpoint",
                              endpointId: query.webhookEndpointId,
                          },
                          null,
                      ),
                  }
                : {}),
            ...(query.status ? { status: query.status } : {}),
        });
        return {
            events: page.events.filter((event) =>
                mayReadWebhookEvent(reader, event),
            ),
            next: page.lastSequence ?? query.after,
            hasMore: page.events.length === query.limit,
        };
    }

    /**
     * One event the reader may see.
     * @throws WebhookEventNotFound also for an event the reader may not see
     */
    async getEvent(
        tenantId: string,
        reader: WebhookEventReader,
        id: string,
    ): Promise<WebhookEventRecord> {
        const event = await this.store.get(tenantId, id);
        if (!event || !mayReadWebhookEvent(reader, event)) {
            throw new WebhookEventNotFound(id);
        }
        return event;
    }

    /**
     * Sends a stored event again, with the same `event_id` and `sequence`.
     * It is delivered before later pending events of its target.
     * @param reader who redelivers: the session types and configurations
     * whose sessions the caller may change
     * @throws WebhookEventNotFound also for an event the caller may not redeliver
     */
    async redeliver(
        tenantId: string,
        id: string,
        reader: WebhookEventReader,
    ): Promise<WebhookEventRecord> {
        await this.getEvent(tenantId, reader, id);
        const now = this.clock();
        const requeued = await this.store.requeue(
            tenantId,
            id,
            now,
            new Date(now.getTime() + this.settings.retryWindowMs),
        );
        let event = requeued ? await this.store.get(tenantId, id) : null;
        if (!event) throw new WebhookEventNotFound(id);
        // An event of a paused endpoint waits for the resume: hold it now,
        // so that the answer says so instead of a due next attempt.
        if (
            event.target.kind === "endpoint" &&
            (
                await this.store.endpointDelivery(
                    tenantId,
                    event.target.endpointId,
                )
            ).pausedAt
        ) {
            await this.store.holdTarget(tenantId, event.targetKey);
            return (await this.store.get(tenantId, id)) ?? event;
        }
        this.kick(tenantId, event.targetKey);
        return event;
    }

    /** Deletes the events whose retention ended. */
    deleteExpired(): Promise<number> {
        return this.store.deleteExpired(this.clock());
    }
}
