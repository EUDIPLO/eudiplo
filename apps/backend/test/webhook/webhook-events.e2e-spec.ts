import "reflect-metadata";
import { INestApplication } from "@nestjs/common";
import nock from "nock";
import request from "supertest";
import { App } from "supertest/types";
import { DataSource } from "typeorm";
import {
    afterAll,
    afterEach,
    beforeAll,
    describe,
    expect,
    test,
    vi,
} from "vitest";
import { OtelWebhookDeliveryReporter } from "../../src/webhook/adapters/otel-webhook-delivery-reporter.js";
import { WebhookOutbox } from "../../src/webhook/application/webhook-outbox.js";
import { verifyWebhookSignature } from "../../src/webhook/domain/webhook-signature.js";
import { WebhookEventEntity } from "../../src/webhook/entities/webhook-event.entity.js";
import { setupIssuanceTestApp } from "../utils.js";

const receiver = "http://localhost:8789";

interface Delivery {
    raw: string;
    body: Record<string, any>;
    headers: Record<string, string>;
}

/** A receiver that answers `status` to the next `times` POSTs. */
function receive(deliveries: Delivery[], status: number, times = 1) {
    nock(receiver)
        .post("/events")
        .times(times)
        .reply(async (req: Request) => {
            const raw = await req.text();
            deliveries.push({
                raw,
                body: JSON.parse(raw),
                headers: Object.fromEntries(req.headers),
            });
            return [status, ""];
        });
}

