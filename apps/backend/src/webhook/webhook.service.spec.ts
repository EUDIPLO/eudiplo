import { of } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import { SecretReferences } from "../platform/secrets/application/secret-references.js";
import type { SessionData } from "../session/domain/session-data.js";
import { SessionStatus } from "../session/domain/session-state.js";
import type { WebhookEvent } from "./domain/webhook-events.js";
import { WebhookService } from "./webhook.service.js";

describe("WebhookService presentation payloads", () => {
    const webhook = {
        url: "https://result.example/hook",
        auth: { type: "none" as const },
        includeRawTokensFor: ["pid"],
    };
    const session = {
        id: "session-1",
        tenantId: "tenant-1",
        transaction_data: [{ type: "payment" }],
    } as unknown as SessionData;

    function setup() {
        const post = vi.fn().mockReturnValue(of({ data: {} }));
        const policy = {
            assertSafeUrl: vi.fn().mockResolvedValue(undefined),
            safeLookup: vi.fn(),
        };
        const service = new WebhookService(
            { post } as never,
            policy as never,
            { setContext: vi.fn(), debug: vi.fn(), error: vi.fn() } as never,
            new SecretReferences(),
        );
        return { service, post, policy };
    }

    it("adds status and outcome to a completed presentation, keeping the existing fields", async () => {
        const { service, post } = setup();
        const outcome = {
            result: "success" as const,
            credentials: [{ id: "pid", verified: true }],
        };

        await service.sendWebhook({
            webhook,
            session,
            credentials: [{ id: "pid", values: [{ given_name: "Erika" }] }],
            rawPresentationPayload: { vp_token: { pid: ["raw-sd-jwt"] } },
            result: { status: "completed", outcome },
        });

        expect(post.mock.calls[0][1]).toEqual({
            type: "presentation.result",
            status: "completed",
            outcome,
            credentials: [
                {
                    id: "pid",
                    values: [{ given_name: "Erika" }],
                    rawToken: "raw-sd-jwt",
                },
            ],
            session: "session-1",
            transaction_data: [{ type: "payment" }],
        });
    });

    it("sends a failed presentation without credentials", async () => {
        const { service, post } = setup();
        const outcome = {
            result: "failed" as const,
            error: "trust_chain_not_trusted",
            message: "The credential issuer is not in the trusted list.",
        };

        await service.sendWebhook({
            webhook,
            session,
            result: { status: "failed", outcome },
        });

        const payload = JSON.parse(JSON.stringify(post.mock.calls[0][1]));
        expect(payload).toEqual({
            type: "presentation.result",
            status: "failed",
            outcome,
            session: "session-1",
            transaction_data: [{ type: "payment" }],
        });
    });

    it("sends no status or outcome without a result", async () => {
        const { service, post } = setup();

        await service.sendWebhook({
            webhook,
            session,
        });

        expect(Object.keys(post.mock.calls[0][1])).toEqual([
            "type",
            "credentials",
            "session",
            "transaction_data",
        ]);
    });

    it("adds the caller reference to every webhook of a session that has one", async () => {
        const { service, post } = setup();
        const referenced = {
            ...session,
            reference: "order-4711",
        } as unknown as SessionData;

        await service.sendWebhook({
            webhook,
            session: referenced as never,
        });
        await service.sendWebhookNotification(webhook, referenced as never, {
            id: "n-1",
            credentialConfigurationId: "pid",
        });
        await service.sendClaimsWebhook({
            webhook,
            session: "session-1",
            reference: "order-4711",
            credentialConfigurationId: "pid",
        });

        for (const [, payload] of post.mock.calls)
            expect(payload).toMatchObject({
                session: "session-1",
                reference: "order-4711",
            });
    });

    it("omits the reference when the session has none", async () => {
        const { service, post } = setup();

        await service.sendWebhookNotification(webhook, session as never, {
            id: "n-1",
            credentialConfigurationId: "pid",
        });
        await service.sendClaimsWebhook({
            webhook,
            session: "session-1",
            credentialConfigurationId: "pid",
        });

        for (const [, payload] of post.mock.calls)
            expect(payload).not.toHaveProperty("reference");
    });

    it("reports a cancelled session with its reference and reason", async () => {
        const { service, post } = setup();

        await service.sendSessionCancelledWebhook(
            webhook,
            { ...session, reference: "order-4711" } as SessionData,
            "sent to wrong recipient",
        );

        expect(post.mock.calls[0][1]).toEqual({
            type: "session.cancelled",
            status: "cancelled",
            session: "session-1",
            reference: "order-4711",
            reason: "sent to wrong recipient",
        });
    });

    it("reports credentials revoked with their wallet unit", async () => {
        const { service, post, policy } = setup();

        await service.sendCredentialsRevokedWebhook(webhook, {
            session: "session-1",
            reference: "order-4711",
            credentialConfigurationId: "pid",
            statusEntries: [{ uri: "https://issuer.example/list-1", idx: 3 }],
        });

        expect(policy.assertSafeUrl).toHaveBeenCalledWith(webhook.url);
        expect(post.mock.calls[0][1]).toEqual({
            type: "credentials.revoked",
            status: "revoked",
            reason: "wallet_unit_revoked",
            session: "session-1",
            reference: "order-4711",
            credentialConfigurationId: "pid",
            statusEntries: [{ uri: "https://issuer.example/list-1", idx: 3 }],
        });
    });

    it("bounds every webhook request and follows redirects itself", async () => {
        const { service, post, policy } = setup();
        const webhook = {
            url: "https://result.example/hook",
            auth: {
                type: "apiKey" as const,
                config: { headerName: "x-api-key", value: "secret" },
            },
        };

        await service.sendWebhook({ webhook, session });
        await service.sendWebhookNotification(webhook, session, {
            id: "n-1",
            credentialConfigurationId: "pid",
        });
        await service.sendSessionCancelledWebhook(webhook, session);
        await service.sendClaimsWebhook({
            webhook,
            session: "session-1",
            credentialConfigurationId: "pid",
        });

        expect(post).toHaveBeenCalledTimes(4);
        for (const [, , options] of post.mock.calls)
            expect(options).toMatchObject({
                headers: { "x-api-key": "secret" },
                lookup: policy.safeLookup,
                maxRedirects: 0,
                signal: expect.any(AbortSignal),
                maxContentLength: 5 * 1024 * 1024,
                httpAgent: false,
                httpsAgent: false,
            });
    });

    it("omits the reason of a cancelled session when none was given", async () => {
        const { service, post } = setup();

        await service.sendSessionCancelledWebhook(webhook, session);

        expect(post.mock.calls[0][1]).toEqual({
            type: "session.cancelled",
            status: "cancelled",
            session: "session-1",
        });
    });
});

