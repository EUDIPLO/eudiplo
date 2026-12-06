import { describe, expect, it } from "vitest";
import { namedSecretUses } from "./named-secret-uses.js";

const tenant = { type: "tenant", tenantId: "acme" } as const;
const apiKey = (value: unknown) => ({
    url: "https://crm.example/hook",
    auth: { type: "apiKey", config: { headerName: "x-api-key", value } },
});

describe("namedSecretUses", () => {
    it.each(["WebhookEndpoint", "AttributeProvider"] as const)(
        "finds the API key of a %s that names a secret, sent to its url",
        (kind) => {
            expect(
                namedSecretUses(kind, apiKey({ secretRef: "crm" }), "acme"),
            ).toEqual([
                {
                    path: "/spec/auth/config/value",
                    value: { secretRef: "crm" },
                    use: {
                        scope: tenant,
                        field: `${kind}:auth.config.value`,
                        destination: "https://crm.example/hook",
                    },
                },
            ]);
        },
    );

    it("finds each upstream client secret that names a secret, sent to its issuer", () => {
        const spec = {
            authorizationServers: [
                { type: "built-in", id: "own" },
                {
                    // Only a chained server sends an upstream client secret.
                    type: "external",
                    id: "other",
                    upstream: { clientSecret: { secretRef: "idp" } },
                },
                {
                    type: "chained",
                    id: "literal",
                    upstream: {
                        issuer: "https://a.example",
                        clientSecret: "x",
                    },
                },
                {
                    type: "chained",
                    id: "named",
                    upstream: {
                        issuer: "https://idp.example",
                        clientSecret: { secretRef: "idp" },
                    },
                },
            ],
        };

        expect(namedSecretUses("IssuanceConfig", spec, "acme")).toEqual([
            {
                path: "/spec/authorizationServers/3/upstream/clientSecret",
                value: { secretRef: "idp" },
                use: {
                    scope: tenant,
                    field: "IssuanceConfig:authorizationServers.*.upstream.clientSecret",
                    destination: "https://idp.example",
                },
            },
        ]);
    });

    it("finds nothing for a value written into the field, no API key, and other kinds", () => {
        expect(
            namedSecretUses("WebhookEndpoint", apiKey("literal"), "acme"),
        ).toEqual([]);
        expect(
            namedSecretUses(
                "WebhookEndpoint",
                { url: "https://crm.example", auth: { type: "none" } },
                "acme",
            ),
        ).toEqual([]);
        expect(
            namedSecretUses("Client", { secret: { secretRef: "x" } }, "acme"),
        ).toEqual([]);
        expect(namedSecretUses("IssuanceConfig", null, "acme")).toEqual([]);
    });
});
