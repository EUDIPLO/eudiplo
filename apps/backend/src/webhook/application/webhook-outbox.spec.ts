import { beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryWebhookOutboxStore } from "../../../test/webhook/in-memory-webhook-outbox-store.js";
import type { WebhookEndpointData } from "../../issuer/configuration/webhook-endpoint/domain/webhook-endpoint-data.js";
import {
    storedWebhook,
    type WebhookConfiguration,
} from "../domain/webhook-configuration.js";
import { HELD_UNTIL } from "../domain/webhook-event.js";
import type { WebhookEventReader } from "../domain/webhook-event-access.js";
import { WebhookEvent } from "../domain/webhook-events.js";
import { verifyWebhookSignature } from "../domain/webhook-signature.js";
import type { WebhookTransport } from "../ports/webhook-transport.js";
import {
    MAX_DUE_TARGETS_PER_TENANT,
    MAX_IMMEDIATE_DELIVERIES_PER_TENANT,
    WebhookOutbox,
} from "./webhook-outbox.js";

const HOUR = 60 * 60 * 1000;

interface Received {
    url: string;
    body: string;
    parsed: Record<string, any>;
    headers: Record<string, string>;
}

/** A receiver that is up or down. */
class Receiver implements WebhookTransport {
    up = true;
    /** Bodies that reached the receiver, also the ones it failed. */
    readonly received: Received[] = [];
    answer: unknown = {};

    async post(
        webhook: WebhookConfiguration,
        body: string,
        headers: Record<string, string>,
    ): Promise<unknown> {
        if (!this.up) throw new Error("the webhook could not be reached");
        this.received.push({
            url: webhook.url,
            body,
            parsed: JSON.parse(body),
            headers,
        });
        return this.answer;
    }

    sequences() {
        return this.received.map((r) => r.parsed.sequence);
    }
}

const endpoint: WebhookEndpointData = {
    id: "shop",
    tenantId: "tenant-1",
    name: "Shop",
    url: "https://shop.example/hook",
    auth: { type: "none" },
};

const everyone: WebhookEventReader = {
    types: ["issuance", "presentation"],
    readOnly: [],
    limits: {},
};

const session = (id: string) => ({
    id,
    tenantId: "tenant-1",
    requestId: "pid",
    credentialConfigurationIds: [] as string[],
});

