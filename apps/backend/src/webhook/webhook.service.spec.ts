import { of } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import { memorySecretStore } from "../../test/secrets/tenant-secret-test-store.js";
import { InMemoryWebhookOutboxStore } from "../../test/webhook/in-memory-webhook-outbox-store.js";
import { SecretReferences } from "../platform/secrets/application/secret-references.js";
import { SecretFieldValues } from "../platform/secrets/tenant-secrets/application/secret-field-values.js";
import type { SessionData } from "../session/domain/session-data.js";
import { SessionStatus } from "../session/domain/session-state.js";
import { WebhookEventsService } from "./application/webhook-events.service.js";
import { WebhookOutbox } from "./application/webhook-outbox.js";
import type { WebhookEvent } from "./domain/webhook-events.js";
import { WebhookService } from "./webhook.service.js";

/**
 * The webhook events through the outbox, sent by the real transport over a
 * mocked HTTP client: `post` gets the body as the JSON string it signed.
 */
function setup() {
    const post = vi.fn().mockReturnValue(of({ data: {}, status: 200 }));
    const policy = {
        assertSafeUrl: vi.fn().mockResolvedValue(undefined),
        safeLookup: vi.fn(),
    };
    const transport = new WebhookService(
        { post } as never,
        policy as never,
        { setContext: vi.fn(), debug: vi.fn(), error: vi.fn() } as never,
        new SecretFieldValues(memorySecretStore().repo, new SecretReferences()),
    );
    const store = new InMemoryWebhookOutboxStore();
    const outbox = new WebhookOutbox(
        store,
        transport,
        { findForTenant: async () => null },
        {
            delivered: async () => undefined,
            failed: async () => undefined,
            unexpected: vi.fn(),
        },
        { retryWindowMs: 60_000, retentionMs: 60_000, leaseMs: 60_000 },
    );
    return {
        service: new WebhookEventsService(outbox),
        transport,
        store,
        post,
        policy,
    };
}

/** The bodies POSTed so far, parsed, without the envelope fields. */
async function sent(post: ReturnType<typeof vi.fn>) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    return post.mock.calls.map(([, body]) => {
        const parsed = typeof body === "string" ? JSON.parse(body) : body;
        const {
            event_id: _id,
            sequence: _seq,
            occurredAt: _at,
            ...rest
        } = parsed;
        return rest;
    });
}

