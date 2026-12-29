import { Injectable } from "@nestjs/common";
import type { Counter } from "@opentelemetry/api";
import { MetricService } from "nestjs-otel";
import type { WebhookEventRecord } from "../domain/webhook-event.js";
import type { WebhookDeliveryReporter } from "../ports/webhook-transport.js";
import { RegisterWebhookDeliveryReporter } from "./register-webhook-delivery-reporter.js";

/**
 * Counts the results of webhook deliveries, then reports like
 * {@link RegisterWebhookDeliveryReporter}. It counts first, so an error of
 * the event register does not hide a delivery from the metric.
 */
@Injectable()
export class OtelWebhookDeliveryReporter implements WebhookDeliveryReporter {
    private readonly deliveries: Counter;

    constructor(
        metrics: MetricService,
        private readonly next: RegisterWebhookDeliveryReporter,
    ) {
        this.deliveries = metrics.getCounter("eudiplo_webhook_deliveries", {
            description:
                "Webhook deliveries by result: delivered, retrying (attempt failed, sent again later) or failed (event given up)",
        });
    }

    delivered(event: WebhookEventRecord, attempts: number): Promise<void> {
        this.count(event, "delivered");
        return this.next.delivered(event, attempts);
    }

    failed(
        event: WebhookEventRecord,
        error: string,
        final: boolean,
    ): Promise<void> {
        this.count(event, final ? "failed" : "retrying");
        return this.next.failed(event, error, final);
    }

    unexpected(error: unknown): void {
        this.next.unexpected(error);
    }

    private count(
        event: WebhookEventRecord,
        result: "delivered" | "retrying" | "failed",
    ): void {
        this.deliveries.add(1, {
            tenant_id: event.tenantId,
            event_type: event.type,
            result,
        });
    }
}
