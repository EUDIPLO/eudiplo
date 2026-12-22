import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    runSessionCancel,
    runSessionDelete,
    runSessionList,
    runSessionLogs,
    runSessionRevoke,
    runSessionShow,
    runSessionWatch,
} from "../src/commands/session/action.js";
import { runCli } from "../src/runtime.js";
import type { CliConfig, CommandContext, ParsedArgs } from "../src/types.js";

const config: CliConfig = {
    defaultInstance: "test",
    instances: { test: { target: "external", url: "https://example.test/" } },
};
const ID = "3f2a0000-0000-4000-8000-000000000001";

type Handler = (url: URL, init: RequestInit) => Response | Promise<Response>;

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
    });

const session = (extra: Record<string, unknown> = {}) => ({
    id: ID,
    status: "completed",
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:01:00.000Z",
    expiresAt: "2026-12-01T11:00:00.000Z",
    requestId: "pid-request",
    reference: "customer-4711",
    walletNonce: "nonce-secret",
    responseCode: "code-secret",
    credentials: [{ claims: { given_name: "Erika" } }],
    outcome: { result: "success", credentials: [{ verified: true }] },
    ...extra,
});

/** A response whose body is the given server-sent events, chunk by chunk. */
function eventStream(chunks: string[]): Response {
    const encoder = new TextEncoder();
    return new Response(
        new ReadableStream({
            start(controller) {
                for (const chunk of chunks)
                    controller.enqueue(encoder.encode(chunk));
                controller.close();
            },
        }),
        { headers: { "content-type": "text/event-stream" } },
    );
}