describe("Webhook outbox and event API", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let secret: string;

    const api = () => request(app.getHttpServer());
    const auth = (req: request.Test) =>
        req.trustLocalhost().set("Authorization", `Bearer ${authToken}`);

    beforeAll(async () => {
        // The exception filter of bootstrap.ts maps NotFoundError to 404.
        const ctx = await setupIssuanceTestApp({ exceptionFilter: true });
        app = ctx.app;
        authToken = ctx.authToken;
        await auth(api().post("/issuer/webhook-endpoints"))
            .send({
                id: "outbox-events",
                name: "Outbox events",
                url: `${receiver}/events`,
                auth: { type: "none" },
            })
            .expect(201);
    });

    afterEach(() => {
        nock.cleanAll();
    });

    afterAll(async () => {
        await app?.close();
    });

    async function cancelledOffer() {
        const offer = await auth(api().post("/issuer/offer"))
            .send({
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "pre_authorized_code",
                webhookEndpointId: "outbox-events",
                reference: "order-4711",
            })
            .expect(201);
        const session = offer.body.session as string;
        await auth(api().post(`/session/${session}/cancel`))
            .send({})
            .expect(204);
        return session;
    }

    /** Makes every pending event due now and runs the delivery job once. */
    async function retryNow() {
        await app
            .get(DataSource)
            .getRepository(WebhookEventEntity)
            .update(
                { status: "pending", webhookEndpointId: "outbox-events" },
                { nextAttemptAt: new Date(0) },
            );
        await app.get(WebhookOutbox).deliverDue();
    }

    test("signs deliveries with the generated secret", async () => {
        const generated = await auth(
            api().post(
                "/issuer/webhook-endpoints/outbox-events/signing-secret",
            ),
        ).expect(200);
        secret = generated.body.signingSecret;
        expect(secret).toMatch(/^whsec_/);
        const deliveries: Delivery[] = [];
        receive(deliveries, 200);
        const count = vi.spyOn(
            app.get(OtelWebhookDeliveryReporter)["deliveries"],
            "add",
        );

        const session = await cancelledOffer();

        await vi.waitFor(() => expect(deliveries).toHaveLength(1), {
            timeout: 10_000,
        });
        await vi.waitFor(() =>
            expect(count).toHaveBeenCalledWith(1, {
                tenant_id: "root",
                event_type: "session.cancelled",
                result: "delivered",
            }),
        );
        count.mockRestore();
        const [delivery] = deliveries;
        expect(delivery.body).toEqual({
            event_id: delivery.headers["webhook-id"],
            sequence: expect.any(Number),
            occurredAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
            type: "session.cancelled",
            status: "cancelled",
            session,
            reference: "order-4711",
        });
        const verify = (raw: string) =>
            verifyWebhookSignature({
                secret,
                id: delivery.headers["webhook-id"],
                timestamp: delivery.headers["webhook-timestamp"],
                body: raw,
                signature: delivery.headers["webhook-signature"],
            });
        expect(verify(delivery.raw)).toBe(true);
        expect(verify(delivery.raw.replace("order-4711", "order-0000"))).toBe(
            false,
        );

        const state = await auth(
            api().get("/issuer/webhook-endpoints/outbox-events/delivery"),
        ).expect(200);
        expect(state.body).toMatchObject({
            signed: true,
            pausedAt: null,
            events: { delivered: 1, pending: 0, failed: 0 },
        });
    });

    test("delivers the events of an outage in sequence order once the receiver is back, as the event API lists them", async () => {
        const failures: Delivery[] = [];
        receive(failures, 503);
        const first = await cancelledOffer();
        // The cancellation is stored after the request was answered: wait
        // for it, so that the second one gets the next sequence.
        await vi.waitFor(() => expect(failures).toHaveLength(1), {
            timeout: 10_000,
        });
        const second = await cancelledOffer();
        await vi.waitFor(() => expect(failures).toHaveLength(1), {
            timeout: 10_000,
        });

        // Still down: the second waits behind the first.
        receive(failures, 503);
        await retryNow();
        expect(failures.map((d) => d.body.session)).toEqual([first, first]);

        const deliveries: Delivery[] = [];
        receive(deliveries, 200, 2);
        await retryNow();
        expect(deliveries.map((d) => d.body.session)).toEqual([first, second]);
        // The repeated attempt carries the same event_id.
        expect(deliveries[0].body.event_id).toBe(failures[0].body.event_id);
        const [a, b] = deliveries.map((d) => d.body.sequence);
        expect(b).toBe(a + 1);

        // The event API returns the same events in the same order.
        const page = await auth(
            api().get(`/webhook-events?after=${a - 1}&limit=1`),
        ).expect(200);
        expect(page.body.events).toHaveLength(1);
        expect(page.body.events[0]).toMatchObject({
            event_id: deliveries[0].body.event_id,
            sequence: a,
            type: "session.cancelled",
            session: first,
            reference: "order-4711",
            body: deliveries[0].body,
            delivery: {
                status: "delivered",
                attempts: 3,
                webhookEndpointId: "outbox-events",
            },
        });
        expect(page.body).toMatchObject({ next: a, hasMore: true });
        const next = await auth(
            api().get(`/webhook-events?after=${page.body.next}`),
        ).expect(200);
        expect(next.body.events.map((e: any) => e.body)).toEqual([
            deliveries[1].body,
        ]);
        expect(next.body.hasMore).toBe(false);
    });

    test("sends an event again with the same event_id on request", async () => {
        const first: Delivery[] = [];
        receive(first, 200);
        const session = await cancelledOffer();
        await vi.waitFor(() => expect(first).toHaveLength(1), {
            timeout: 10_000,
        });
        const event = (
            await auth(
                api().get(`/webhook-events/${first[0].body.event_id}`),
            ).expect(200)
        ).body;
        expect(event.session).toBe(session);
        const deliveries: Delivery[] = [];
        receive(deliveries, 200);

        const res = await auth(
            api().post(`/webhook-events/${event.event_id}/redeliver`),
        ).expect(202);

        expect(res.body.delivery.status).toBe("pending");
        await vi.waitFor(() => expect(deliveries).toHaveLength(1), {
            timeout: 10_000,
        });
        expect(deliveries[0].body).toEqual(event.body);
        expect(deliveries[0].headers["webhook-id"]).toBe(event.event_id);
    });

    test("answers 404 for an unknown event or endpoint", async () => {
        await auth(api().get("/webhook-events/nope")).expect(404);
        await auth(api().post("/webhook-events/nope/redeliver")).expect(404);
        await auth(api().post("/issuer/webhook-endpoints/nope/resume")).expect(
            404,
        );
        await auth(
            api().post("/issuer/webhook-endpoints/nope/signing-secret"),
        ).expect(404);
    });

    test("resumes an endpoint", async () => {
        const res = await auth(
            api().post("/issuer/webhook-endpoints/outbox-events/resume"),
        ).expect(200);

        // Not paused; nothing of this endpoint failed.
        expect(res.body).toEqual({
            resumed: false,
            pending: expect.any(Number),
        });
        const state = await auth(
            api().get("/issuer/webhook-endpoints/outbox-events/delivery"),
        ).expect(200);
        expect(state.body).toMatchObject({
            pausedAt: null,
            events: { failed: 0 },
        });
    });

    test("filters by webhook endpoint and delivery status", async () => {
        const deliveries: Delivery[] = [];
        receive(deliveries, 200);
        const session = await cancelledOffer();
        await vi.waitFor(() => expect(deliveries).toHaveLength(1), {
            timeout: 10_000,
        });

        const ofEndpoint = await auth(
            api().get(
                "/webhook-events?webhookEndpointId=outbox-events&status=delivered&limit=500",
            ),
        ).expect(200);
        expect(
            ofEndpoint.body.events.every(
                (e: any) =>
                    e.delivery.webhookEndpointId === "outbox-events" &&
                    e.delivery.status === "delivered",
            ),
        ).toBe(true);
        expect(ofEndpoint.body.events.map((e: any) => e.session)).toContain(
            session,
        );
        const ofOther = await auth(
            api().get("/webhook-events?webhookEndpointId=nope"),
        ).expect(200);
        expect(ofOther.body.events).toEqual([]);
        await auth(api().get("/webhook-events?status=lost")).expect(400);
    });

    test("rejects a cursor that is not a number", async () => {
        await auth(api().get("/webhook-events?after=abc")).expect(400);
    });
});
