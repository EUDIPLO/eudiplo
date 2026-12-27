import { join, resolve } from "node:path";
import { decodeJwt } from "jose";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { JwtService } from "../../src/auth/jwt.service.js";
import { Role } from "../../src/auth/roles/role.enum.js";
import type {
    InternalTokenPayload,
    TokenPayload,
} from "../../src/auth/token.decorator.js";
import { SessionStore } from "../../src/session/application/session-store.js";
import { SESSION_EVENTS_ACCESS_CHECK_INTERVAL_MS } from "../../src/session/session-events.service.js";
import {
    MAX_SESSION_STREAMS_PER_CLIENT,
    SessionStreamSlots,
} from "../../src/session/session-stream-slots.js";
import { ResponseType } from "../../src/verifier/oid4vp/dto/presentation-request.dto.js";
import { PresentationConfigCreateDto } from "../../src/verifier/presentations/dto/presentation-config-create.dto.js";
import {
    clientToken,
    type IssuanceTestContext,
    readConfig,
    setupIssuanceTestApp,
} from "../utils.js";

/**
 * The event stream is authorized like `GET /session/{id}`. These tests use
 * tokens from the token endpoint, so a mismatch between the issued token and
 * what the endpoint expects cannot go unnoticed again.
 */
describe("Session events authorization", () => {
    let ctx: IssuanceTestContext;
    let issuanceSession: string;
    let presentationSession: string;
    let verifierToken: string;
    let sessionReaderToken: string;
    let clientsOnlyToken: string;

    /** Opens the stream like a backend would and reads the first event. */
    async function subscribe(
        sessionId: string,
        { token, query = "" }: { token?: string; query?: string },
    ): Promise<{ status: number; contentType?: string; firstEvent?: string }> {
        const abort = new AbortController();
        try {
            const response = await fetch(
                `http://localhost:3000/session/${sessionId}/events${query}`,
                {
                    headers: token ? { Authorization: `Bearer ${token}` } : {},
                    signal: abort.signal,
                },
            );
            const contentType = response.headers.get("content-type") ?? "";
            if (response.status !== 200) {
                return { status: response.status, contentType };
            }
            const reader = response.body!.getReader();
            const decoder = new TextDecoder();
            let firstEvent = "";
            while (!firstEvent.includes("\n\n")) {
                const { value, done } = await reader.read();
                if (done) break;
                firstEvent += decoder.decode(value, { stream: true });
            }
            return { status: response.status, contentType, firstEvent };
        } finally {
            abort.abort();
        }
    }

    beforeAll(async () => {
        ctx = await setupIssuanceTestApp({
            extraRoles: [Role.SessionsRead],
            exceptionFilter: true,
        });
        const server = ctx.app.getHttpServer();

        await request(server)
            .post("/verifier/config")
            .set("Authorization", `Bearer ${ctx.authToken}`)
            .send(
                readConfig<PresentationConfigCreateDto>(
                    join(
                        resolve(__dirname, "../fixtures"),
                        "haip/presentation/pid-no-hook.json",
                    ),
                ),
            )
            .expect(201);

        issuanceSession = (
            await request(server)
                .post("/issuer/offer")
                .set("Authorization", `Bearer ${ctx.authToken}`)
                .send({
                    response_type: "uri",
                    credentialConfigurationIds: ["pid-no-key"],
                    flow: "pre_authorized_code",
                })
                .expect(201)
        ).body.session;
        presentationSession = (
            await request(server)
                .post("/verifier/offer")
                .set("Authorization", `Bearer ${ctx.authToken}`)
                .send({
                    response_type: ResponseType.URI,
                    requestId: "pid-no-hook",
                })
                .expect(201)
        ).body.session;

        verifierToken = await clientToken(
            ctx.app,
            ctx.authToken,
            "events-verifier",
            [Role.PresentationRequest],
        );
        sessionReaderToken = await clientToken(
            ctx.app,
            ctx.authToken,
            "events-session-reader",
            [Role.SessionsRead],
        );
        clientsOnlyToken = await clientToken(
            ctx.app,
            ctx.authToken,
            "events-client-admin",
            [Role.Clients],
        );
    });

    afterAll(async () => {
        await ctx?.app?.close();
    });

    test("streams the current status to an issued token in the Authorization header", async () => {
        const result = await subscribe(issuanceSession, {
            token: ctx.authToken,
        });

        expect(result.status).toBe(200);
        expect(result.contentType).toContain("text/event-stream");
        expect(result.firstEvent).toContain(`"id":"${issuanceSession}"`);
        expect(result.firstEvent).toContain('"status":"active"');
    });

    test("streams a presentation session to a verifier-only client", async () => {
        const result = await subscribe(presentationSession, {
            token: verifierToken,
        });

        expect(result.status).toBe(200);
        expect(result.firstEvent).toContain(`"id":"${presentationSession}"`);
    });

    test("treats an issuance session as missing for a verifier-only client", async () => {
        const outOfScope = await subscribe(issuanceSession, {
            token: verifierToken,
        });
        const unknown = await subscribe(
            "00000000-0000-0000-0000-000000000000",
            {
                token: verifierToken,
            },
        );

        expect(outOfScope.status).toBe(404);
        expect(unknown.status).toBe(404);
        expect(outOfScope.contentType).not.toContain("text/event-stream");
    });

    test("streams sessions of both types to sessions:read once a wallet can no longer use them", async () => {
        const server = ctx.app.getHttpServer();
        const closed = [
            (
                await request(server)
                    .post("/issuer/offer")
                    .set("Authorization", `Bearer ${ctx.authToken}`)
                    .send({
                        response_type: "uri",
                        credentialConfigurationIds: ["pid-no-key"],
                        flow: "pre_authorized_code",
                    })
                    .expect(201)
            ).body.session,
            (
                await request(server)
                    .post("/verifier/offer")
                    .set("Authorization", `Bearer ${ctx.authToken}`)
                    .send({
                        response_type: ResponseType.URI,
                        requestId: "pid-no-hook",
                    })
                    .expect(201)
            ).body.session,
        ];
        for (const session of closed) {
            await request(server)
                .post(`/session/${session}/cancel`)
                .set("Authorization", `Bearer ${ctx.authToken}`)
                .expect(204);
            const result = await subscribe(session, {
                token: sessionReaderToken,
            });

            expect(result.status).toBe(200);
            expect(result.firstEvent).toContain(`"id":"${session}"`);
            expect(result.firstEvent).toContain('"status":"cancelled"');
        }

        // Open sessions look like unknown ones: their ID lets a wallet use them.
        const unknown = await subscribe(
            "00000000-0000-0000-0000-000000000000",
            { token: sessionReaderToken },
        );
        for (const session of [issuanceSession, presentationSession]) {
            const result = await subscribe(session, {
                token: sessionReaderToken,
            });
            expect(result.status).not.toBe(200);
            expect(result.status).toBe(unknown.status);
        }
    });

    test("rejects a token in the query string", async () => {
        const result = await subscribe(issuanceSession, {
            query: `?token=${encodeURIComponent(ctx.authToken)}`,
        });

        expect(result.status).toBe(401);
    });

    test("rejects a client without a session role", async () => {
        const result = await subscribe(issuanceSession, {
            token: clientsOnlyToken,
        });

        expect(result.status).toBe(403);
    });

    test("returns the private response key of an open request to no client", async () => {
        for (const token of [ctx.authToken, verifierToken]) {
            const session = await request(ctx.app.getHttpServer())
                .get(`/session/${presentationSession}`)
                .set("Authorization", `Bearer ${token}`)
                .expect(200);

            expect(session.body.status).toBe("active");
            // Shown to clients that may answer the request, unlike the key.
            expect(session.body.requestUrl).toBeTruthy();
            expect(session.body).not.toHaveProperty(
                "responseEncryptionPrivateJwk",
            );
        }
    });

    /** Opens a stream and leaves it open; `ended` resolves when the backend ends it. */
    async function openStream(sessionId: string, token: string) {
        const abort = new AbortController();
        const response = await fetch(
            `http://localhost:3000/session/${sessionId}/events`,
            {
                headers: { Authorization: `Bearer ${token}` },
                signal: abort.signal,
            },
        );
        return {
            response,
            close: () => abort.abort(),
            ended: response.text().catch(() => undefined),
        };
    }

    /** Takes `count` of the client's slots until the returned controller aborts. */
    function occupySlots(token: string, clientId: string, count: number) {
        const slots = ctx.app.get(SessionStreamSlots, { strict: false });
        const others = new AbortController();
        const { tenant_id } = decodeJwt<InternalTokenPayload>(token);
        for (let i = 0; i < count; i++) {
            slots.take(
                {
                    entity: { id: tenant_id },
                    client: { clientId },
                    subject: clientId,
                } as unknown as TokenPayload,
                others.signal,
            );
        }
        return others;
    }

    test("answers 429 at the limit of open streams and frees the slot of a closed connection", async () => {
        const clientId = "events-many-streams";
        const token = await clientToken(ctx.app, ctx.authToken, clientId, [
            Role.IssuanceOffer,
        ]);
        // All but two of the client's slots.
        const others = occupySlots(
            token,
            clientId,
            MAX_SESSION_STREAMS_PER_CLIENT - 2,
        );
        const first = await openStream(issuanceSession, token);
        const second = await openStream(issuanceSession, token);
        try {
            expect(first.response.status).toBe(200);
            expect(second.response.status).toBe(200);

            const refused = await openStream(issuanceSession, token);
            expect(refused.response.status).toBe(429);
            expect(await refused.ended).toContain(
                "Too many open session event streams",
            );
            // Another client of the tenant is not affected.
            await expect(
                subscribe(issuanceSession, { token: ctx.authToken }),
            ).resolves.toMatchObject({ status: 200 });

            first.close();
            // A refused subscription frees its slot too.
            await vi.waitFor(async () => {
                const unknown = await subscribe(
                    "00000000-0000-0000-0000-000000000000",
                    { token },
                );
                expect(unknown.status).toBe(404);
            }, 5_000);
            await vi.waitFor(async () => {
                const result = await subscribe(issuanceSession, { token });
                expect(result.status).toBe(200);
            }, 5_000);
        } finally {
            first.close();
            second.close();
            others.abort();
        }
    });

    test("ends a stream when its access token expires and frees its slot", async () => {
        const clientId = "events-expiring";
        const longLived = await clientToken(ctx.app, ctx.authToken, clientId, [
            Role.IssuanceOffer,
        ]);
        const {
            iat: _iat,
            exp: _exp,
            ...claims
        } = decodeJwt<InternalTokenPayload>(longLived);
        const token = await ctx.app
            .get(JwtService, { strict: false })
            .generateToken(claims as InternalTokenPayload, {
                // Long enough to open the stream on a slow machine.
                expiresInSeconds: 8,
                subject: claims.sub!,
            });

        // The stream takes the client's last slot.
        const others = occupySlots(
            longLived,
            clientId,
            MAX_SESSION_STREAMS_PER_CLIENT - 1,
        );
        try {
            const stream = await openStream(issuanceSession, token);
            expect(stream.response.status).toBe(200);
            await expect(
                subscribe(issuanceSession, { token: longLived }),
            ).resolves.toMatchObject({ status: 429 });

            const body = await stream.ended;
            expect(body).toContain('"status":"active"');
            expect(body).not.toContain('"status":"completed"');
            await vi.waitFor(async () => {
                const result = await subscribe(issuanceSession, {
                    token: longLived,
                });
                expect(result.status).toBe(200);
            }, 5_000);
        } finally {
            others.abort();
        }
    }, 30_000);

    test("ends the stream of a deleted client at the next access check", async () => {
        const clientId = "events-deleted";
        const token = await clientToken(ctx.app, ctx.authToken, clientId, [
            Role.IssuanceOffer,
        ]);
        // Read when the stream opens and at the end of each access check.
        const reads = vi.spyOn(
            ctx.app.get(SessionStore, { strict: false }),
            "getForReader",
        );
        // The server runs in this process; only intervals are faked.
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        try {
            const stream = await openStream(issuanceSession, token);
            let ended = false;
            void stream.ended.then(() => {
                ended = true;
            });
            await vi.advanceTimersByTimeAsync(
                SESSION_EVENTS_ACCESS_CHECK_INTERVAL_MS,
            );
            await vi.waitFor(
                () =>
                    expect(
                        reads.mock.settledResults.map(({ type }) => type),
                    ).toEqual(["fulfilled", "fulfilled"]),
                5_000,
            );
            // Time for the end of the stream to arrive, if there were one.
            await new Promise((resolve) => setTimeout(resolve, 200));
            expect(ended).toBe(false);

            await request(ctx.app.getHttpServer())
                .delete(`/client/${clientId}`)
                .set("Authorization", `Bearer ${ctx.authToken}`)
                .expect((res) => expect(res.status).toBeLessThan(300));
            await vi.advanceTimersByTimeAsync(
                SESSION_EVENTS_ACCESS_CHECK_INTERVAL_MS,
            );

            expect(await stream.ended).toContain('"status":"active"');
        } finally {
            vi.useRealTimers();
            reads.mockRestore();
        }
    });
});
