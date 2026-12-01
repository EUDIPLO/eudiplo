import { describe, expect, it } from "vitest";
import { CreateWebhookEndpointSchema } from "../issuer/configuration/webhook-endpoint/schemas/webhook-endpoint.schema.js";
import {
    SessionWebhookConfigSchema,
    WebhookConfigSchema,
} from "./webhook.schema.js";

describe("WebhookConfigSchema", () => {
    const apiKey = (headerName: string, value: string) => ({
        url: "https://hooks.example/result",
        auth: { type: "apiKey", config: { headerName, value } },
    });

    it("accepts a webhook with an API key", () => {
        expect(
            WebhookConfigSchema.safeParse(apiKey("x-api-key", "secret"))
                .success,
        ).toBe(true);
    });

    it.each([
        ["an empty URL", { url: "", auth: { type: "none" } }],
        ["an empty header name", apiKey("", "secret")],
        ["an empty API key", apiKey("x-api-key", "")],
        ["no auth", { url: "https://hooks.example/result" }],
        // Only a stored endpoint or provider may have its key resolved.
        [
            "the in-memory marker of a stored webhook",
            {
                ...apiKey("x-api-key", "secret"),
                storedAs: { kind: "WebhookEndpoint", tenantId: "other" },
            },
        ],
    ])("rejects %s", (_, webhook) => {
        expect(WebhookConfigSchema.safeParse(webhook).success).toBe(false);
    });
});

describe("events of a webhook", () => {
    const webhook = {
        url: "https://hooks.example/result",
        auth: { type: "none" },
    };
    const endpoint = { id: "orders", name: "Orders", ...webhook };

    it("accepts events on the webhook of a presentation request and on an endpoint", () => {
        const events = ["presentation.result", "session.fetched"];
        expect(
            SessionWebhookConfigSchema.safeParse({ ...webhook, events })
                .success,
        ).toBe(true);
        expect(
            CreateWebhookEndpointSchema.safeParse({ ...endpoint, events })
                .success,
        ).toBe(true);
    });

    it("accepts null on an endpoint, which means the default events", () => {
        expect(
            CreateWebhookEndpointSchema.safeParse({ ...endpoint, events: null })
                .success,
        ).toBe(true);
    });

    it.each([
        ["no event", []],
        ["an unknown event", ["session.started"]],
        ["an event twice", ["session.fetched", "session.fetched"]],
    ])("rejects %s", (_, events) => {
        expect(
            SessionWebhookConfigSchema.safeParse({ ...webhook, events })
                .success,
        ).toBe(false);
        expect(
            CreateWebhookEndpointSchema.safeParse({ ...endpoint, events })
                .success,
        ).toBe(false);
    });

    it("rejects events on a claims webhook, which always receives its requests", () => {
        expect(
            WebhookConfigSchema.safeParse({
                ...webhook,
                events: ["presentation.result"],
            }).success,
        ).toBe(false);
    });
});
