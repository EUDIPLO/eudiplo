import { describe, expect, it } from "vitest";
import {
    entriesNaming,
    entriesWithKeys,
    namedSecret,
    redactWebhookAuth,
    storedWebhook,
} from "./webhook-configuration.js";

const entry = (value: string | { secretRef: string }) => ({
    id: "shop",
    tenantId: "acme",
    url: "https://shop.example/hook",
    auth: {
        type: "apiKey" as const,
        config: { headerName: "x-api-key", value },
    },
});

describe("storedWebhook", () => {
    it("carries the ID of a named secret apart from the key, which stays empty", () => {
        const webhook = storedWebhook(
            "WebhookEndpoint",
            entry({ secretRef: "crm" }),
        );

        expect(webhook.storedAs).toEqual({
            kind: "WebhookEndpoint",
            tenantId: "acme",
            id: "shop",
            secretRef: "crm",
        });
        expect(webhook.auth).toEqual({
            type: "apiKey",
            config: { headerName: "x-api-key", value: "" },
        });
    });

    it("keeps a key written as a value and names no secret for it", () => {
        const webhook = storedWebhook("AttributeProvider", entry("literal"));

        expect(webhook.auth).toEqual(entry("literal").auth);
        expect(webhook.storedAs).toEqual({
            kind: "AttributeProvider",
            tenantId: "acme",
            id: "shop",
        });
    });

    it("passes an entry without authentication on", () => {
        expect(
            storedWebhook("WebhookEndpoint", {
                ...entry("x"),
                auth: { type: "none" },
            }).auth,
        ).toEqual({ type: "none" });
    });
});

describe("entriesNaming", () => {
    it.each([
        ["WebhookEndpoint", "webhook endpoint"],
        ["AttributeProvider", "attribute provider"],
    ] as const)("lists the %s entries that name the secret", (kind, noun) => {
        const entries = [
            { id: "shop", auth: entry({ secretRef: "crm" }).auth },
            { id: "other", auth: entry({ secretRef: "erp" }).auth },
            { id: "literal", auth: entry("literal").auth },
            { id: "open", auth: { type: "none" as const } },
        ];

        expect(entriesNaming(kind, entries, "crm")).toEqual([
            { kind, id: "shop", description: `${noun} 'shop'` },
        ]);
        expect(entriesNaming(kind, entries, "nope")).toEqual([]);
    });
});

describe("entriesWithKeys", () => {
    it("lists the API keys written into the field, not the named secrets", () => {
        const entries = [
            { id: "shop", auth: entry({ secretRef: "crm" }).auth },
            { id: "env", auth: entry("${env:EUDIPLO_ACME__SHOP}").auth },
            { id: "open", auth: { type: "none" as const } },
        ];

        expect(entriesWithKeys("AttributeProvider", entries)).toEqual([
            {
                kind: "AttributeProvider",
                id: "env",
                property: "auth",
                description: "attribute provider 'env' (auth.config.value)",
                value: "${env:EUDIPLO_ACME__SHOP}",
            },
        ]);
    });
});

describe("namedSecret and redactWebhookAuth", () => {
    it("reads the ID only from an API key that names a secret", () => {
        expect(namedSecret(entry({ secretRef: "crm" }).auth)).toBe("crm");
        expect(namedSecret(entry("literal").auth)).toBeUndefined();
        expect(namedSecret({ type: "none" })).toBeUndefined();
        expect(namedSecret(undefined)).toBeUndefined();
    });

    it("redacts a value and keeps the ID of a secret", () => {
        expect(redactWebhookAuth(entry("literal").auth)).toEqual(
            entry("[REDACTED]").auth,
        );
        expect(redactWebhookAuth(entry({ secretRef: "crm" }).auth)).toEqual(
            entry({ secretRef: "crm" }).auth,
        );
    });
});
