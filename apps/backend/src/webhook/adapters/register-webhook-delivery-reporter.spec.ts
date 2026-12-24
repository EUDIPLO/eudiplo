import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WebhookEventRecord } from "../domain/webhook-event.js";
import { RegisterWebhookDeliveryReporter } from "./register-webhook-delivery-reporter.js";

const result = {
    id: "event-1",
    tenantId: "tenant",
    type: "presentation.result",
    sessionId: "session",
    scope: { requestId: "age-check" },
    payload: {
        status: "completed",
        credentials: [{ values: [{ family_name: "Mustermann" }] }],
        reference: "case-42",
    },
    target: { kind: "endpoint", endpointId: "crm" },
} as unknown as WebhookEventRecord;
const event = (changes: Record<string, unknown>) =>
    ({ ...result, ...changes }) as WebhookEventRecord;

describe("RegisterWebhookDeliveryReporter", () => {
    const log = {
        delivered: vi.fn(),
        failed: vi.fn(),
        unexpected: vi.fn(),
    };
    const recordQuietly = vi.fn();
    const list = vi.fn();
    const reporter = new RegisterWebhookDeliveryReporter(
        log as never,
        { recordQuietly },
        { list },
    );

    beforeEach(() => {
        vi.resetAllMocks();
        list.mockResolvedValue([{ type: "presentation.accepted" }]);
    });

    it("records that the claims reached the endpoint, not the claims", async () => {
        await reporter.delivered(result, 2);

        expect(recordQuietly).toHaveBeenCalledExactlyOnceWith({
            tenantId: "tenant",
            type: "presentation.result_delivered",
            sessionId: "session",
            details: {
                presentationConfigId: "age-check",
                webhookEventId: "event-1",
                target: "endpoint",
                webhookEndpointId: "crm",
                attempts: 2,
            },
        });
    });

    it("does not record the URL of a request's webhook", async () => {
        await reporter.delivered(
            event({
                target: {
                    kind: "inline",
                    webhook: { url: "https://jane.example" },
                },
            }),
            1,
        );

        expect(recordQuietly.mock.calls[0][0].details).toEqual({
            presentationConfigId: "age-check",
            webhookEventId: "event-1",
            target: "inline",
            attempts: 1,
        });
    });

    it("records an event given up once, with the error as diagnosis only", async () => {
        await reporter.failed(result, "HTTP 503", false);
        expect(recordQuietly).not.toHaveBeenCalled();

        await reporter.failed(result, "HTTP 503", true);
        expect(recordQuietly).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                outcome: "failure",
                reason: "The result could not be delivered",
                diagnosis: "HTTP 503",
            }),
        );
        expect(log.failed.mock.calls).toEqual([
            [result, "HTTP 503", false],
            [result, "HTTP 503", true],
        ]);
    });

    it.each([
        ["of a failed presentation", { payload: { status: "failed" } }],
        ["of another type", { type: "session.cancelled" }],
        ["without a session", { sessionId: null }],
    ])("records no event %s", async (_name, changes) => {
        await reporter.delivered(event(changes), 1);
        expect(recordQuietly).not.toHaveBeenCalled();
    });

    it("records no result of an authorization of an issuance", async () => {
        list.mockResolvedValue([]);
        await reporter.delivered(result, 1);
        expect(list).toHaveBeenCalledExactlyOnceWith(
            "tenant",
            { sessionId: "session", type: ["presentation.accepted"] },
            1,
        );
        expect(recordQuietly).not.toHaveBeenCalled();
    });

    it("leaves an error of the register to the outbox, after logging the failure", async () => {
        list.mockRejectedValue(new Error("register down"));

        await expect(reporter.failed(result, "HTTP 503", true)).rejects.toThrow(
            "register down",
        );
        expect(log.failed).toHaveBeenCalledOnce();
    });
});
