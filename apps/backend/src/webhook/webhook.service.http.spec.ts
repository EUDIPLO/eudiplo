import {
    createServer,
    type IncomingMessage,
    type Server,
    type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { HttpService } from "@nestjs/axios";
import axios from "axios";
import {
    afterAll,
    beforeAll,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from "vitest";
import {
    type StubVaultSource,
    stubSecretReferences,
} from "../../test/secrets/secret-test-sources.js";
import { memorySecretStore } from "../../test/secrets/tenant-secret-test-store.js";
import type { SecretReferences } from "../platform/secrets/application/secret-references.js";
import { SecretFieldValues } from "../platform/secrets/tenant-secrets/application/secret-field-values.js";
import { storedWebhook } from "./domain/webhook-configuration.js";
import { OutboundUrlPolicyService } from "./outbound-url-policy.service.js";
import { WebhookService } from "./webhook.service.js";

interface ReceivedRequest {
    server: "main" | "other";
    path: string;
    method: string;
    apiKey?: string | string[];
    headers: Record<string, unknown>;
    body: string;
}

/** Real sockets against local receivers; complements the mocked spec. */

/** The secret reference `${vault:<path>}`, which is no template here. */
const vaultReference = (path: string) => `\${vault:${path}}`;

describe("WebhookService deliveries", () => {
    let main: Server;
    let other: Server;
    let mainUrl: string;
    let otherUrl: string;
    let received: ReceivedRequest[];
    let logger: { setContext: any; debug: any; error: any };
    let service: WebhookService;
    let secrets: SecretReferences;
    let secretStore: ReturnType<typeof memorySecretStore>;
    let vault: StubVaultSource;

    function receiver(name: ReceivedRequest["server"]) {
        return (request: IncomingMessage, response: ServerResponse) => {
            const chunks: Buffer[] = [];
            request.on("data", (chunk: Buffer) => chunks.push(chunk));
            request.on("end", () => {
                const path = request.url ?? "";
                received.push({
                    server: name,
                    path,
                    method: request.method ?? "",
                    apiKey: request.headers["x-api-key"],
                    headers: request.headers,
                    body: Buffer.concat(chunks).toString(),
                });
                const redirect = (status: number, location: string) => {
                    response.writeHead(status, { location });
                    response.end();
                };
                if (path === "/redirect-307") return redirect(307, "/claims");
                if (path === "/redirect-302-then-307") {
                    return redirect(302, "/redirect-307");
                }
                if (path === "/redirect-no-location") {
                    response.writeHead(302);
                    response.end();
                    return;
                }
                if (path === "/redirect-via-other") {
                    return redirect(307, `${otherUrl}/back`);
                }
                if (path === "/back") return redirect(307, `${mainUrl}/claims`);
                if (path === "/slow") {
                    response.writeHead(200, {
                        "content-type": "application/json",
                    });
                    response.write("{");
                    return;
                }
                if (path === "/redirect-302") return redirect(302, "/claims");
                if (path === "/redirect-other-origin") {
                    return redirect(307, `${otherUrl}/claims`);
                }
                // localhost is not on the allowlist of the policy below.
                if (path === "/redirect-blocked") {
                    const { port } = main.address() as AddressInfo;
                    return redirect(307, `http://localhost:${port}/claims`);
                }
                if (path === "/loop") return redirect(307, "/loop");
                if (path === "/error") {
                    response.writeHead(500);
                    response.end();
                    return;
                }
                response.setHeader("content-type", "application/json");
                if (path === "/large") {
                    response.end(
                        JSON.stringify({
                            pid: { blob: "x".repeat(6 * 1024 * 1024) },
                        }),
                    );
                    return;
                }
                response.end(JSON.stringify({ pid: { given_name: "Erika" } }));
            });
        };
    }

    async function listen(server: Server) {
        await new Promise<void>((resolve) =>
            server.listen(0, "127.0.0.1", resolve),
        );
        return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    }

    beforeAll(async () => {
        main = createServer(receiver("main"));
        other = createServer(receiver("other"));
        mainUrl = await listen(main);
        otherUrl = await listen(other);
    });

    afterAll(async () => {
        for (const server of [main, other]) server.closeAllConnections();
        await Promise.all(
            [main, other].map(
                (server) =>
                    new Promise<void>((resolve) =>
                        server.close(() => resolve()),
                    ),
            ),
        );
    });

    beforeEach(() => {
        // tenant-1 may send the operator secret kv/operator/shop#token as a
        // webhook's API key to the main server; its own references reach
        // the field only through a secret of the tenant.
        ({ secrets, vault } = stubSecretReferences({
            tenants: {
                "tenant-1": {
                    bound: [
                        {
                            ref: vaultReference("kv/operator/shop#token"),
                            fields: ["WebhookEndpoint:auth.config.value"],
                            destinations: [mainUrl],
                        },
                    ],
                },
            },
        }));
        secretStore = memorySecretStore();
        received = [];
        logger = { setContext: vi.fn(), debug: vi.fn(), error: vi.fn() };
        const config: Record<string, unknown> = {
            OUTBOUND_URL_ALLOW_HTTP: true,
            OUTBOUND_URL_ALLOW_PRIVATE_NETWORK: true,
            OUTBOUND_URL_ALLOWED_HOSTS: "127.0.0.1",
        };
        service = new WebhookService(
            new HttpService(axios.create()),
            new OutboundUrlPolicyService({
                get: (key: string) => config[key],
            } as never),
            logger as never,
            new SecretFieldValues(secretStore.repo, secrets),
        );
    });

    function webhook(path: string) {
        return {
            url: `${mainUrl}${path}`,
            auth: {
                type: "apiKey" as const,
                config: { headerName: "x-api-key", value: "secret" },
            },
        };
    }

    function claims(path: string) {
        return service.sendClaimsWebhook({
            webhook: webhook(path),
            session: "session-1",
            credentialConfigurationId: "pid",
        });
    }

    async function failure(promise: Promise<unknown>): Promise<Error> {
        return promise.then(
            () => {
                throw new Error("expected the delivery to fail");
            },
            (err: Error) => err,
        );
    }

    describe("API key as a secret reference", () => {
        const reference = vaultReference("kv/operator/shop#token");
        const stored = (path: string) => ({
            ...webhook(path),
            auth: {
                type: "apiKey" as const,
                config: { headerName: "x-api-key", value: reference },
            },
            storedAs: {
                kind: "WebhookEndpoint" as const,
                tenantId: "tenant-1",
            },
        });
        const send = (target: ReturnType<typeof stored>) =>
            service.sendClaimsWebhook({
                webhook: target,
                session: "session-1",
                credentialConfigurationId: "pid",
            });

        it("sends the value of a stored endpoint's reference, only to its origin", async () => {
            vault.values.set("kv/operator/shop#token", "from-vault");

            await send(stored("/redirect-other-origin"));

            expect(received[0]).toMatchObject({
                server: "main",
                apiKey: "from-vault",
            });
            expect(received[1]).toMatchObject({ server: "other" });
            expect(received[1].apiKey).toBeUndefined();
        });

        it("sends the reference of a webhook from a request as written", async () => {
            vault.values.set("kv/operator/shop#token", "from-vault");
            const { storedAs: _, ...inline } = stored("/claims");

            await send(inline as never);

            expect(received[0].apiKey).toBe(reference);
            expect(vault.reads).toBe(0);
        });

        it("fails without naming the reference when the value cannot be read", async () => {
            const err = await failure(send(stored("/claims")));

            expect(err.message).toBe(
                "Error sending claims webhook: the API key of the webhook could not be read",
            );
            expect(received).toEqual([]);
            expect(logger.error).toHaveBeenCalledWith(
                expect.objectContaining({
                    secretError: expect.stringContaining(reference),
                }),
                expect.any(String),
            );
        });

        it("refuses a reference of the tenant's own, which needs a secret of the tenant", async () => {
            vault.values.set("kv/eudiplo/tenant-1/shop#token", "own");
            const target = stored("/claims");
            target.auth.config.value = vaultReference(
                "kv/eudiplo/tenant-1/shop#token",
            );

            await failure(send(target));

            expect(received).toEqual([]);
            expect(vault.reads).toBe(0);
        });

        it("refuses a reference of another tenant", async () => {
            vault.values.set("kv/eudiplo/tenant-2/shop#token", "other");
            const target = stored("/claims");
            target.auth.config.value = vaultReference(
                "kv/eudiplo/tenant-2/shop#token",
            );

            await failure(send(target));

            expect(received).toEqual([]);
            expect(vault.reads).toBe(0);
        });
    });

    describe("API key as a secret of the tenant", () => {
        const WEBHOOK = "WebhookEndpoint:auth.config.value" as const;
        // Built from the stored entry, as every caller of the service does.
        const send = (path: string, secretRef = "shop") =>
            service.sendClaimsWebhook({
                webhook: storedWebhook("WebhookEndpoint", {
                    id: "shop",
                    tenantId: "tenant-1",
                    url: webhook(path).url,
                    auth: {
                        type: "apiKey",
                        config: {
                            headerName: "x-api-key",
                            value: { secretRef },
                        },
                    },
                }),
                session: "session-1",
                credentialConfigurationId: "pid",
            });

        it("sends the stored value of the named secret, only to the webhook's origin", async () => {
            secretStore.put(
                "tenant-1",
                "shop",
                {
                    source: { type: "stored" },
                    uses: [WEBHOOK],
                    allowAnyDestination: true,
                },
                "stored-key",
            );

            await send("/redirect-other-origin");

            expect(received[0]).toMatchObject({
                server: "main",
                apiKey: "stored-key",
            });
            expect(received[1].apiKey).toBeUndefined();
        });

        it("sends nothing when the secret is not meant for the webhook's address", async () => {
            secretStore.put(
                "tenant-1",
                "shop",
                {
                    source: { type: "stored" },
                    uses: [WEBHOOK],
                    destinations: ["https://crm.example"],
                },
                "stored-key",
            );

            const err = await failure(send("/claims"));

            expect(err.message).toBe(
                "Error sending claims webhook: the API key of the webhook could not be read",
            );
            expect(received).toEqual([]);
        });

        it("sends nothing for a secret the tenant does not have", async () => {
            secretStore.put(
                "tenant-2",
                "shop",
                {
                    source: { type: "stored" },
                    uses: [WEBHOOK],
                    allowAnyDestination: true,
                },
                "other-tenant-key",
            );

            await failure(send("/claims"));

            expect(received).toEqual([]);
        });
    });

    it("returns the claims of a receiver that answers directly", async () => {
        await expect(claims("/claims")).resolves.toEqual({
            pid: { given_name: "Erika" },
        });
        expect(received).toMatchObject([
            { path: "/claims", method: "POST", apiKey: "secret" },
        ]);
    });

    it("repeats the POST with body and API key after a 307 on the same origin", async () => {
        await expect(claims("/redirect-307")).resolves.toEqual({
            pid: { given_name: "Erika" },
        });

        expect(received).toHaveLength(2);
        expect(received[1]).toMatchObject({
            server: "main",
            path: "/claims",
            method: "POST",
            apiKey: "secret",
        });
        expect(JSON.parse(received[1].body)).toMatchObject({
            session: "session-1",
            credential_configuration_id: "pid",
        });
    });

    it("continues with a GET without body after a 302", async () => {
        await claims("/redirect-302");

        expect(received[1]).toMatchObject({
            path: "/claims",
            method: "GET",
            body: "",
        });
    });

    it("sends an event body as given, with its webhook headers only to the webhook's origin", async () => {
        const body = '{"event_id":"e-1","type":"session.cancelled"}';
        const headers = {
            "webhook-id": "e-1",
            "webhook-timestamp": "1764583200",
            "webhook-signature": "v1,abc",
        };

        await service.post(webhook("/claims"), body, headers);
        await service.post(webhook("/redirect-other-origin"), body, headers);

        expect(received[0]).toMatchObject({ path: "/claims", body });
        expect(received[0].headers).toMatchObject({
            ...headers,
            "content-type": "application/json",
            "x-api-key": "secret",
        });
        expect(received[2]).toMatchObject({ server: "other", body });
        expect(received[2].headers).not.toHaveProperty("webhook-signature");
        expect(received[2].headers).not.toHaveProperty("x-api-key");
    });

    it("does not send the API key to another origin", async () => {
        await claims("/redirect-other-origin");

        expect(received[1]).toMatchObject({
            server: "other",
            path: "/claims",
            method: "POST",
        });
        expect(received[1].apiKey).toBeUndefined();
    });

    it.each([
        ["claims webhook", () => claims("/redirect-blocked")],
        [
            "event webhook",
            () =>
                service.post(webhook("/redirect-blocked"), "{}", {
                    "webhook-id": "e-1",
                }),
        ],
    ])(
        "does not follow a redirect of the %s to a blocked URL",
        async (_, send) => {
            const error = await failure(send());

            expect(received.map(({ path }) => path)).toEqual([
                "/redirect-blocked",
            ]);
            expect(error.message).toContain(
                "redirected to a URL that the outbound URL policy blocks",
            );
            // The message can reach the wallet; only the log names the target.
            expect(error.message).not.toContain("localhost");
            expect(logger.error).toHaveBeenCalledWith(
                expect.objectContaining({
                    redirectTarget: expect.stringMatching(
                        /^http:\/\/localhost:\d+\/claims$/,
                    ),
                }),
                expect.any(String),
            );
        },
    );

    it("stops after 5 redirects", async () => {
        const error = await failure(claims("/loop"));

        expect(error.message).toContain("redirected more than 5 times");
        expect(received).toHaveLength(6);
    });

    it("keeps a 302 downgrade to GET for later 307 hops", async () => {
        await claims("/redirect-302-then-307");

        expect(received.map(({ method }) => method)).toEqual([
            "POST",
            "GET",
            "GET",
        ]);
    });

    it("sends the API key again when a redirect returns to the webhook's origin", async () => {
        await claims("/redirect-via-other");

        expect(received.map(({ server, apiKey }) => [server, apiKey])).toEqual([
            ["main", "secret"],
            ["other", undefined],
            ["main", "secret"],
        ]);
    });

    it("fails on a redirect without a location", async () => {
        const error = await failure(claims("/redirect-no-location"));

        expect(error.message).toContain(
            "redirect (HTTP 302) without a location",
        );
        expect(received).toHaveLength(1);
    });

    it("ends a delivery whose answer does not finish in time", async () => {
        const timeout = AbortSignal.timeout.bind(AbortSignal);
        const spy = vi
            .spyOn(AbortSignal, "timeout")
            .mockImplementation(() => timeout(200));
        try {
            await expect(claims("/slow")).rejects.toThrow(
                "Error sending claims webhook: the webhook did not answer within 60 seconds",
            );
        } finally {
            spy.mockRestore();
        }
    });

    it("describes a failed status without the receiver's details", async () => {
        await expect(claims("/error")).rejects.toThrow(
            "Error sending claims webhook: the webhook answered with HTTP 500",
        );
        expect(logger.error).toHaveBeenCalledWith(
            expect.objectContaining({
                error: "Request failed with status code 500",
            }),
            "Error sending claims webhook",
        );
        expect(logger.error).toHaveBeenCalledWith(
            expect.not.objectContaining({ redirectTarget: expect.anything() }),
            "Error sending claims webhook",
        );
    });

    // The message reaches the wallet; Node's message names the address.
    it("does not name the address of an unreachable receiver", async () => {
        const closed = createServer();
        const url = await listen(closed);
        await new Promise<void>((resolve) => closed.close(() => resolve()));

        const error = await failure(
            service.sendClaimsWebhook({
                webhook: { url: `${url}/claims`, auth: { type: "none" } },
                session: "session-1",
                credentialConfigurationId: "pid",
            }),
        );

        expect(error.message).toBe(
            "Error sending claims webhook: the webhook could not be reached",
        );
        expect(logger.error).toHaveBeenCalledWith(
            expect.objectContaining({
                error: expect.stringContaining("ECONNREFUSED"),
            }),
            "Error sending claims webhook",
        );
    });

    it("rejects a response larger than 5 MiB", async () => {
        await expect(claims("/large")).rejects.toThrow(
            "Error sending claims webhook: the webhook answer exceeds 5 MiB",
        );
    });
});
