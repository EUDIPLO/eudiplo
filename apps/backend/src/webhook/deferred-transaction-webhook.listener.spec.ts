import { describe, expect, it, vi } from "vitest";
import type { DeferredTransactionEvent } from "../issuer/issuance/oid4vci/domain/deferred-transaction-event.js";
import { SessionNotFound } from "../session/application/session-errors.js";
import { DeferredTransactionWebhookListener } from "./deferred-transaction-webhook.listener.js";

const pending: DeferredTransactionEvent = {
    tenantId: "tenant-1",
    sessionId: "session-1",
    transactionId: "tx-1",
    credentialConfigurationId: "pid",
    change: "pending",
    changedAt: new Date("2026-12-01T10:00:00Z"),
    cause: "subject_binding",
    interval: 5,
    expiresAt: new Date("2026-12-02T10:00:00Z"),
};

function setup(
    options: {
        configurationEndpoint?: string;
        session?: Record<string, unknown> | null;
        events?: string[] | null;
    } = {},
) {
    const endpoint = {
        id: "endpoint-1",
        tenantId: "tenant-1",
        url: "https://endpoint.example/hook",
        auth: { type: "none" },
        events:
            options.events === undefined
                ? ["deferred.pending", "deferred.completed"]
                : options.events,
    };
    const sessions = {
        getForTenant: vi.fn(async () => {
            if (options.session === null) throw new SessionNotFound();
            return {
                id: "session-1",
                tenantId: "tenant-1",
                reference: "order-1",
                webhookEndpointId: "endpoint-1",
                ...options.session,
            };
        }),
    };
    const webhooks = {
        sendDeferredTransactionWebhook: vi.fn().mockResolvedValue(undefined),
    };
    const endpoints = { findForTenant: vi.fn().mockResolvedValue(endpoint) };
    const configurations = {
        findForTenant: vi.fn().mockResolvedValue({
            webhookEndpointId: options.configurationEndpoint,
        }),
    };
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const listener = new DeferredTransactionWebhookListener(
        sessions as never,
        webhooks as never,
        endpoints as never,
        configurations as never,
        logger as never,
    );
    return { listener, webhooks, endpoints, logger };
}

describe("DeferredTransactionWebhookListener", () => {
    it("sends deferred.pending with the transaction ID, cause and reference", async () => {
        const { listener, webhooks, endpoints } = setup({
            configurationEndpoint: "endpoint-1",
        });

        await listener.handle(pending);

        expect(endpoints.findForTenant).toHaveBeenCalledWith(
            "tenant-1",
            "endpoint-1",
        );
        expect(webhooks.sendDeferredTransactionWebhook).toHaveBeenCalledWith(
            "tenant-1",
            expect.objectContaining({
                url: "https://endpoint.example/hook",
            }),
            {
                type: "deferred.pending",
                status: "pending",
                transaction_id: "tx-1",
                session: "session-1",
                reference: "order-1",
                credentialConfigurationId: "pid",
                cause: "subject_binding",
                interval: 5,
                expiresAt: "2026-12-02T10:00:00.000Z",
                changedAt: "2026-12-01T10:00:00.000Z",
            },
        );
    });

    it("falls back to the session's webhook endpoint", async () => {
        const { listener, webhooks } = setup();
        await listener.handle(pending);
        expect(webhooks.sendDeferredTransactionWebhook).toHaveBeenCalledOnce();
    });

    it("maps each change to its event and the transaction's status", async () => {
        const { listener, webhooks } = setup({
            events: [
                "deferred.completed",
                "deferred.failed",
                "deferred.approved",
                "deferred.rejected",
                "deferred.delivered",
            ],
        });
        const changes = [
            ["completed", "deferred.completed", "ready"],
            ["failed", "deferred.failed", "failed"],
            ["approved", "deferred.approved", "pending"],
            ["rejected", "deferred.rejected", "rejected"],
            ["delivered", "deferred.delivered", "retrieved"],
        ] as const;
        for (const [change] of changes) {
            await listener.handle({
                tenantId: "tenant-1",
                sessionId: "session-1",
                transactionId: "tx-1",
                credentialConfigurationId: "pid",
                change,
                changedAt: new Date("2026-12-01T10:00:00Z"),
                ...(change === "approved"
                    ? { approvals: { given: 1, required: 2 } }
                    : {}),
                ...(change === "rejected" ? { reason: "other" } : {}),
            });
        }
        const sent = webhooks.sendDeferredTransactionWebhook.mock.calls.map(
            ([, , payload]) => [payload.type, payload.status],
        );
        expect(sent).toEqual(changes.map(([, type, status]) => [type, status]));
        expect(
            webhooks.sendDeferredTransactionWebhook.mock.calls[2]?.[2],
        ).toMatchObject({ approvalsGiven: 1, approvalsRequired: 2 });
        expect(
            webhooks.sendDeferredTransactionWebhook.mock.calls[3]?.[2],
        ).toMatchObject({ reason: "other" });
    });

    it("reports the status the issuing approval left", async () => {
        const { listener, webhooks } = setup({ events: ["deferred.approved"] });
        await listener.handle({
            ...pending,
            change: "approved",
            cause: undefined,
            interval: undefined,
            expiresAt: undefined,
            approvals: { given: 1, required: 1 },
            status: "ready",
        });
        expect(
            webhooks.sendDeferredTransactionWebhook.mock.calls[0]?.[2],
        ).toMatchObject({ type: "deferred.approved", status: "ready" });
    });

    it("sends nothing to a webhook that does not list the event, nor by default", async () => {
        const listed = setup({ events: ["presentation.result"] });
        await listed.listener.handle(pending);
        expect(
            listed.webhooks.sendDeferredTransactionWebhook,
        ).not.toHaveBeenCalled();

        const byDefault = setup({ events: null });
        await byDefault.listener.handle(pending);
        expect(
            byDefault.webhooks.sendDeferredTransactionWebhook,
        ).not.toHaveBeenCalled();
    });

    it("sends nothing without a webhook", async () => {
        const { listener, webhooks } = setup({
            session: { webhookEndpointId: undefined },
        });
        await listener.handle(pending);
        expect(webhooks.sendDeferredTransactionWebhook).not.toHaveBeenCalled();
    });

    it("uses the configuration's endpoint without a reference when the session is gone", async () => {
        const { listener, webhooks } = setup({
            configurationEndpoint: "endpoint-1",
            session: null,
        });
        await listener.handle(pending);
        const payload = webhooks.sendDeferredTransactionWebhook.mock
            .calls[0]?.[2] as Record<string, unknown>;
        expect(payload.session).toBe("session-1");
        expect(payload).not.toHaveProperty("reference");
    });

    it("logs and sends nothing when the session cannot be read", async () => {
        const { listener, webhooks, logger } = setup();
        const sessions = (listener as any).sessionStore;
        sessions.getForTenant.mockRejectedValueOnce(new Error("database down"));
        await expect(listener.handle(pending)).resolves.toBeUndefined();
        expect(webhooks.sendDeferredTransactionWebhook).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith(
            expect.objectContaining({
                transactionId: "tx-1",
                error: "database down",
            }),
            expect.any(String),
        );
    });

    it("logs instead of failing when the event cannot be stored", async () => {
        const { listener, webhooks, logger } = setup();
        webhooks.sendDeferredTransactionWebhook.mockRejectedValueOnce(
            new Error("database down"),
        );
        await expect(listener.handle(pending)).resolves.toBeUndefined();
        expect(logger.warn).toHaveBeenCalledWith(
            expect.objectContaining({
                transactionId: "tx-1",
                error: "database down",
            }),
            expect.any(String),
        );
    });
});
