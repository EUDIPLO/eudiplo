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
import { CleanupSessions } from "../../src/session/application/cleanup-sessions.js";
import { Session } from "../../src/session/entities/session.entity.js";
import { ResponseType } from "../../src/verifier/oid4vp/dto/presentation-request.dto.js";
import { SessionStatusWebhookListener } from "../../src/webhook/session-status-webhook.listener.js";
import {
    createPresentationRequest,
    setupPresentationTestApp,
} from "../utils.js";

const receiver = "http://localhost:8788";

/** Collects the bodies POSTed to the path. */
function receive(path: string, base = receiver): unknown[] {
    const bodies: unknown[] = [];
    nock(base)
        .post(path)
        .reply(async (req: Request) => {
            bodies.push(await req.json());
            return [200, ""];
        });
    return bodies;
}

describe("Session status webhook", () => {
    let app: INestApplication<App>;
    let authToken: string;
    /** Settles when the listener handled the latest status change. */
    let handled: ReturnType<typeof vi.spyOn>;

    beforeAll(async () => {
        const ctx = await setupPresentationTestApp();
        app = ctx.app;
        authToken = ctx.authToken;
        handled = vi.spyOn(
            app.get(SessionStatusWebhookListener),
            "handleStatusChanged",
        );
    });

    afterEach(() => {
        nock.cleanAll();
        handled.mockClear();
    });

    afterAll(async () => {
        await app?.close();
    });

    async function presentationRequest(events?: string[]) {
        const res = await createPresentationRequest(app, authToken, {
            response_type: ResponseType.URI,
            requestId: "pid",
            reference: "order-4711",
            webhook: {
                url: `${receiver}/status`,
                auth: { type: "none" },
                ...(events ? { events } : {}),
            },
        });
        expect(res.status).toBe(201);
        const requestUri = new URLSearchParams(res.body.uri).get(
            "request_uri",
        )!;
        return {
            sessionId: res.body.session as string,
            requestPath: new URL(requestUri).pathname,
        };
    }

    async function fetchRequest(path: string) {
        await request(app.getHttpServer())
            .get(path)
            .trustLocalhost()
            .expect(200);
    }

    /** Waits until the listener handled every status change so far. */
    async function listenerDone() {
        await vi.waitFor(() => expect(handled).toHaveBeenCalled(), {
            timeout: 10_000,
        });
        await Promise.all(handled.mock.results.map((result) => result.value));
    }

    test("reports a fetched request to a webhook that lists session.fetched", async () => {
        const { sessionId, requestPath } = await presentationRequest([
            "presentation.result",
            "session.fetched",
        ]);
        const bodies = receive("/status");

        await fetchRequest(requestPath);

        await vi.waitFor(() => expect(bodies).toHaveLength(1), {
            timeout: 10_000,
        });
        expect(bodies[0]).toEqual({
            event_id: expect.any(String),
            sequence: expect.any(Number),
            occurredAt: expect.any(String),
            type: "session.fetched",
            status: "fetched",
            session: sessionId,
            reference: "order-4711",
            updatedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        });
    });

    test("reports a session the cleanup expired to a webhook that lists session.expired", async () => {
        const { sessionId } = await presentationRequest(["session.expired"]);
        await app
            .get(DataSource)
            .getRepository(Session)
            .update({ id: sessionId }, { expiresAt: new Date("2020-01-01") });
        const bodies = receive("/status");

        await app.get(CleanupSessions).execute();

        await vi.waitFor(() => expect(bodies).toHaveLength(1), {
            timeout: 10_000,
        });
        expect(bodies[0]).toMatchObject({
            type: "session.expired",
            status: "expired",
            session: sessionId,
        });
    });

    test("reads the events of the stored webhook endpoint of the presentation configuration", async () => {
        // The pid configuration names the endpoint "notification" (receiver /consume).
        await request(app.getHttpServer())
            .patch("/issuer/webhook-endpoints/notification")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({ events: ["session.fetched"] })
            .expect(200);
        try {
            const res = await createPresentationRequest(app, authToken, {
                response_type: ResponseType.URI,
                requestId: "pid",
            });
            const requestUri = new URLSearchParams(res.body.uri).get(
                "request_uri",
            )!;
            // The fixture endpoint posts to another port than the inline webhooks.
            const bodies = receive("/consume", "http://localhost:8787");

            await fetchRequest(new URL(requestUri).pathname);

            await vi.waitFor(() => expect(bodies).toHaveLength(1), {
                timeout: 10_000,
            });
            expect(bodies[0]).toMatchObject({
                type: "session.fetched",
                session: res.body.session,
            });
        } finally {
            await request(app.getHttpServer())
                .patch("/issuer/webhook-endpoints/notification")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({ events: null })
                .expect(200);
        }
    });

    test("sends neither event to a webhook without events", async () => {
        const { sessionId, requestPath } = await presentationRequest();
        const bodies = receive("/status");

        await fetchRequest(requestPath);
        await listenerDone();
        handled.mockClear();
        await app
            .get(DataSource)
            .getRepository(Session)
            .update({ id: sessionId }, { expiresAt: new Date("2020-01-01") });
        await app.get(CleanupSessions).execute();
        await listenerDone();

        expect(bodies).toEqual([]);
    });
});

describe("Webhook endpoint events over the management API", () => {
    let app: INestApplication<App>;
    let authToken: string;

    beforeAll(async () => {
        const ctx = await setupPresentationTestApp();
        app = ctx.app;
        authToken = ctx.authToken;
    });

    afterAll(async () => {
        await app?.close();
    });

    const call = (method: "post" | "patch" | "get", path: string) =>
        request(app.getHttpServer())
            [method](`/issuer/webhook-endpoints${path}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`);

    test("stores the events, returns them and goes back to the default with null", async () => {
        await call("post", "")
            .send({
                id: "status-events",
                name: "Status events",
                url: "https://status.example/hook",
                auth: { type: "none" },
                events: ["session.fetched", "session.expired"],
            })
            .expect(201);
        expect(
            (await call("get", "/status-events").expect(200)).body.events,
        ).toEqual(["session.fetched", "session.expired"]);

        // A PATCH without events keeps them.
        await call("patch", "/status-events")
            .send({ name: "Renamed" })
            .expect(200);
        expect(
            (await call("get", "/status-events").expect(200)).body.events,
        ).toEqual(["session.fetched", "session.expired"]);

        await call("patch", "/status-events")
            .send({ events: null })
            .expect(200);
        expect(
            (await call("get", "/status-events").expect(200)).body.events,
        ).toBeNull();
    });

    test.each([
        ["no event", []],
        ["an unknown event", ["session.started"]],
        ["an event twice", ["session.fetched", "session.fetched"]],
    ])("refuses %s", async (_, events) => {
        await call("post", "")
            .send({
                id: "refused-events",
                name: "Refused",
                url: "https://refused.example/hook",
                auth: { type: "none" },
                events,
            })
            .expect(400);
    });
});