describe("Webhook event payloads", () => {
    const webhook = {
        url: "https://result.example/hook",
        auth: { type: "none" as const },
        includeRawTokensFor: ["pid"],
    };
    const session = {
        id: "session-1",
        tenantId: "tenant-1",
        requestId: "pid",
        transaction_data: [{ type: "payment" }],
    } as unknown as SessionData;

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

        expect((await sent(post))[0]).toEqual({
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

    it("puts the envelope in front of every body", async () => {
        const { service, post, store } = setup();

        await service.sendSessionCancelledWebhook(webhook, session);
        await sent(post);

        const body = JSON.parse(post.mock.calls[0][1]);
        expect(Object.keys(body).slice(0, 4)).toEqual([
            "event_id",
            "sequence",
            "occurredAt",
            "type",
        ]);
        expect(body).toMatchObject({
            event_id: store.rows[0].id,
            sequence: 1,
            occurredAt: store.rows[0].occurredAt.toISOString(),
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

        expect((await sent(post))[0]).toEqual({
            type: "presentation.result",
            status: "failed",
            outcome,
            session: "session-1",
            transaction_data: [{ type: "payment" }],
        });
    });

    it("sends no status or outcome without a result", async () => {
        const { service, post } = setup();

        await service.sendWebhook({ webhook, session });

        expect(Object.keys((await sent(post))[0])).toEqual([
            "type",
            "session",
            "transaction_data",
        ]);
    });

    it("adds the caller reference to every webhook of a session that has one", async () => {
        const { service, transport, post } = setup();
        const referenced = {
            ...session,
            reference: "order-4711",
        } as unknown as SessionData;

        await service.sendWebhook({ webhook, session: referenced });
        await service.sendWebhookNotification(webhook, referenced, {
            id: "n-1",
            credentialConfigurationId: "pid",
        });
        await transport.sendClaimsWebhook({
            webhook,
            session: "session-1",
            reference: "order-4711",
            credentialConfigurationId: "pid",
        });

        const bodies = await sent(post);
        expect(bodies).toHaveLength(3);
        for (const body of bodies)
            expect(body).toMatchObject({
                session: "session-1",
                reference: "order-4711",
            });
    });

    it("omits the reference when the session has none", async () => {
        const { service, transport, post } = setup();

        await service.sendWebhookNotification(webhook, session, {
            id: "n-1",
            credentialConfigurationId: "pid",
        });
        await transport.sendClaimsWebhook({
            webhook,
            session: "session-1",
            credentialConfigurationId: "pid",
        });

        for (const body of await sent(post))
            expect(body).not.toHaveProperty("reference");
    });

    it("reports a cancelled session with its reference and reason", async () => {
        const { service, post } = setup();

        await service.sendSessionCancelledWebhook(
            webhook,
            { ...session, reference: "order-4711" } as SessionData,
            "sent to wrong recipient",
        );

        expect((await sent(post))[0]).toEqual({
            type: "session.cancelled",
            status: "cancelled",
            session: "session-1",
            reference: "order-4711",
            reason: "sent to wrong recipient",
        });
    });

    it("reports credentials revoked with their wallet unit", async () => {
        const { service, post, policy, store } = setup();

        await service.sendCredentialsRevokedWebhook("tenant-1", webhook, {
            session: "session-1",
            reference: "order-4711",
            credentialConfigurationId: "pid",
            statusEntries: [{ uri: "https://issuer.example/list-1", idx: 3 }],
        });

        expect((await sent(post))[0]).toEqual({
            type: "credentials.revoked",
            status: "revoked",
            reason: "wallet_unit_revoked",
            session: "session-1",
            reference: "order-4711",
            credentialConfigurationId: "pid",
            statusEntries: [{ uri: "https://issuer.example/list-1", idx: 3 }],
        });
        expect(policy.assertSafeUrl).toHaveBeenCalledWith(webhook.url);
        expect(store.rows[0].scope).toEqual({
            sessionType: "issuance",
            requestId: null,
            credentialConfigurationIds: ["pid"],
        });
    });

    it("bounds every webhook request and follows redirects itself", async () => {
        const { service, transport, post, policy } = setup();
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
        await transport.sendClaimsWebhook({
            webhook,
            session: "session-1",
            credentialConfigurationId: "pid",
        });
        await sent(post);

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
        // The events go as the JSON they were signed as, with their ID;
        // the claims webhook as an object.
        const events = post.mock.calls.filter(
            ([, body]) => typeof body === "string",
        );
        expect(events).toHaveLength(3);
        for (const [, body, options] of events) {
            expect(options.headers).toMatchObject({
                "content-type": "application/json",
                "webhook-id": JSON.parse(body).event_id,
                "webhook-timestamp": expect.stringMatching(/^\d+$/),
            });
        }
    });

    it("omits the reason of a cancelled session when none was given", async () => {
        const { service, post } = setup();

        await service.sendSessionCancelledWebhook(webhook, session);

        expect((await sent(post))[0]).toEqual({
            type: "session.cancelled",
            status: "cancelled",
            session: "session-1",
        });
    });
});

describe("Webhook events by the webhook's events", () => {
    const session = {
        id: "session-1",
        tenantId: "tenant-1",
        reference: "order-4711",
    } as unknown as SessionData;
    const updatedAt = new Date("2026-12-01T10:00:00.000Z");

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

        expect((await sent(post))[0]).toEqual({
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

        expect((await sent(post))[0]).toMatchObject({
            type: "session.expired",
            status: "expired",
        });
    });

    it("sends neither fetched nor expired to a webhook without events", async () => {
        const { service, post, policy, store } = setup();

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

        expect(await sent(post)).toEqual([]);
        expect(policy.assertSafeUrl).not.toHaveBeenCalled();
        expect(store.rows).toEqual([]);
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
            "tenant-1",
            webhookFor(["credentials.status_changed"]),
            change,
        );

        expect((await sent(post))[0]).toEqual({
            type: "credentials.status_changed",
            ...change,
        });
    });

    it("sends no credential status change to a webhook without events", async () => {
        const { service, post } = setup();

        await service.sendCredentialStatusChangedWebhook(
            "tenant-1",
            webhookFor(),
            {
                session: "session-1",
                credentialConfigurationId: "pid",
                status: 1,
                previousStatus: [0],
                cause: "api",
                statusEntries: [],
                changedAt: "2026-12-01T10:00:00.000Z",
            },
        );

        expect(await sent(post)).toEqual([]);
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
        await service.sendCredentialsRevokedWebhook("tenant-1", webhook, {
            session: "session-1",
            credentialConfigurationId: "pid",
            statusEntries: [],
        });

        expect((await sent(post)).map((body) => body.type)).toEqual([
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
        await service.sendCredentialsRevokedWebhook("tenant-1", webhook, {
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

        const bodies = await sent(post);
        expect(bodies).toHaveLength(1);
        expect(bodies[0]).toMatchObject({ type: "session.cancelled" });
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

    it("returns the answer of a presentation result's receiver", async () => {
        const { service, post } = setup();
        post.mockReturnValue(
            of({ status: 200, data: { redirectUri: "https://rp.example/ok" } }),
        );

        await expect(
            service.sendWebhook({ webhook: webhookFor(), session }),
        ).resolves.toEqual({ redirectUri: "https://rp.example/ok" });
    });

    it("always sends the claims webhook, whatever the events", async () => {
        const { transport, post } = setup();

        await transport.sendClaimsWebhook({
            webhook: webhookFor(["session.fetched"]),
            session: "session-1",
            credentialConfigurationId: "pid",
        });

        expect(post).toHaveBeenCalledTimes(1);
        expect(post.mock.calls[0][1]).not.toHaveProperty("type");
    });
});