describe("WebhookService events", () => {
    const session = {
        id: "session-1",
        tenantId: "tenant-1",
        reference: "order-4711",
    } as unknown as SessionData;
    const updatedAt = new Date("2026-12-01T10:00:00.000Z");

    function setup() {
        const post = vi.fn().mockReturnValue(of({ data: {} }));
        const policy = {
            assertSafeUrl: vi.fn().mockResolvedValue(undefined),
            safeLookup: vi.fn(),
        };
        const service = new WebhookService(
            { post } as never,
            policy as never,
            { setContext: vi.fn(), debug: vi.fn(), error: vi.fn() } as never,
            new SecretReferences(),
        );
        return { service, post, policy };
    }

    const webhookFor = (events?: WebhookEvent[]) => ({
        url: "https://events.example/hook",
        auth: { type: "none" as const },
        ...(events ? { events } : {}),
    });

    it("reports a fetched session with its status, reference and time", async () => {
        const { service, post } = setup();

        await service.sendSessionStatusWebhook(
            webhookFor(["session.fetched"]),
            session,
            SessionStatus.Fetched,
            updatedAt,
        );

        expect(post.mock.calls[0][1]).toEqual({
            type: "session.fetched",
            status: "fetched",
            session: "session-1",
            reference: "order-4711",
            updatedAt: "2026-12-01T10:00:00.000Z",
        });
    });

    it("reports an expired session as session.expired", async () => {
        const { service, post } = setup();

        await service.sendSessionStatusWebhook(
            webhookFor(["session.expired"]),
            session,
            SessionStatus.Expired,
            updatedAt,
        );

        expect(post.mock.calls[0][1]).toMatchObject({
            type: "session.expired",
            status: "expired",
        });
    });

    it("sends neither fetched nor expired to a webhook without events", async () => {
        const { service, post, policy } = setup();

        await service.sendSessionStatusWebhook(
            webhookFor(),
            session,
            SessionStatus.Fetched,
            updatedAt,
        );
        await service.sendSessionStatusWebhook(
            webhookFor(),
            session,
            SessionStatus.Expired,
            updatedAt,
        );

        expect(post).not.toHaveBeenCalled();
        expect(policy.assertSafeUrl).not.toHaveBeenCalled();
    });

    it("reports a credential status change with its entries and reason", async () => {
        const { service, post } = setup();
        const change = {
            session: "session-1",
            reference: "order-4711",
            credentialConfigurationId: "pid",
            status: 1,
            previousStatus: [0],
            reason: "fraud",
            cause: "api",
            statusEntries: [{ uri: "https://issuer.example/list-1", idx: 7 }],
            changedAt: "2026-12-01T10:00:00.000Z",
        };

        await service.sendCredentialStatusChangedWebhook(
            webhookFor(["credentials.status_changed"]),
            change,
        );

        expect(post.mock.calls[0][1]).toEqual({
            type: "credentials.status_changed",
            ...change,
        });
    });

    it("sends no credential status change to a webhook without events", async () => {
        const { service, post } = setup();

        await service.sendCredentialStatusChangedWebhook(webhookFor(), {
            session: "session-1",
            credentialConfigurationId: "pid",
            status: 1,
            previousStatus: [0],
            cause: "api",
            statusEntries: [],
            changedAt: "2026-12-01T10:00:00.000Z",
        });

        expect(post).not.toHaveBeenCalled();
    });

    it("sends the events of before to a webhook without events", async () => {
        const { service, post } = setup();
        const webhook = webhookFor();

        await service.sendWebhook({ webhook, session, result: undefined });
        await service.sendWebhookNotification(webhook, session, {
            id: "n-1",
            credentialConfigurationId: "pid",
        });
        await service.sendSessionCancelledWebhook(webhook, session);
        await service.sendCredentialsRevokedWebhook(webhook, {
            session: "session-1",
            credentialConfigurationId: "pid",
            statusEntries: [],
        });

        expect(post.mock.calls.map(([, payload]) => payload.type)).toEqual([
            "presentation.result",
            "credential.notification",
            "session.cancelled",
            "credentials.revoked",
        ]);
    });

    it("sends only the events the webhook lists", async () => {
        const { service, post } = setup();
        const webhook = webhookFor(["session.cancelled"]);

        await service.sendWebhookNotification(webhook, session, {
            id: "n-1",
            credentialConfigurationId: "pid",
        });
        await service.sendCredentialsRevokedWebhook(webhook, {
            session: "session-1",
            credentialConfigurationId: "pid",
            statusEntries: [],
        });
        await service.sendSessionStatusWebhook(
            webhook,
            session,
            SessionStatus.Fetched,
            updatedAt,
        );
        await service.sendSessionCancelledWebhook(webhook, session);

        expect(post).toHaveBeenCalledTimes(1);
        expect(post.mock.calls[0][1]).toMatchObject({
            type: "session.cancelled",
        });
    });

    it("answers a presentation result with nothing when the webhook leaves it out", async () => {
        const { service, post, policy } = setup();

        const response = await service.sendWebhook({
            webhook: webhookFor(["session.fetched"]),
            session,
            result: {
                status: "completed",
                outcome: { result: "success" as const, credentials: [] },
            },
        });

        expect(response).toEqual({});
        expect(post).not.toHaveBeenCalled();
        expect(policy.assertSafeUrl).not.toHaveBeenCalled();
    });

    it("always sends the claims webhook, whatever the events", async () => {
        const { service, post } = setup();

        await service.sendClaimsWebhook({
            webhook: webhookFor(["session.fetched"]),
            session: "session-1",
            credentialConfigurationId: "pid",
        });

        expect(post).toHaveBeenCalledTimes(1);
        expect(post.mock.calls[0][1]).not.toHaveProperty("type");
    });
});