describe("eudiplo session", () => {
    let stdout: string;
    let stderr: string;
    let context: CommandContext;
    let routes: Record<string, Handler>;
    let answers: string[];

    const args = (
        positionals: string[] = [],
        flags: ParsedArgs["flags"] = {},
    ): ParsedArgs => ({ positionals, flags });
    const calls = () =>
        vi
            .mocked(context.fetch)
            .mock.calls.map(
                ([url, init]) => `${init?.method ?? "GET"} ${String(url)}`,
            );

    beforeEach(() => {
        stdout = "";
        stderr = "";
        answers = [];
        routes = {};
        context = {
            cwd: "/",
            installationMethod: "npm",
            interactive: false,
            env: { EUDIPLO_TOKEN: "test-token" },
            stdout: { write: (text: string) => ((stdout += text), true) },
            stderr: { write: (text: string) => ((stderr += text), true) },
            prompt: async () => answers.shift() ?? "",
            fetch: vi.fn(async (input, init = {}) => {
                const url = new URL(String(input));
                expect(new Headers(init.headers).get("authorization")).toBe(
                    "Bearer test-token",
                );
                const key = `${init.method ?? "GET"} ${url.pathname}`;
                const handler = routes[key];
                if (!handler) return json({ message: "not found" }, 404);
                return handler(url, init);
            }),
        };
    });

    describe("authentication", () => {
        it("requires a token", async () => {
            context.env = {};
            await expect(
                runSessionShow(config, args([ID]), context),
            ).rejects.toThrow("--token or EUDIPLO_TOKEN");
            expect(context.fetch).not.toHaveBeenCalled();
        });

        it("explains a rejected token without echoing the body", async () => {
            routes[`GET /api/session/${ID}`] = () =>
                json({ message: "secret detail" }, 401);
            const error = await runSessionShow(
                config,
                args([ID]),
                context,
            ).catch((e: Error) => e);
            expect(error).toBeInstanceOf(Error);
            expect((error as Error).message).toMatch(/HTTP 401/);
            expect((error as Error).message).not.toMatch(/secret detail/);
        });

        it("names a missing role", async () => {
            routes["GET /api/session"] = () => json({}, 403);
            await expect(
                runSessionList(config, args(), context),
            ).rejects.toThrow("lacks a role for /api/session (HTTP 403)");
        });

        it("reports a session outside the token's tenant as not found", async () => {
            await expect(
                runSessionShow(config, args([ID]), context),
            ).rejects.toThrow(`Session ${ID} was not found`);
        });
    });

    describe("list", () => {
        const page = (number: number, totalPages: number, ids: string[]) => ({
            items: ids.map((id) => ({
                id,
                status: "active",
                createdAt: "2026-12-01T10:00:00.000Z",
                updatedAt: "2026-12-01T10:00:00.000Z",
                requestId: null,
                reference: "customer-4711",
            })),
            total: totalPages * 2,
            page: number,
            pageSize: 2,
            totalPages,
        });

        it("sends filters and the page, and points to the next page", async () => {
            routes["GET /api/session"] = () => json(page(2, 3, ["a", "b"]));
            await runSessionList(
                config,
                args([], {
                    type: "issuance",
                    status: "active,fetched",
                    search: "3f2a",
                    page: "2",
                    "page-size": "2",
                }),
                context,
            );
            const url = new URL(calls()[0].slice(4));
            expect(url.searchParams.get("type")).toBe("issuance");
            expect(url.searchParams.getAll("status")).toEqual([
                "active",
                "fetched",
            ]);
            expect(url.searchParams.get("q")).toBe("3f2a");
            expect(url.searchParams.get("page")).toBe("2");
            expect(url.searchParams.get("pageSize")).toBe("2");
            expect(stdout).toMatch(/^ID\s+TYPE\s+STATUS/);
            expect(stdout).toContain("a   issuance  active");
            expect(stdout).toContain(
                "Page 2 of 3, 6 session(s); next: --page 3",
            );
            expect(stdout).not.toContain("customer-4711");
        });

        it("fetches every page with --all", async () => {
            routes["GET /api/session"] = (url) => {
                const number = Number(url.searchParams.get("page"));
                return json(page(number, 3, [`s${number}`]));
            };
            await runSessionList(
                config,
                args([], { all: true, json: true }),
                context,
            );
            expect(calls()).toHaveLength(3);
            const output = JSON.parse(stdout);
            expect(output.items.map((item: { id: string }) => item.id)).toEqual(
                ["s1", "s2", "s3"],
            );
            expect(output.items[0]).not.toHaveProperty("reference");
        });

        it("keeps the reference with --raw", async () => {
            routes["GET /api/session"] = () => json(page(1, 1, ["a"]));
            await runSessionList(config, args([], { raw: true }), context);
            expect(JSON.parse(stdout).items[0].reference).toBe("customer-4711");
        });

        it("rejects an unknown status before any request", async () => {
            await expect(
                runSessionList(config, args([], { status: "done" }), context),
            ).rejects.toThrow("--status must be one or more of");
            expect(context.fetch).not.toHaveBeenCalled();
        });
    });

    describe("show and logs", () => {
        it("prints the lifecycle and redacts subject data and bearer values", async () => {
            routes[`GET /api/session/${ID}`] = () => json(session());
            await runSessionShow(config, args([ID]), context);
            expect(stdout).toContain("Type:");
            expect(stdout).toMatch(/Status:\s+completed/);
            expect(stdout).toMatch(/Created:\s+2026-12-01T10:00:00.000Z/);
            expect(stdout).toContain("success, 1 of 1 credential(s) verified");
            expect(stdout).toContain(
                "credentials, reference, responseCode, walletNonce (show with --raw)",
            );
            for (const secret of [
                "Erika",
                "nonce-secret",
                "code-secret",
                "customer-4711",
            ])
                expect(stdout).not.toContain(secret);
        });

        it("prints the last refused credential request", async () => {
            routes[`GET /api/session/${ID}`] = () =>
                json(
                    session({
                        requestId: null,
                        status: "active",
                        lastIssuanceError: {
                            credentialConfigurationId: "membership",
                            error: "invalid_credential_request",
                            message: "the webhook answered with HTTP 500",
                            occurredAt: "2026-12-01T10:01:00.000Z",
                        },
                    }),
                );
            await runSessionShow(config, args([ID]), context);
            expect(stdout).toContain(
                "membership: the webhook answered with HTTP 500 (invalid_credential_request, 2026-12-01T10:01:00.000Z)",
            );
        });

        it("prints what a wallet requested without an offer", async () => {
            const requested = session({
                requestId: null,
                credentialConfigurationIds: [],
                requestedConfigurationIds: ["membership"],
            });
            routes[`GET /api/session/${ID}`] = () => json(requested);
            await runSessionShow(config, args([ID]), context);
            expect(stdout).toMatch(/Requested configs\W+membership/);
            stdout = "";
            await runSessionShow(config, args([ID], { json: true }), context);
            expect(JSON.parse(stdout)).toMatchObject({
                requestedConfigurationIds: ["membership"],
            });
            stdout = "";
            routes[`GET /api/session/${ID}`] = () =>
                json(session({ requestId: null }));
            await runSessionShow(config, args([ID]), context);
            expect(stdout).not.toContain("Requested configs");
        });

        it("prints redacted JSON with --json and the response with --raw", async () => {
            routes[`GET /api/session/${ID}`] = () => json(session());
            await runSessionShow(config, args([ID], { json: true }), context);
            const redacted = JSON.parse(stdout);
            expect(redacted).toMatchObject({ id: ID, status: "completed" });
            expect(redacted).not.toHaveProperty("walletNonce");
            expect(redacted.redacted).toContain("credentials");
            stdout = "";
            await runSessionShow(config, args([ID], { raw: true }), context);
            expect(JSON.parse(stdout).walletNonce).toBe("nonce-secret");
        });

        it("strips terminal escape sequences a wallet put into an error", async () => {
            routes[`GET /api/session/${ID}`] = () =>
                json(
                    session({
                        status: "failed",
                        failureCode: "x\u001b]52;c;cHduZWQ=\u0007",
                        errorReason: "Wallet error: \u009b2J",
                    }),
                );
            await runSessionShow(config, args([ID]), context);
            expect(stdout).not.toMatch(
                /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/,
            );
            expect(stdout).toContain("Wallet error: ?2J");
            stdout = "";
            await runSessionShow(config, args([ID], { json: true }), context);
            expect(stdout).not.toMatch(/[\u007f-\u009f]/);
            expect(JSON.parse(stdout).errorReason).toBe(
                "Wallet error: \u009b2J",
            );
        });

        it("prints log entries with timestamps and leaves out their detail", async () => {
            routes[`GET /api/session/${ID}/logs`] = () =>
                json([
                    {
                        id: "l1",
                        sessionId: ID,
                        timestamp: "2026-12-01T10:00:01.000Z",
                        level: "info",
                        stage: "offer",
                        message: "Offer created",
                    },
                    {
                        id: "l2",
                        sessionId: ID,
                        timestamp: "2026-12-01T10:00:02.000Z",
                        level: "error",
                        message: "Proof invalid",
                        detail: { claims: { given_name: "Erika" } },
                    },
                ]);
            await runSessionLogs(config, args([ID]), context);
            expect(stdout).toContain(
                "2026-12-01T10:00:01.000Z  info   offer  Offer created",
            );
            expect(stdout).toContain("1 entry has detail, redacted");
            expect(stdout).not.toContain("Erika");
            stdout = "";
            await runSessionLogs(config, args([ID], { json: true }), context);
            expect(JSON.parse(stdout)[1]).not.toHaveProperty("detail");
        });
    });

    describe("watch", () => {
        it("prints each status from the event stream and ends with the final one", async () => {
            routes[`GET /api/session/${ID}/events`] = () =>
                eventStream([
                    `data: {"id":"${ID}","status":"active","updatedAt":"t1"}\n\n`,
                    `data: {"id":"${ID}","status":"fet`,
                    `ched","updatedAt":"t2"}\n\n: keep-alive\n\n`,
                    `data: {"id":"${ID}","status":"completed","updatedAt":"t3"}\n\n`,
                ]);
            const code = await runSessionWatch(config, args([ID]), context);
            expect(code).toBe(0);
            expect(stdout).toBe("t1  active\nt2  fetched\nt3  completed\n");
            expect(calls()).toEqual([
                `GET https://example.test/api/session/${ID}/events`,
            ]);
        });

        it("exits 1 for a session that failed and prints JSON lines", async () => {
            routes[`GET /api/session/${ID}/events`] = () =>
                eventStream([
                    `data: {"id":"${ID}","status":"failed","updatedAt":"t1"}\n\n`,
                ]);
            const code = await runSessionWatch(
                config,
                args([ID], { json: true }),
                context,
            );
            expect(code).toBe(1);
            expect(JSON.parse(stdout)).toEqual({
                id: ID,
                status: "failed",
                updatedAt: "t1",
            });
        });

        it("says so and polls when the stream is not available", async () => {
            routes[`GET /api/session/${ID}/events`] = () =>
                json({ message: "Cannot GET" }, 404);
            const statuses = ["active", "active", "completed"];
            routes[`GET /api/session/${ID}`] = () =>
                json(session({ status: statuses.shift(), updatedAt: "t" }));
            const code = await runSessionWatch(
                config,
                args([ID], { interval: "0.001" }),
                context,
            );
            expect(code).toBe(0);
            expect(stderr).toContain("The event stream is not available");
            expect(stderr).toContain("polling the session every 0.001s");
            expect(stdout).toBe("t  active\nt  completed\n");
        });

        it("polls when the stream ends before a final status", async () => {
            routes[`GET /api/session/${ID}/events`] = () =>
                eventStream([`data: {"id":"${ID}","status":"active"}\n\n`]);
            routes[`GET /api/session/${ID}`] = () =>
                json(session({ status: "expired" }));
            const code = await runSessionWatch(
                config,
                args([ID], { interval: "0.001" }),
                context,
            );
            expect(code).toBe(1);
            expect(stderr).toContain("ended before a final status");
            expect(stdout).toContain("expired");
        });

        it("does not poll when the token is rejected", async () => {
            routes[`GET /api/session/${ID}/events`] = () => json({}, 401);
            await expect(
                runSessionWatch(config, args([ID]), context),
            ).rejects.toThrow("HTTP 401");
            expect(calls()).toHaveLength(1);
        });

        it("stops cleanly when interrupted", async () => {
            const controller = new AbortController();
            routes[`GET /api/session/${ID}`] = () => {
                queueMicrotask(() => controller.abort());
                return json(session({ status: "active" }));
            };
            const code = await runSessionWatch(
                config,
                args([ID], { poll: true }),
                context,
                controller.signal,
            );
            expect(code).toBe(130);
        });
    });

    describe("revoke", () => {
        let statuses: number[];

        beforeEach(() => {
            statuses = [0, 2];
            routes[`GET /api/session/${ID}/credential-status`] = () =>
                json(
                    statuses.map((status, index) => ({
                        credentialConfigurationId: index ? "mdl" : "pid",
                        statusListId: "list-1",
                        index,
                        status,
                        bits: 2,
                        comment: "internal",
                        changedBy: { type: "client", id: "ops" },
                    })),
                );
            routes["POST /api/session/revoke"] = () => {
                statuses = statuses.map(() => 1);
                return new Response(null, { status: 204 });
            };
        });

        it("requires --yes without a terminal", async () => {
            await expect(
                runSessionRevoke(config, args([ID]), context),
            ).rejects.toThrow("session revoke requires --yes");
            expect(calls()).not.toContain(
                "POST https://example.test/api/session/revoke",
            );
        });

        it("asks, revokes through the supported endpoint and prints the final status", async () => {
            context.interactive = true;
            answers = ["y"];
            const code = await runSessionRevoke(
                config,
                args([ID], { reason: "fraud" }),
                context,
            );
            expect(code).toBe(0);
            const post = vi
                .mocked(context.fetch)
                .mock.calls.find(([, init]) => init?.method === "POST");
            expect(JSON.parse(String(post?.[1]?.body))).toEqual({
                sessionId: ID,
                status: 1,
                reason: "fraud",
            });
            expect(stdout).toMatch(/pid\s+list-1\s+0\s+revoked/);
            expect(stdout).toMatch(/mdl\s+list-1\s+1\s+revoked/);
        });

        it("changes nothing when the question is declined", async () => {
            context.interactive = true;
            answers = ["n"];
            const code = await runSessionRevoke(config, args([ID]), context);
            expect(code).toBe(0);
            expect(stdout).toBe("Nothing was changed.\n");
            expect(calls().some((call) => call.startsWith("POST"))).toBe(false);
        });

        it("limits the change to one credential configuration and leaves out audit fields in JSON", async () => {
            await runSessionRevoke(
                config,
                args([ID], {
                    yes: true,
                    json: true,
                    "credential-config": "pid",
                }),
                context,
            );
            const post = vi
                .mocked(context.fetch)
                .mock.calls.find(([, init]) => init?.method === "POST");
            expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({
                credentialConfigurationId: "pid",
            });
            const output = JSON.parse(stdout);
            expect(output.credentials).toHaveLength(1);
            expect(output.credentials[0]).not.toHaveProperty("comment");
            expect(output.credentials[0]).not.toHaveProperty("changedBy");
        });

        it("refuses a session without status entries", async () => {
            statuses = [];
            await expect(
                runSessionRevoke(config, args([ID], { yes: true }), context),
            ).rejects.toThrow("nothing to revoke");
        });

        it("passes on the backend's reason for a conflict", async () => {
            routes["POST /api/session/revoke"] = () =>
                json(
                    { message: "outside the client's limits", error: "x" },
                    409,
                );
            await expect(
                runSessionRevoke(config, args([ID], { yes: true }), context),
            ).rejects.toThrow("HTTP 409: outside the client's limits");
        });
    });

    describe("delete and cancel", () => {
        beforeEach(() => {
            routes[`GET /api/session/${ID}`] = () =>
                json(session({ status: "active" }));
            routes[`DELETE /api/session/${ID}`] = () =>
                new Response(null, { status: 204 });
        });

        it("requires --yes without a terminal", async () => {
            await expect(
                runSessionDelete(config, args([ID]), context),
            ).rejects.toThrow("session delete requires --yes");
            expect(calls().some((call) => call.startsWith("DELETE"))).toBe(
                false,
            );
        });

        it("asks with a question that tells deleting apart from revoking", async () => {
            context.interactive = true;
            let question = "";
            context.prompt = async (text) => ((question = text), "yes");
            await runSessionDelete(config, args([ID]), context);
            expect(question).toContain("cannot be undone");
            expect(question).toContain(
                "Credentials issued in it are not revoked",
            );
            expect(calls()).toContain(
                `DELETE https://example.test/api/session/${ID}`,
            );
            expect(stdout).toBe(`Deleted session ${ID}.\n`);
        });

        it("does not ask for a session the token cannot see", async () => {
            delete routes[`GET /api/session/${ID}`];
            await expect(
                runSessionDelete(config, args([ID], { yes: true }), context),
            ).rejects.toThrow("was not found");
            expect(calls().some((call) => call.startsWith("DELETE"))).toBe(
                false,
            );
        });

        it("refuses a protected session before deleting", async () => {
            routes[`GET /api/session/${ID}`] = () =>
                json(session({ deletionProtection: ["legal_hold"] }));
            await expect(
                runSessionDelete(config, args([ID], { yes: true }), context),
            ).rejects.toThrow("cannot be deleted: legal_hold");
        });

        it("cancels a pending session and reports its new status", async () => {
            let status = "active";
            routes[`GET /api/session/${ID}`] = () => json(session({ status }));
            routes[`POST /api/session/${ID}/cancel`] = (_url, init) => {
                expect(JSON.parse(String(init.body))).toEqual({
                    reason: "wrong recipient",
                });
                status = "cancelled";
                return new Response(null, { status: 204 });
            };
            await runSessionCancel(
                config,
                args([ID], { yes: true, reason: "wrong recipient" }),
                context,
            );
            expect(stdout).toBe(`Session ${ID} is now cancelled.\n`);
        });

        it("refuses to cancel a finished session", async () => {
            routes[`GET /api/session/${ID}`] = () => json(session());
            await expect(
                runSessionCancel(config, args([ID], { yes: true }), context),
            ).rejects.toThrow("already completed");
        });
    });
    describe("more list cases", () => {
        const empty = {
            items: [],
            total: 0,
            page: 1,
            pageSize: 25,
            totalPages: 0,
        };

        it("maps every filter to its backend query name", async () => {
            routes["GET /api/session"] = () => json(empty);
            await runSessionList(
                config,
                args([], {
                    "credential-config": "pid",
                    "presentation-config": "age",
                    "failure-code": "invalid_proof",
                    "created-from": "2026-12-01T00:00:00Z",
                    "created-to": "2026-12-02T00:00:00Z",
                }),
                context,
            );
            const url = new URL(calls()[0].slice(4));
            expect(Object.fromEntries(url.searchParams)).toMatchObject({
                credentialConfigurationId: "pid",
                requestId: "age",
                failureCode: "invalid_proof",
                createdFrom: "2026-12-01T00:00:00Z",
                createdTo: "2026-12-02T00:00:00Z",
            });
            expect(stdout).toBe("No sessions match.\n");
        });

        it.each([
            [
                { "page-size": "101" },
                "--page-size must be a whole number from 1 to 100",
            ],
            [{ page: "0" }, "--page must be a whole number"],
            [{ page: "1.5" }, "--page must be a whole number"],
            [{ type: "foo" }, "--type must be issuance or presentation"],
            [{ all: true, page: "2" }, "--all fetches every page"],
        ])("rejects %o before any request", async (flags, message) => {
            await expect(
                runSessionList(config, args([], flags), context),
            ).rejects.toThrow(message);
            expect(context.fetch).not.toHaveBeenCalled();
        });

        it("prints the total after --all", async () => {
            routes["GET /api/session"] = () =>
                json({
                    items: [{ id: "a", status: "active", requestId: "age" }],
                    total: 1,
                    page: 1,
                    pageSize: 100,
                    totalPages: 1,
                });
            await runSessionList(config, args([], { all: true }), context);
            expect(stdout).toContain("a   presentation  active");
            expect(stdout).toContain("1 session(s)\n");
            expect(
                new URL(calls()[0].slice(4)).searchParams.get("pageSize"),
            ).toBe("100");
        });
    });

    describe("more logs cases", () => {
        it("names a missing session and an empty log, and keeps detail with --raw", async () => {
            await expect(
                runSessionLogs(config, args([ID]), context),
            ).rejects.toThrow("was not found");
            routes[`GET /api/session/${ID}/logs`] = () => json([]);
            await runSessionLogs(config, args([ID]), context);
            expect(stdout).toBe(`Session ${ID} has no log entries.\n`);
            stdout = "";
            routes[`GET /api/session/${ID}/logs`] = () =>
                json([{ id: "l", message: "m", detail: { a: 1 } }]);
            await runSessionLogs(config, args([ID], { raw: true }), context);
            expect(JSON.parse(stdout)[0].detail).toEqual({ a: 1 });
        });
    });

    describe("more watch cases", () => {
        it("does not poll when the token lacks a role", async () => {
            routes[`GET /api/session/${ID}/events`] = () => json({}, 403);
            await expect(
                runSessionWatch(config, args([ID]), context),
            ).rejects.toThrow("HTTP 403");
            expect(calls()).toHaveLength(1);
        });

        it("polls when the answer is not an event stream", async () => {
            routes[`GET /api/session/${ID}/events`] = () =>
                json({ status: "x" });
            routes[`GET /api/session/${ID}`] = () => json(session());
            const code = await runSessionWatch(
                config,
                args([ID], { interval: "0.001" }),
                context,
            );
            expect(code).toBe(0);
            expect(stderr).toContain("did not answer with an event stream");
        });

        it("polls when the stream breaks off", async () => {
            routes[`GET /api/session/${ID}/events`] = () =>
                new Response(
                    new ReadableStream({
                        start(controller) {
                            controller.enqueue(
                                new TextEncoder().encode(
                                    `data: {"id":"${ID}","status":"active"}\n\n`,
                                ),
                            );
                            controller.error(new Error("reset"));
                        },
                    }),
                    { headers: { "content-type": "text/event-stream" } },
                );
            routes[`GET /api/session/${ID}`] = () => json(session());
            const code = await runSessionWatch(
                config,
                args([ID], { interval: "0.001" }),
                context,
            );
            expect(code).toBe(0);
            expect(stderr).toContain("The event stream broke off (reset)");
            expect(stdout).toContain("completed");
        });

        it("stops with 130 when interrupted while reading the stream", async () => {
            const controller = new AbortController();
            routes[`GET /api/session/${ID}/events`] = (_url, init) =>
                new Response(
                    new ReadableStream({
                        start(stream) {
                            stream.enqueue(
                                new TextEncoder().encode(
                                    `data: {"id":"${ID}","status":"active"}\n\n`,
                                ),
                            );
                            init.signal?.addEventListener("abort", () =>
                                stream.error(init.signal?.reason),
                            );
                            queueMicrotask(() => controller.abort());
                        },
                    }),
                    { headers: { "content-type": "text/event-stream" } },
                );
            const code = await runSessionWatch(
                config,
                args([ID]),
                context,
                controller.signal,
            );
            expect(code).toBe(130);
            expect(calls()).toHaveLength(1);
        });

        it("reports a session deleted while it is watched", async () => {
            routes[`GET /api/session/${ID}/events`] = () =>
                eventStream([`data: {"id":"${ID}","status":"active"}\n\n`]);
            await expect(
                runSessionWatch(
                    config,
                    args([ID], { interval: "0.001" }),
                    context,
                ),
            ).rejects.toThrow("was not found");
        });
    });

    describe("more revoke cases", () => {
        let statuses: number[];

        beforeEach(() => {
            statuses = [1, 1];
            routes[`GET /api/session/${ID}/credential-status`] = () =>
                json(
                    statuses.map((status, index) => ({
                        credentialConfigurationId: "pid",
                        statusListId: "list-1",
                        index,
                        status,
                    })),
                );
            routes["POST /api/session/revoke"] = () => {
                statuses = [1, 2];
                return new Response(null, { status: 204 });
            };
        });

        it("changes nothing and asks nothing when every credential is revoked", async () => {
            const code = await runSessionRevoke(config, args([ID]), context);
            expect(code).toBe(0);
            expect(stderr).toContain("All 2 credential(s) are already revoked");
            expect(calls().some((call) => call.startsWith("POST"))).toBe(false);
        });

        it("exits 1 when a credential is still not revoked afterwards", async () => {
            statuses = [0, 2];
            const code = await runSessionRevoke(
                config,
                args([ID], { yes: true }),
                context,
            );
            expect(code).toBe(1);
            expect(stdout).toMatch(/pid\s+list-1\s+1\s+suspended/);
        });
    });

    describe("more cancel cases", () => {
        beforeEach(() => {
            routes[`GET /api/session/${ID}`] = () =>
                json(session({ status: "active" }));
        });

        it("sends nothing when declined", async () => {
            context.interactive = true;
            answers = ["n"];
            expect(await runSessionCancel(config, args([ID]), context)).toBe(0);
            expect(stdout).toBe("Nothing was changed.\n");
            expect(calls().some((call) => call.startsWith("POST"))).toBe(false);
        });

        it("passes on the backend's reason when a wallet was faster", async () => {
            routes[`POST /api/session/${ID}/cancel`] = () =>
                json({ message: "already redeemed" }, 409);
            await expect(
                runSessionCancel(config, args([ID], { yes: true }), context),
            ).rejects.toThrow("HTTP 409: already redeemed");
        });

        it("refuses a session a wallet already used", async () => {
            routes[`GET /api/session/${ID}`] = () =>
                json(session({ status: "fetched", consumed: true }));
            await expect(
                runSessionCancel(config, args([ID], { yes: true }), context),
            ).rejects.toThrow("A wallet already used session");
        });
    });

    describe("API errors", () => {
        it("joins a list of validation messages", async () => {
            routes["GET /api/session"] = () =>
                json({ message: ["createdFrom bad", "createdTo bad"] }, 400);
            await expect(
                runSessionList(config, args(), context),
            ).rejects.toThrow("HTTP 400: createdFrom bad; createdTo bad");
        });

        it("does not pass on a body that is not JSON", async () => {
            routes["GET /api/session"] = () =>
                new Response("<html>proxy secret</html>", { status: 409 });
            const error = await runSessionList(config, args(), context).catch(
                (e: Error) => e,
            );
            expect((error as Error).message).toBe(
                "/api/session returned HTTP 409",
            );
        });

        it("says when the instance cannot be reached", async () => {
            vi.mocked(context.fetch).mockRejectedValueOnce(
                new TypeError("fetch failed"),
            );
            await expect(
                runSessionList(config, args(), context),
            ).rejects.toThrow("/api/session could not be reached");
        });
    });

    describe("remaining cases", () => {
        it.each(["0", "abc", "3601"])(
            "rejects --interval %s before any request",
            async (interval) => {
                await expect(
                    runSessionWatch(config, args([ID], { interval }), context),
                ).rejects.toThrow("--interval must be a number of seconds");
                expect(context.fetch).not.toHaveBeenCalled();
            },
        );

        it("rejects a blank session ID before any request", async () => {
            await expect(
                runSessionShow(config, args(["  "]), context),
            ).rejects.toThrow("A session ID is required.");
            expect(context.fetch).not.toHaveBeenCalled();
        });

        it("redacts the session printed by cancel --json", async () => {
            let status = "active";
            routes[`GET /api/session/${ID}`] = () => json(session({ status }));
            routes[`POST /api/session/${ID}/cancel`] = () => {
                status = "cancelled";
                return new Response(null, { status: 204 });
            };
            await runSessionCancel(
                config,
                args([ID], { yes: true, json: true }),
                context,
            );
            const output = JSON.parse(stdout);
            expect(output.status).toBe("cancelled");
            expect(output).not.toHaveProperty("walletNonce");
            expect(output.redacted).toContain("walletNonce");
        });

        it("prints the deleted ID with delete --json", async () => {
            routes[`GET /api/session/${ID}`] = () => json(session());
            routes[`DELETE /api/session/${ID}`] = () =>
                new Response(null, { status: 204 });
            await runSessionDelete(
                config,
                args([ID], { yes: true, json: true }),
                context,
            );
            expect(JSON.parse(stdout)).toEqual({ id: ID, deleted: true });
        });

        it("names a missing session on revoke and sends nothing", async () => {
            await expect(
                runSessionRevoke(config, args([ID], { yes: true }), context),
            ).rejects.toThrow("was not found");
            expect(calls().some((call) => call.startsWith("POST"))).toBe(false);
        });
    });

    describe("misbehaving instance", () => {
        it("stops --all when the server does not answer the page asked for", async () => {
            routes["GET /api/session"] = () =>
                json({
                    items: [],
                    total: 4,
                    page: 1,
                    pageSize: 100,
                    totalPages: 2,
                });
            await expect(
                runSessionList(config, args([], { all: true }), context),
            ).rejects.toThrow("answered page 1 for page 2");
            expect(calls()).toHaveLength(2);
        });

        it("polls instead of buffering an endless event", async () => {
            routes[`GET /api/session/${ID}/events`] = () =>
                eventStream([`data: ${"x".repeat(70_000)}`]);
            routes[`GET /api/session/${ID}`] = () => json(session());
            const code = await runSessionWatch(
                config,
                args([ID], { interval: "0.001" }),
                context,
            );
            expect(code).toBe(0);
            expect(stderr).toContain("an event that is too long");
        });

        it("strips control characters from a backend error message", async () => {
            routes["GET /api/session"] = () =>
                json({ message: "bad \u001b[2J input" }, 400);
            await expect(
                runSessionList(config, args(), context),
            ).rejects.toThrow("HTTP 400: bad ?[2J input");
        });
    });

    describe("command wiring", () => {
        it("passes the ID and kebab-case options through the CLI", async () => {
            const home = await mkdtemp(join(tmpdir(), "eudiplo-session-"));
            const configPath = join(home, "config.json");
            await writeFile(configPath, JSON.stringify(config));
            context.env = { EUDIPLO_CLI_CONFIG: configPath };
            routes[`GET /api/session/${ID}`] = () => json(session());
            routes["GET /api/session"] = () =>
                json({
                    items: [],
                    total: 0,
                    page: 1,
                    pageSize: 2,
                    totalPages: 0,
                });
            expect(
                await runCli(
                    ["session", "show", ID, "--token", "test-token"],
                    context,
                ),
            ).toBe(0);
            expect(
                await runCli(
                    [
                        "sessions",
                        "list",
                        "--page-size",
                        "2",
                        "--token",
                        "test-token",
                    ],
                    context,
                ),
            ).toBe(0);
            expect(calls()).toEqual([
                `GET https://example.test/api/session/${ID}`,
                "GET https://example.test/api/session?page=1&pageSize=2",
            ]);
            await rm(home, { recursive: true, force: true });
        });
    });
});
