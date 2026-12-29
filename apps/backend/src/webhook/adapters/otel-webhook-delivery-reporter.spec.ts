import type { MetricService } from "nestjs-otel";
import { describe, expect, it, vi } from "vitest";
import type { WebhookEventRecord } from "../domain/webhook-event.js";
import { OtelWebhookDeliveryReporter } from "./otel-webhook-delivery-reporter.js";
import type { RegisterWebhookDeliveryReporter } from "./register-webhook-delivery-reporter.js";

const event = {
    id: "event-1",
    tenantId: "tenant-a",
    type: "presentation.result",
    sessionId: "session-1",
    target: { kind: "inline", webhook: { url: "https://secret.example" } },
} as unknown as WebhookEventRecord;

function setup() {
    const add = vi.fn();
    const getCounter = vi.fn(() => ({ add }));
    const next = {
        delivered: vi.fn(async () => undefined),
        failed: vi.fn(async () => undefined),
        unexpected: vi.fn(),
    };
    const reporter = new OtelWebhookDeliveryReporter(
        { getCounter } as unknown as MetricService,
        next as unknown as RegisterWebhookDeliveryReporter,
    );
    return { reporter, next, add, getCounter };
}

describe("OtelWebhookDeliveryReporter", () => {
    it("counts a delivery and passes it on", async () => {
        const { reporter, next, add, getCounter } = setup();
        // The alerts and the dashboard query this name.
        expect(getCounter).toHaveBeenCalledWith(
            "eudiplo_webhook_deliveries",
            expect.anything(),
        );
        await reporter.delivered(event, 2);
        expect(add).toHaveBeenCalledExactlyOnceWith(1, {
            tenant_id: "tenant-a",
            event_type: "presentation.result",
            result: "delivered",
        });
        expect(next.delivered).toHaveBeenCalledExactlyOnceWith(event, 2);
    });

    it.each([
        [false, "retrying"],
        [true, "failed"],
    ])("counts a failure (final: %s) as %s", async (final, result) => {
        const { reporter, next, add } = setup();
        await reporter.failed(event, "timeout", final);
        expect(add).toHaveBeenCalledExactlyOnceWith(1, {
            tenant_id: "tenant-a",
            event_type: "presentation.result",
            result,
        });
        expect(next.failed).toHaveBeenCalledExactlyOnceWith(
            event,
            "timeout",
            final,
        );
    });

    it("counts a delivery the event register could not record", async () => {
        const { reporter, next, add } = setup();
        next.delivered.mockRejectedValue(new Error("database down"));
        await expect(reporter.delivered(event, 1)).rejects.toThrow(
            "database down",
        );
        expect(add).toHaveBeenCalledOnce();
    });

    it("passes unexpected errors on without counting them", () => {
        const { reporter, next, add } = setup();
        const error = new Error("bug");
        reporter.unexpected(error);
        expect(next.unexpected).toHaveBeenCalledExactlyOnceWith(error);
        expect(add).not.toHaveBeenCalled();
    });
});
