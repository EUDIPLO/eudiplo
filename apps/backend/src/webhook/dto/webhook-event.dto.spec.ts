import { describe, expect, it } from "vitest";
import {
    HELD_UNTIL,
    type WebhookEventRecord,
} from "../domain/webhook-event.js";
import { toWebhookEventDto } from "./webhook-event.dto.js";

const event = (payload: Record<string, unknown>): WebhookEventRecord => ({
    id: "e-1",
    tenantId: "t-1",
    sequence: 7,
    type: "presentation.result",
    occurredAt: new Date("2026-12-01T10:00:00.000Z"),
    sessionId: "s-1",
    scope: {
        sessionType: "presentation",
        requestId: "pid",
        credentialConfigurationIds: null,
    },
    payload: { type: "presentation.result", session: "s-1", ...payload },
    target: {
        kind: "inline",
        webhook: {
            url: "https://rp.example",
            auth: { type: "apiKey", config: { headerName: "x", value: "key" } },
        },
    },
    targetKey: "session:s-1",
    delivery: {
        status: "pending",
        attempts: 0,
        nextAttemptAt: new Date("2026-12-01T10:00:10.000Z"),
        retryUntil: new Date("2026-12-02T10:00:00.000Z"),
        lastAttemptAt: null,
        lastError: null,
        deliveredAt: null,
    },
    expiresAt: new Date("2026-12-08T10:00:00.000Z"),
});

describe("toWebhookEventDto", () => {
    it("shows no next attempt for a held or delivered event", () => {
        const held = event({});
        held.delivery.nextAttemptAt = HELD_UNTIL;
        const delivered = event({});
        delivered.delivery.status = "delivered";

        expect(toWebhookEventDto(held).delivery.nextAttemptAt).toBeNull();
        expect(toWebhookEventDto(delivered).delivery.nextAttemptAt).toBeNull();
    });

    it("returns the body with its envelope, without raw tokens or the request's webhook", () => {
        const dto = toWebhookEventDto(
            event({
                reference: "order-1",
                credentials: [
                    { id: "pid", values: [{ a: 1 }], rawToken: "eyJ..." },
                ],
            }),
        );

        expect(dto).toMatchObject({
            event_id: "e-1",
            sequence: 7,
            reference: "order-1",
            body: {
                event_id: "e-1",
                sequence: 7,
                occurredAt: "2026-12-01T10:00:00.000Z",
                credentials: [{ id: "pid", values: [{ a: 1 }] }],
            },
            delivery: {
                nextAttemptAt: "2026-12-01T10:00:10.000Z",
                webhookEndpointId: null,
            },
        });
        expect(JSON.stringify(dto)).not.toContain("eyJ");
        expect(JSON.stringify(dto)).not.toContain("rp.example");
    });
});
