import { describe, expect, it, vi } from "vitest";
import type { CredentialStatusChangedEvent } from "../issuer/status-list/domain/status-change.js";
import { CredentialStatusWebhookListener } from "./credential-status-webhook.listener.js";

const event: CredentialStatusChangedEvent = {
    tenantId: "tenant-1",
    sessionId: "session-1",
    reference: "order-1",
    credentialConfigurationId: "pid",
    status: 1,
    entries: [
        {
            statusListId: "list-1",
            index: 7,
            uri: "https://issuer.example/list-1",
            previousStatus: 0,
        },
    ],
    context: {
        cause: "api",
        actor: { type: "client", id: "ops" },
        reason: "fraud",
        comment: "not sent to the webhook",
    },
    changedAt: new Date("2026-12-01T10:00:00Z"),
    publishedAt: new Date("2026-12-01T10:00:01Z"),
};

const endpoint = {
    id: "endpoint-1",
    tenantId: "tenant-1",
    url: "https://endpoint.example/hook",
    auth: { type: "none" },
    events: ["credentials.status_changed"],
};

function setup(options: {
    configurationEndpoint?: string;
    session?: Record<string, unknown> | null;
}) {
    const sessions = {
        getForTenant: vi.fn(async () => {
            if (options.session === null) throw new Error("not found");
            return {
                id: "session-1",
                tenantId: "tenant-1",
                ...options.session,
            };
        }),
    };
    const webhooks = {
        sendCredentialStatusChangedWebhook: vi
            .fn()
            .mockResolvedValue(undefined),
    };
    const endpoints = { findForTenant: vi.fn().mockResolvedValue(endpoint) };
    const configurations = {
        findForTenant: vi.fn().mockResolvedValue({
            webhookEndpointId: options.configurationEndpoint,
        }),
    };
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const listener = new CredentialStatusWebhookListener(
        sessions as never,
        webhooks as never,
        endpoints as never,
        configurations as never,
        logger as never,
    );
    return { listener, sessions, webhooks, endpoints, logger };
}

describe("CredentialStatusWebhookListener", () => {
    it("sends the change to the credential configuration's endpoint without the comment", async () => {
        const { listener, webhooks, endpoints, sessions } = setup({
            configurationEndpoint: "endpoint-1",
        });

        await listener.handle(event);

        expect(endpoints.findForTenant).toHaveBeenCalledWith(
            "tenant-1",
            "endpoint-1",
        );
        expect(sessions.getForTenant).not.toHaveBeenCalled();
        expect(
            webhooks.sendCredentialStatusChangedWebhook,
        ).toHaveBeenCalledWith(
            "tenant-1",
            expect.objectContaining({ url: endpoint.url }),
            {
                session: "session-1",
                reference: "order-1",
                credentialConfigurationId: "pid",
                status: 1,
                previousStatus: [0],
                reason: "fraud",
                cause: "api",
                statusEntries: [
                    { uri: "https://issuer.example/list-1", idx: 7 },
                ],
                changedAt: "2026-12-01T10:00:00.000Z",
                publishedAt: "2026-12-01T10:00:01.000Z",
            },
        );
    });

    it("falls back to the session's webhook", async () => {
        const parsedWebhook = {
            url: "https://request.example/hook",
            auth: { type: "none" as const },
            events: ["credentials.status_changed" as const],
        };
        const { listener, webhooks } = setup({ session: { parsedWebhook } });

        await listener.handle(event);

        expect(
            webhooks.sendCredentialStatusChangedWebhook.mock.calls[0]?.[1],
        ).toBe(parsedWebhook);
    });

    it("falls back to the session's webhook when the configuration's endpoint is gone", async () => {
        const parsedWebhook = {
            url: "https://request.example/hook",
            auth: { type: "none" as const },
            events: ["credentials.status_changed" as const],
        };
        const { listener, webhooks, endpoints } = setup({
            configurationEndpoint: "deleted-endpoint",
            session: { parsedWebhook },
        });
        endpoints.findForTenant.mockResolvedValue(null);

        await listener.handle(event);

        expect(
            webhooks.sendCredentialStatusChangedWebhook.mock.calls[0]?.[1],
        ).toBe(parsedWebhook);
    });

    it("sends nothing when the session is gone and the configuration has no endpoint", async () => {
        const { listener, webhooks } = setup({ session: null });

        await listener.handle(event);

        expect(
            webhooks.sendCredentialStatusChangedWebhook,
        ).not.toHaveBeenCalled();
    });

    it("sends nothing to a webhook that does not list the event", async () => {
        const { listener, webhooks, endpoints } = setup({
            configurationEndpoint: "endpoint-1",
        });
        endpoints.findForTenant.mockResolvedValue({
            ...endpoint,
            events: null,
        });

        await listener.handle(event);

        expect(
            webhooks.sendCredentialStatusChangedWebhook,
        ).not.toHaveBeenCalled();
    });

    it("only logs a failed delivery", async () => {
        const { listener, webhooks, logger } = setup({
            configurationEndpoint: "endpoint-1",
        });
        webhooks.sendCredentialStatusChangedWebhook.mockRejectedValue(
            new Error("timeout"),
        );

        await expect(listener.handle(event)).resolves.toBeUndefined();
        expect(logger.warn).toHaveBeenCalled();
    });
});