describe("WebhookOutbox", () => {
    let store: InMemoryWebhookOutboxStore;
    let receiver: Receiver;
    let endpoints: Map<string, WebhookEndpointData>;
    let now: Date;
    let reporter: { delivered: any; failed: any; unexpected: any };

    function outbox(retryWindowMs = 24 * HOUR) {
        return new WebhookOutbox(
            store,
            receiver,
            {
                findForTenant: async (tenantId, id) =>
                    endpoints.get(`${tenantId}/${id}`) ?? null,
            },
            reporter,
            { retryWindowMs, retentionMs: 7 * 24 * HOUR, leaseMs: 60_000 },
            () => now,
        );
    }

    const stored = () => storedWebhook("WebhookEndpoint", endpoint);

    function cancelled(
        o: WebhookOutbox,
        sessionId: string,
        webhook = stored(),
    ) {
        return o.publish({
            tenantId: "tenant-1",
            webhook,
            session: session(sessionId),
            payload: {
                type: WebhookEvent.SessionCancelled,
                status: "cancelled",
                session: sessionId,
            },
        });
    }

    /** Lets the background deliveries started by publish() finish. */
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    beforeEach(() => {
        store = new InMemoryWebhookOutboxStore();
        receiver = new Receiver();
        endpoints = new Map([[`tenant-1/shop`, endpoint]]);
        now = new Date("2026-12-01T10:00:00.000Z");
        reporter = {
            delivered: vi.fn().mockResolvedValue(undefined),
            failed: vi.fn().mockResolvedValue(undefined),
            unexpected: vi.fn(),
        };
    });

    it("sends each event with its envelope and records it as delivered", async () => {
        const o = outbox();
        await cancelled(o, "s-1");
        await settle();

        expect(receiver.received).toHaveLength(1);
        const [delivery] = receiver.received;
        expect(delivery.parsed).toEqual({
            event_id: store.rows[0].id,
            sequence: 1,
            occurredAt: "2026-12-01T10:00:00.000Z",
            type: "session.cancelled",
            status: "cancelled",
            session: "s-1",
        });
        expect(delivery.headers).toEqual({
            "webhook-id": store.rows[0].id,
            "webhook-timestamp": String(now.getTime() / 1000),
        });
        expect(store.rows[0].delivery).toMatchObject({
            status: "delivered",
            attempts: 1,
        });
    });

    it("numbers the events of a tenant without gaps", async () => {
        const o = outbox();
        await cancelled(o, "s-1");
        await cancelled(o, "s-2");
        await o.publish({
            tenantId: "tenant-2",
            webhook: { url: "https://other.example", auth: { type: "none" } },
            session: { ...session("s-3"), tenantId: "tenant-2" },
            payload: { type: WebhookEvent.SessionCancelled, session: "s-3" },
        });
        await settle();

        expect(store.rows.map((row) => [row.tenantId, row.sequence])).toEqual([
            ["tenant-1", 1],
            ["tenant-1", 2],
            ["tenant-2", 1],
        ]);
    });

    it("stores nothing for an event the webhook leaves out", async () => {
        const o = outbox();
        await o.publish({
            tenantId: "tenant-1",
            webhook: stored(),
            session: session("s-1"),
            payload: { type: WebhookEvent.SessionFetched, session: "s-1" },
        });

        expect(store.rows).toHaveLength(0);
    });

    it("delivers every event in sequence order once an offline receiver is back, with the same event_id on a repeat", async () => {
        const o = outbox();
        receiver.up = false;
        await cancelled(o, "s-1");
        await cancelled(o, "s-2");
        await cancelled(o, "s-3");
        await settle();
        expect(receiver.received).toHaveLength(0);
        // Only the first event was tried: the others wait behind it.
        expect(store.rows.map((row) => row.delivery.attempts)).toEqual([
            1, 0, 0,
        ]);

        // Hours of retries while the receiver is down.
        for (let i = 0; i < 12; i++) {
            now = new Date(now.getTime() + HOUR);
            await o.deliverDue();
        }
        expect(receiver.received).toHaveLength(0);
        // The backoff reached its cap: the next attempt is at most 1.2 h away.
        expect(store.rows[0].delivery.attempts).toBeGreaterThan(8);
        expect(
            store.rows[0].delivery.nextAttemptAt.getTime() -
                (store.rows[0].delivery.lastAttemptAt?.getTime() ?? 0),
        ).toBeLessThanOrEqual(1.2 * HOUR);

        receiver.up = true;
        now = store.rows[0].delivery.nextAttemptAt;
        await o.deliverDue();

        expect(receiver.sequences()).toEqual([1, 2, 3]);
        expect(
            store.rows.every((row) => row.delivery.status === "delivered"),
        ).toBe(true);

        // A receiver that missed the answer gets the event again: same ID.
        await o.redeliver("tenant-1", store.rows[0].id, everyone);
        await settle();
        expect(receiver.received[3].parsed.event_id).toBe(
            receiver.received[0].parsed.event_id,
        );
        expect(receiver.received[3].headers["webhook-id"]).toBe(
            store.rows[0].id,
        );
    });

    it("retries a failed event within a minute once later events wait behind it", async () => {
        const o = outbox();
        receiver.up = false;
        vi.spyOn(Math, "random").mockReturnValue(0.5);
        await cancelled(o, "s-1");
        await settle();
        // Five failed attempts: the backoff is now 160 seconds.
        for (let i = 0; i < 4; i++) {
            now = store.rows[0].delivery.nextAttemptAt;
            await o.deliverDue();
        }
        const lastAttemptAt = store.rows[0].delivery.lastAttemptAt!;
        expect(store.rows[0].delivery).toMatchObject({ attempts: 5 });
        expect(
            store.rows[0].delivery.nextAttemptAt.getTime() -
                lastAttemptAt.getTime(),
        ).toBe(160_000);

        // The receiver is back; a new event waits behind the failed one.
        receiver.up = true;
        now = new Date(lastAttemptAt.getTime() + 5_000);
        await cancelled(o, "s-2");
        await settle();
        expect(receiver.received).toHaveLength(0);
        expect(store.rows[0].delivery.nextAttemptAt).toEqual(
            new Date(lastAttemptAt.getTime() + 60_000),
        );

        now = new Date(lastAttemptAt.getTime() + 60_000);
        await o.deliverDue();
        vi.restoreAllMocks();

        expect(receiver.sequences()).toEqual([1, 2]);
    });

    it("retries a failed event at once when a new event comes more than a minute after its last attempt", async () => {
        const o = outbox();
        receiver.up = false;
        await cancelled(o, "s-1");
        await settle();
        const lastAttemptAt = store.rows[0].delivery.lastAttemptAt!;

        receiver.up = true;
        now = new Date(lastAttemptAt.getTime() + 5 * 60_000);
        await cancelled(o, "s-2");
        await settle();

        expect(receiver.sequences()).toEqual([1, 2]);
    });

    it("keeps retrying a failed event every minute while later events wait behind it", async () => {
        const o = outbox();
        receiver.up = false;
        vi.spyOn(Math, "random").mockReturnValue(0.5);
        await cancelled(o, "s-1");
        await cancelled(o, "s-2");
        await settle();

        const delays: number[] = [];
        for (let i = 0; i < 8; i++) {
            const next = store.rows[0].delivery.nextAttemptAt;
            delays.push(next.getTime() - now.getTime());
            now = next;
            await o.deliverDue();
        }
        vi.restoreAllMocks();

        expect(delays).toEqual([
            10_000, 20_000, 40_000, 60_000, 60_000, 60_000, 60_000, 60_000,
        ]);
        expect(store.rows[1].delivery.attempts).toBe(0);
    });

    it("clears the last error of a redelivered event", async () => {
        const o = outbox();
        receiver.up = false;
        await cancelled(o, "s-1");
        await settle();
        expect(store.rows[0].delivery.lastError).not.toBeNull();

        receiver.up = true;
        await o.redeliver("tenant-1", store.rows[0].id, everyone);
        await settle();

        expect(store.rows[0].delivery).toMatchObject({
            status: "delivered",
            attempts: 1,
            lastError: null,
        });
    });

    it("keeps the held head of a paused endpoint held when a new event comes", async () => {
        const o = outbox(HOUR);
        receiver.up = false;
        await cancelled(o, "s-1");
        await settle();
        now = new Date(now.getTime() + 2 * HOUR);
        await o.deliverDue();
        await cancelled(o, "s-2");
        await cancelled(o, "s-3");
        await settle();

        expect(store.rows[1].delivery.nextAttemptAt).toEqual(HELD_UNTIL);
        expect(store.rows[2].delivery.nextAttemptAt).toEqual(HELD_UNTIL);
    });

    it("holds an event of a paused endpoint that was stored as the pause began", async () => {
        const o = outbox(HOUR);
        receiver.up = false;
        await cancelled(o, "s-1");
        await settle();
        now = new Date(now.getTime() + 2 * HOUR);
        await o.deliverDue();
        await cancelled(o, "s-2");
        await settle();
        // Stored by an instance that read the endpoint before the pause.
        store.rows.push({
            ...store.rows[1],
            id: "late",
            sequence: 3,
            delivery: { ...store.rows[1].delivery, nextAttemptAt: now },
        });

        await o.deliverDue();

        expect(store.rows[2].delivery.nextAttemptAt).toEqual(HELD_UNTIL);
        expect(await store.dueTargets(now, 10, 10)).toEqual([]);
    });

    it("holds an event redelivered while its endpoint is paused", async () => {
        const o = outbox();
        await store.pauseEndpoint("tenant-1", "shop", now, "down");
        await cancelled(o, "s-1");
        await settle();

        const event = await o.redeliver("tenant-1", store.rows[0].id, everyone);
        await settle();

        expect(event.delivery.nextAttemptAt).toEqual(HELD_UNTIL);
        expect(receiver.received).toHaveLength(0);
    });

    it("backs off exponentially between attempts", async () => {
        const o = outbox();
        receiver.up = false;
        vi.spyOn(Math, "random").mockReturnValue(0.5);
        await cancelled(o, "s-1");
        await settle();

        const delays: number[] = [];
        for (let i = 0; i < 4; i++) {
            const next = store.rows[0].delivery.nextAttemptAt;
            delays.push(next.getTime() - now.getTime());
            now = next;
            await o.deliverDue();
        }
        vi.restoreAllMocks();

        expect(delays).toEqual([10_000, 20_000, 40_000, 80_000]);
    });

    it("loses no event when the process stops before the delivery", async () => {
        // The first instance stores the event and stops before sending it.
        receiver.up = false;
        await cancelled(outbox(), "s-1");
        await settle();

        // A new instance over the same database sends it when it is due.
        receiver.up = true;
        now = new Date(now.getTime() + HOUR);
        await outbox().deliverDue();

        expect(receiver.sequences()).toEqual([1]);
    });

    it("lets only one instance send an event at a time", async () => {
        const first = outbox();
        const second = outbox();
        receiver.up = false;
        await cancelled(first, "s-1");
        await settle();
        receiver.up = true;
        now = new Date(now.getTime() + HOUR);

        await Promise.all([first.deliverDue(), second.deliverDue()]);

        expect(receiver.sequences()).toEqual([1]);
    });

    it("signs deliveries with the endpoint's secret so that the receiver can check them", async () => {
        const o = outbox();
        const secret = await o.rotateSigningSecret("tenant-1", "shop");
        await cancelled(o, "s-1");
        await settle();

        const [delivery] = receiver.received;
        const check = (
            changes: Partial<Parameters<typeof verifyWebhookSignature>[0]>,
        ) =>
            verifyWebhookSignature({
                secret,
                id: delivery.headers["webhook-id"],
                timestamp: delivery.headers["webhook-timestamp"],
                body: delivery.body,
                signature: delivery.headers["webhook-signature"],
                now,
                ...changes,
            });
        expect(secret).toMatch(/^whsec_/);
        expect(check({})).toBe(true);
        expect(check({ body: delivery.body.replace("s-1", "s-2") })).toBe(
            false,
        );
        expect(check({ now: new Date(now.getTime() + 10 * 60 * 1000) })).toBe(
            false,
        );
        expect(
            check({ secret: await o.rotateSigningSecret("tenant-1", "shop") }),
        ).toBe(false);
    });

    it("sends a webhook without a signing secret unsigned", async () => {
        await cancelled(outbox(), "s-1");
        await settle();

        expect(receiver.received[0].headers).not.toHaveProperty(
            "webhook-signature",
        );
    });

    it("pauses an endpoint after the retry window and delivers everything in order on resume", async () => {
        const o = outbox(2 * HOUR);
        receiver.up = false;
        await cancelled(o, "s-1");
        await settle();
        for (let i = 0; i < 4; i++) {
            now = new Date(now.getTime() + HOUR);
            await o.deliverDue();
        }

        expect(store.rows[0].delivery.status).toBe("failed");
        expect(reporter.failed).toHaveBeenLastCalledWith(
            expect.objectContaining({ id: store.rows[0].id }),
            "the webhook could not be reached",
            true,
        );
        const state = await o.endpointState("tenant-1", "shop");
        expect(state.pausedAt).toEqual(store.rows[0].delivery.lastAttemptAt);
        expect(state.events).toEqual({ pending: 0, delivered: 0, failed: 1 });

        // Events while paused are stored and wait, even with the receiver up.
        receiver.up = true;
        await cancelled(o, "s-2");
        await settle();
        now = new Date(now.getTime() + HOUR);
        await o.deliverDue();
        expect(receiver.received).toHaveLength(0);

        await expect(
            o.resumeEndpoint("tenant-1", "shop", everyone),
        ).resolves.toEqual({
            resumed: true,
            pending: 2,
        });
        await settle();
        await o.deliverDue();

        expect(receiver.sequences()).toEqual([1, 2]);
        expect((await o.endpointState("tenant-1", "shop")).pausedAt).toBeNull();
    });

    it.each([
        ["session type", { ...everyone, types: ["issuance" as const] }],
        ["configuration", { ...everyone, limits: { presentation: ["other"] } }],
    ])(
        "resumes without resending failed events of a %s the caller may not redeliver",
        async (_, reader) => {
            const o = outbox(HOUR);
            receiver.up = false;
            await cancelled(o, "s-1");
            await settle();
            now = new Date(now.getTime() + 2 * HOUR);
            await o.deliverDue();
            expect(store.rows[0].delivery.status).toBe("failed");
            await cancelled(o, "s-2");
            await settle();
            receiver.up = true;

            await expect(
                o.resumeEndpoint("tenant-1", "shop", reader),
            ).resolves.toEqual({ resumed: true, pending: 1 });
            await settle();
            await o.deliverDue();

            expect(receiver.sequences()).toEqual([2]);
            expect(store.rows[0].delivery.status).toBe("failed");
        },
    );

    it("resumes every failed event the caller may redeliver, over several pages", async () => {
        const o = outbox(HOUR);
        receiver.up = false;
        for (let i = 0; i < 205; i++) await cancelled(o, `s-${i}`);
        await settle();
        for (const row of store.rows) row.delivery.status = "failed";
        store.rows[3].scope.requestId = "other";

        await expect(
            o.resumeEndpoint("tenant-1", "shop", {
                ...everyone,
                limits: { presentation: ["pid"] },
            }),
        ).resolves.toMatchObject({ pending: 204 });
        expect(
            store.rows
                .filter((row) => row.delivery.status === "failed")
                .map((row) => row.scope.requestId),
        ).toEqual(["other"]);
    });

    it("orders the events of a request's webhook per session, without pausing anything", async () => {
        const o = outbox(HOUR);
        const inline = {
            url: "https://result.example",
            auth: { type: "none" as const },
        };
        receiver.up = false;
        await cancelled(o, "s-1", inline);
        await cancelled(o, "s-2", inline);
        await settle();

        // Different sessions are different targets: both were tried.
        expect(store.rows.map((row) => row.delivery.attempts)).toEqual([1, 1]);
        expect(store.rows[0].target).toEqual({
            kind: "inline",
            webhook: inline,
        });

        now = new Date(now.getTime() + 2 * HOUR);
        await o.deliverDue();
        expect(store.rows.map((row) => row.delivery.status)).toEqual([
            "failed",
            "failed",
        ]);
        expect(store.endpoints.size).toBe(0);
    });

    it("fails the events of an endpoint that was deleted", async () => {
        const o = outbox();
        receiver.up = false;
        await cancelled(o, "s-1");
        await settle();
        endpoints.clear();
        now = new Date(now.getTime() + HOUR);
        await o.deliverDue();

        expect(store.rows[0].delivery).toMatchObject({
            status: "failed",
            lastError: "the webhook endpoint no longer exists",
        });
        expect(reporter.failed).toHaveBeenLastCalledWith(
            expect.objectContaining({ id: store.rows[0].id }),
            "the webhook endpoint no longer exists",
            true,
        );
    });

    describe("publishAndAwaitAnswer", () => {
        const result = (o: WebhookOutbox, sessionId: string) =>
            o.publishAndAwaitAnswer({
                tenantId: "tenant-1",
                webhook: stored(),
                session: session(sessionId),
                payload: {
                    type: WebhookEvent.PresentationResult,
                    session: sessionId,
                },
            });

        it("returns the receiver's answer of the next event", async () => {
            receiver.answer = { redirectUri: "https://shop.example/done" };

            await expect(result(outbox(), "s-1")).resolves.toEqual({
                redirectUri: "https://shop.example/done",
            });
        });

        it("throws when the receiver is down and retries later", async () => {
            const o = outbox();
            receiver.up = false;

            await expect(result(o, "s-1")).rejects.toThrow(
                "Error sending webhook: the webhook could not be reached",
            );
            expect(store.rows[0].delivery.status).toBe("pending");
        });

        it("stores a result for a paused endpoint without sending it", async () => {
            const o = outbox();
            await store.pauseEndpoint("tenant-1", "shop", now, "down");

            await expect(result(o, "s-1")).resolves.toBeUndefined();
            expect(receiver.received).toHaveLength(0);
            expect(store.rows[0].delivery).toMatchObject({
                status: "pending",
                nextAttemptAt: HELD_UNTIL,
            });
        });

        it("queues a result behind earlier waiting events of the endpoint", async () => {
            const o = outbox();
            receiver.up = false;
            await cancelled(o, "s-1");
            await settle();
            receiver.up = true;

            await expect(result(o, "s-2")).resolves.toBeUndefined();
            expect(receiver.received).toHaveLength(0);

            now = new Date(now.getTime() + HOUR);
            await o.deliverDue();
            expect(receiver.sequences()).toEqual([1, 2]);
        });
    });

    it("holds the due events of an endpoint paused after they were stored", async () => {
        const o = outbox();
        receiver.up = false;
        await cancelled(o, "s-1");
        await settle();
        // Paused by another instance after the event was stored.
        await store.pauseEndpoint("tenant-1", "shop", now, "down");
        receiver.up = true;
        now = new Date(now.getTime() + HOUR);

        await o.deliverDue();

        expect(receiver.received).toHaveLength(0);
        expect(store.rows[0].delivery.nextAttemptAt).toEqual(HELD_UNTIL);
    });

    it("lets the delivery job fail the held events of a paused endpoint that was deleted", async () => {
        const o = outbox(HOUR);
        receiver.up = false;
        await cancelled(o, "s-1");
        await settle();
        now = new Date(now.getTime() + 2 * HOUR);
        await o.deliverDue();
        await cancelled(o, "s-2");
        await settle();

        store.endpoints.clear();
        receiver.up = true;
        // Stored without the immediate delivery, as when the process stops.
        await o.record({
            tenantId: "tenant-1",
            webhook: stored(),
            session: session("s-3"),
            payload: {
                type: WebhookEvent.SessionCancelled,
                status: "cancelled",
                session: "s-3",
            },
        });
        await o.deliverDue();

        expect(store.rows.map((row) => row.delivery.status)).toEqual([
            "failed",
            "failed",
            "delivered",
        ]);
    });

    it("fails the held events of a paused endpoint that was deleted, so a new one with its ID is not blocked", async () => {
        const o = outbox(HOUR);
        receiver.up = false;
        await cancelled(o, "s-1");
        await settle();
        now = new Date(now.getTime() + 2 * HOUR);
        await o.deliverDue();
        await cancelled(o, "s-2");
        await settle();
        expect(
            (await o.endpointState("tenant-1", "shop")).pausedAt,
        ).not.toBeNull();

        // Deleting the endpoint deletes its pause (the database cascade).
        store.endpoints.clear();
        receiver.up = true;
        await cancelled(o, "s-3");
        await settle();

        expect(store.rows.map((row) => row.delivery.status)).toEqual([
            "failed",
            "failed",
            "delivered",
        ]);
        expect(store.rows[1].delivery.lastError).toBe(
            "the webhook endpoint was deleted while it was paused",
        );
        expect(reporter.failed).toHaveBeenLastCalledWith(
            expect.objectContaining({ id: store.rows[1].id }),
            "the webhook endpoint was deleted while it was paused",
            true,
        );
        expect(receiver.sequences()).toEqual([3]);
    });

    it("refuses to store an event for an attribute provider", async () => {
        await expect(
            outbox().record({
                tenantId: "tenant-1",
                webhook: storedWebhook("AttributeProvider", endpoint),
                session: session("s-1"),
                payload: {
                    type: WebhookEvent.SessionCancelled,
                    session: "s-1",
                },
            }),
        ).rejects.toThrow("receives no webhook events");
        expect(store.rows).toHaveLength(0);
    });

    it("reports a delivery with its attempts, and a redelivery as another one", async () => {
        const o = outbox();
        receiver.up = false;
        await cancelled(o, "s-1");
        await settle();
        expect(reporter.delivered).not.toHaveBeenCalled();
        receiver.up = true;
        now = new Date(now.getTime() + HOUR);
        await o.deliverDue();

        const event = expect.objectContaining({ id: store.rows[0].id });
        expect(reporter.delivered).toHaveBeenCalledExactlyOnceWith(event, 2);

        await o.redeliver("tenant-1", store.rows[0].id, everyone);
        await settle();
        expect(reporter.delivered).toHaveBeenCalledTimes(2);
        expect(reporter.delivered).toHaveBeenLastCalledWith(event, 1);
    });

    it.each([
        ["rejects", () => Promise.reject(new Error("register down"))],
        [
            "throws",
            () => {
                throw new Error("register down");
            },
        ],
    ])(
        "does not send an event again when the reporter %s",
        async (_how, delivered) => {
            reporter.delivered.mockImplementation(delivered);
            receiver.answer = { redirectUri: "https://shop.example/done" };
            const o = outbox();

            await expect(
                o.publishAndAwaitAnswer({
                    tenantId: "tenant-1",
                    webhook: stored(),
                    session: session("s-1"),
                    payload: { type: WebhookEvent.PresentationResult },
                }),
            ).resolves.toEqual(receiver.answer);
            now = new Date(now.getTime() + HOUR);
            await o.deliverDue();

            expect(receiver.received).toHaveLength(1);
            expect(store.rows[0].delivery.status).toBe("delivered");
            expect(reporter.failed).not.toHaveBeenCalled();
            expect(reporter.unexpected).toHaveBeenCalledWith(
                new Error("register down"),
            );
        },
    );

    it("gives an event up and pauses its endpoint when the reporter fails", async () => {
        reporter.failed.mockRejectedValue(new Error("register down"));
        const o = outbox(HOUR);
        receiver.up = false;
        await cancelled(o, "s-1");
        await settle();
        expect(store.rows[0].delivery).toMatchObject({
            status: "pending",
            attempts: 1,
        });
        now = new Date(now.getTime() + 2 * HOUR);
        await o.deliverDue();

        expect(store.rows[0].delivery.status).toBe("failed");
        expect(
            (await o.endpointState("tenant-1", "shop")).pausedAt,
        ).not.toBeNull();
        expect(reporter.unexpected).toHaveBeenCalledTimes(2);
    });

    it("retries a URL the outbound policy refuses, as any failed attempt", async () => {
        const o = new WebhookOutbox(
            store,
            {
                post: async () => {
                    throw new Error("Outbound URL host is not allowed");
                },
            },
            { findForTenant: async () => endpoint },
            reporter,
            { retryWindowMs: HOUR, retentionMs: HOUR, leaseMs: 60_000 },
            () => now,
        );
        await cancelled(o, "s-1");
        await settle();

        expect(store.rows[0].delivery).toMatchObject({
            status: "pending",
            attempts: 1,
            lastError: "Outbound URL host is not allowed",
        });
    });

    it("sends at most a few of a tenant's new events at once and leaves the rest to the job", async () => {
        let inFlight = 0;
        let peak = 0;
        let hold = true;
        const release: Array<() => void> = [];
        const slow = new WebhookOutbox(
            store,
            {
                post: async () => {
                    if (!hold) return {};
                    inFlight++;
                    peak = Math.max(peak, inFlight);
                    return new Promise((resolve) =>
                        release.push(() => {
                            inFlight--;
                            resolve({});
                        }),
                    );
                },
            },
            { findForTenant: async () => endpoint },
            reporter,
            { retryWindowMs: HOUR, retentionMs: HOUR, leaseMs: 60_000 },
            () => now,
        );
        const inline = {
            url: "https://result.example",
            auth: { type: "none" as const },
        };
        for (let i = 0; i < 20; i++) await cancelled(slow, `s-${i}`, inline);
        await settle();

        expect(peak).toBe(MAX_IMMEDIATE_DELIVERIES_PER_TENANT);
        while (release.length) {
            release.shift()?.();
            await settle();
        }
        // The others wait for the delivery job.
        expect(
            store.rows.filter((row) => row.delivery.status === "pending"),
        ).toHaveLength(20 - MAX_IMMEDIATE_DELIVERIES_PER_TENANT);
        hold = false;
        // A run takes at most a few targets of one tenant.
        await slow.deliverDue();
        await slow.deliverDue();
        expect(
            store.rows.every((row) => row.delivery.status === "delivered"),
        ).toBe(true);
    });

    it("gives each tenant a share of a run of the delivery job", async () => {
        const o = outbox();
        receiver.up = false;
        const inline = {
            url: "https://result.example",
            auth: { type: "none" as const },
        };
        for (let i = 0; i < 30; i++) await cancelled(o, `a-${i}`, inline);
        await o.publish({
            tenantId: "tenant-2",
            webhook: inline,
            session: { ...session("b-1"), tenantId: "tenant-2" },
            payload: { type: WebhookEvent.SessionCancelled, session: "b-1" },
        });
        await settle();
        receiver.up = true;
        now = new Date(now.getTime() + HOUR);

        await o.deliverDue(10);

        const sessions = receiver.received.map((r) => r.parsed.session);
        expect(sessions).toContain("b-1");
        expect(sessions).toHaveLength(MAX_DUE_TARGETS_PER_TENANT + 1);
    });

    describe("event access", () => {
        const reader = (
            overrides: Partial<WebhookEventReader>,
        ): WebhookEventReader => ({
            ...everyone,
            ...overrides,
        });

        async function events() {
            const o = outbox();
            const publish = (
                type: WebhookEvent,
                scope: {
                    sessionType: "issuance" | "presentation";
                    requestId: string | null;
                    credentialConfigurationIds: string[] | null;
                },
            ) =>
                o.publish({
                    tenantId: "tenant-1",
                    webhook: {
                        url: "https://a.example",
                        auth: { type: "none" },
                        events: [type],
                    },
                    session: { id: `s-${type}-${scope.requestId}`, scope },
                    payload: { type, session: "s" },
                });
            await publish(WebhookEvent.PresentationResult, {
                sessionType: "presentation",
                requestId: "pid",
                credentialConfigurationIds: null,
            });
            await publish(WebhookEvent.SessionFetched, {
                sessionType: "presentation",
                requestId: "pid",
                credentialConfigurationIds: null,
            });
            await publish(WebhookEvent.CredentialNotification, {
                sessionType: "issuance",
                requestId: null,
                credentialConfigurationIds: ["pid"],
            });
            await publish(WebhookEvent.PresentationResult, {
                sessionType: "presentation",
                requestId: "other",
                credentialConfigurationIds: null,
            });
            await settle();
            return o;
        }

        const sequences = async (
            o: WebhookOutbox,
            r: WebhookEventReader,
            after = 0,
            limit = 10,
        ) => o.listEvents("tenant-1", r, { after, limit });

        it("lists the events of the session types the reader may read", async () => {
            const o = await events();

            expect(
                (
                    await sequences(o, reader({ types: ["issuance"] }))
                ).events.map((e) => e.sequence),
            ).toEqual([3]);
            await expect(
                o.getEvent(
                    "tenant-1",
                    reader({ types: ["issuance"] }),
                    store.rows[0].id,
                ),
            ).rejects.toThrow("not found");
        });

        it("hides session.fetched from a reader with sessions:read only", async () => {
            const o = await events();

            const page = await sequences(
                o,
                reader({ readOnly: ["presentation"] }),
            );
            expect(page.events.map((e) => e.type)).not.toContain(
                "session.fetched",
            );
        });

        it("applies the configuration limits of the client", async () => {
            const o = await events();
            const limited = reader({
                limits: { presentation: ["other"], issuance: [] },
            });

            expect(
                (await sequences(o, limited)).events.map((e) => e.sequence),
            ).toEqual([4]);
            await expect(
                o.redeliver("tenant-1", store.rows[0].id, limited),
            ).rejects.toThrow("not found");
        });

        it("lists the events of one webhook endpoint", async () => {
            const o = outbox();
            await cancelled(o, "s-1");
            await cancelled(o, "s-2", {
                url: "https://result.example",
                auth: { type: "none" },
            });
            await settle();

            const page = await o.listEvents("tenant-1", everyone, {
                after: 0,
                limit: 10,
                webhookEndpointId: "shop",
            });
            expect(page.events.map((e) => e.sessionId)).toEqual(["s-1"]);
            const failed = await o.listEvents("tenant-1", everyone, {
                after: 0,
                limit: 10,
                status: "failed",
            });
            expect(failed.events).toEqual([]);
        });

        it("moves the cursor past events the reader may not see", async () => {
            const o = await events();
            const limited = reader({
                limits: { presentation: ["other"], issuance: [] },
            });

            const page = await sequences(o, limited, 0, 2);
            expect(page).toMatchObject({ events: [], next: 2, hasMore: true });
            const rest = await sequences(o, limited, page.next, 2);
            expect(rest.events.map((e) => e.sequence)).toEqual([4]);
        });
    });

    it("deletes events after their retention", async () => {
        const o = outbox();
        await cancelled(o, "s-1");
        await settle();
        now = new Date(now.getTime() + 8 * 24 * HOUR);

        await expect(o.deleteExpired()).resolves.toBe(1);
        expect(store.rows).toHaveLength(0);
    });

    it("refuses to act on an endpoint that does not exist", async () => {
        const o = outbox();
        await expect(o.rotateSigningSecret("tenant-1", "nope")).rejects.toThrow(
            "Webhook endpoint nope not found",
        );
        await expect(
            o.resumeEndpoint("tenant-2", "shop", everyone),
        ).rejects.toThrow("not found");
        await expect(
            o.redeliver("tenant-2", "missing", everyone),
        ).rejects.toThrow("Webhook event missing not found");
    });
});
