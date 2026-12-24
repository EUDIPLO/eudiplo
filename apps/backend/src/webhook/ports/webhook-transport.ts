import type { WebhookConfiguration } from "../domain/webhook-configuration.js";
import type { WebhookEventRecord } from "../domain/webhook-event.js";

export const WEBHOOK_TRANSPORT = Symbol("WEBHOOK_TRANSPORT");

/** Sends one event body to a webhook. */
export interface WebhookTransport {
    /**
     * POSTs `body` exactly as given, with `headers` and the webhook's API
     * key, to the webhook's origin only.
     * @returns the data of the receiver's 2xx answer
     * @throws Error with a message that names no host or address
     */
    post(
        webhook: WebhookConfiguration,
        body: string,
        headers: Record<string, string>,
    ): Promise<unknown>;
}

/**
 * Reports what happened to deliveries the caller does not wait for. The
 * outbox awaits a report before the next event of the target; an error in it
 * does not change what happened to the event.
 */
export interface WebhookDeliveryReporter {
    /** The receiver answered with 2xx after `attempts` attempts. */
    delivered(event: WebhookEventRecord, attempts: number): Promise<void>;
    /** An attempt failed; with `final`, the event is given up. */
    failed(
        event: WebhookEventRecord,
        error: string,
        final: boolean,
    ): Promise<void>;
    unexpected(error: unknown): void;
}

export const WEBHOOK_DELIVERY_REPORTER = Symbol("WEBHOOK_DELIVERY_REPORTER");
