import { describe, expect, it, vi } from "vitest";
import type { SessionData } from "../session/domain/session-data.js";
import { SessionStatus } from "../session/domain/session-state.js";
import type { WebhookEvent } from "./domain/webhook-events.js";
import { SessionStatusWebhookListener } from "./session-status-webhook.listener.js";

const updatedAt = new Date("2026-12-01T10:00:00.000Z");

function event(
    status: SessionStatus,
    sessionId = "session-1",
    tenantId = "tenant-1",
) {
    return { sessionId, tenantId, status, updatedAt };
}

function setup(
    session: Partial<SessionData>,
    endpointEvents: WebhookEvent[] | null = ["session.fetched"],
) {
    const stored = { id: "session-1", tenantId: "tenant-1", ...session };
    const sessions = { getForTenant: vi.fn().mockResolvedValue(stored) };
    const webhooks = {
        sendSessionStatusWebhook: vi.fn().mockResolvedValue(undefined),
    };
    const endpoints = {
        findForTenant: vi.fn().mockResolvedValue({
            id: "endpoint-1",
            tenantId: "tenant-1",
            url: "https://endpoint.example/hook",
            auth: { type: "none" },
            events: endpointEvents,
        }),
    };
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const listener = new SessionStatusWebhookListener(
        sessions as never,
        webhooks as never,
        endpoints as never,
        logger as never,
    );
    return { listener, stored, sessions, webhooks, endpoints, logger };
}

describe("SessionStatusWebhookListener", () => {
    it("reports a fetched session to the endpoint that lists session.fetched", async () => {
        const { listener, stored, sessions, webhooks, endpoints } = setup({
            webhookEndpointId: "endpoint-1",
        });

        await listener.handleStatusChanged(event(SessionStatus.Fetched));

        expect(sessions.getForTenant).toHaveBeenCalledWith(
            "tenant-1",
            "session-1",
        );
        expect(endpoints.findForTenant).toHaveBeenCalledWith(
            "tenant-1",
            "endpoint-1",
        );
        expect(webhooks.sendSessionStatusWebhook).toHaveBeenCalledWith(
            {
                url: "https://endpoint.example/hook",
                auth: { type: "none" },
                events: ["session.fetched"],
                storedAs: {
                    kind: "WebhookEndpoint",
                    tenantId: "tenant-1",
                    id: "endpoint-1",
                },
            },
            stored,
            SessionStatus.Fetched,
            updatedAt,
        );
    });

    it("uses the webhook passed with the presentation request first", async () => {
        const parsedWebhook = {
            url: "https://request.example/hook",
            auth: { type: "none" as const },
            events: ["session.expired" as const],
        };
        const { listener, webhooks, endpoints } = setup({
            parsedWebhook,
            webhookEndpointId: "endpoint-1",
        });

        await listener.handleStatusChanged(event(SessionStatus.Expired));

        expect(endpoints.findForTenant).not.toHaveBeenCalled();
        expect(webhooks.sendSessionStatusWebhook).toHaveBeenCalledWith(
            parsedWebhook,
            expect.anything(),
            SessionStatus.Expired,
            updatedAt,
        );
    });

    it("sends nothing to a webhook that does not list the event", async () => {
        const { listener, webhooks } = setup(
            { webhookEndpointId: "endpoint-1" },
            ["session.fetched"],
        );

        await listener.handleStatusChanged(event(SessionStatus.Expired));

        expect(webhooks.sendSessionStatusWebhook).not.toHaveBeenCalled();
    });

    it("sends nothing to a webhook without events", async () => {
        const { listener, webhooks } = setup(
            { webhookEndpointId: "endpoint-1" },
            null,
        );

        await listener.handleStatusChanged(event(SessionStatus.Fetched));

        expect(webhooks.sendSessionStatusWebhook).not.toHaveBeenCalled();
    });

    it.each([
        SessionStatus.Active,
        SessionStatus.Completed,
        SessionStatus.Failed,
        SessionStatus.Cancelled,
    ])("leaves %s to the webhooks that report it", async (status) => {
        const { listener, sessions, webhooks } = setup({
            webhookEndpointId: "endpoint-1",
        });

        await listener.handleStatusChanged(event(status));

        expect(sessions.getForTenant).not.toHaveBeenCalled();
        expect(webhooks.sendSessionStatusWebhook).not.toHaveBeenCalled();
    });

    it("does nothing for a session without webhook", async () => {
        const { listener, webhooks } = setup({});

        await listener.handleStatusChanged(event(SessionStatus.Fetched));

        expect(webhooks.sendSessionStatusWebhook).not.toHaveBeenCalled();
    });

    it("only logs a failed delivery", async () => {
        const { listener, webhooks, logger } = setup({
            webhookEndpointId: "endpoint-1",
        });
        webhooks.sendSessionStatusWebhook.mockRejectedValue(
            new Error(
                "Error sending webhook: the webhook could not be reached",
            ),
        );

        await expect(
            listener.handleStatusChanged(event(SessionStatus.Fetched)),
        ).resolves.toBeUndefined();

        expect(logger.warn).toHaveBeenCalledWith(
            expect.objectContaining({
                sessionId: "session-1",
                status: SessionStatus.Fetched,
            }),
            "Could not report the session status to its webhook",
        );
    });
});
