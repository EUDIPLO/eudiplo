import type { WebhookConfiguration } from "../domain/webhook-configuration.js";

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

/** Reports what happened to deliveries the caller does not wait for. */
export interface WebhookDeliveryReporter {
    failed(
        event: { id: string; tenantId: string; type: string },
        error: string,
        final: boolean,
    ): void;
    unexpected(error: unknown): void;
}

export const WEBHOOK_DELIVERY_REPORTER = Symbol("WEBHOOK_DELIVERY_REPORTER");
