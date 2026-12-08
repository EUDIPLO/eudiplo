import { describe, expect, it } from "vitest";
import { OutboundSecretExport } from "./outbound-secret-export.js";

describe("OutboundSecretExport", () => {
    it("names the outbound fields by their pattern, and no other field", () => {
        expect(
            OutboundSecretExport.field("WebhookEndpoint", [
                "auth",
                "config",
                "value",
            ]),
        ).toBe("WebhookEndpoint:auth.config.value");
        expect(
            OutboundSecretExport.field("IssuanceConfig", [
                "authorizationServers",
                "2",
                "upstream",
                "clientSecret",
            ]),
        ).toBe("IssuanceConfig:authorizationServers.*.upstream.clientSecret");
        expect(
            OutboundSecretExport.field("Tenant", [
                "statusListPublication",
                "secretAccessKey",
            ]),
        ).toBe("Tenant:statusListPublication.secretAccessKey");
        expect(
            OutboundSecretExport.field("Client", ["secret"]),
        ).toBeUndefined();
        expect(
            OutboundSecretExport.field("KmsConfig", [
                "providers",
                "0",
                "clientSecret",
            ]),
        ).toBeUndefined();
    });

    it("reads where each outbound field sends its value", () => {
        expect(
            OutboundSecretExport.destinations("IssuanceConfig", {
                authorizationServers: [
                    {
                        type: "chained",
                        upstream: {
                            issuer: "https://idp.example/realm",
                            clientSecret: "x",
                        },
                    },
                ],
            }),
        ).toEqual(
            new Map([
                [
                    "authorizationServers.0.upstream.clientSecret",
                    "https://idp.example/realm",
                ],
            ]),
        );
    });

    it("writes a stored secret for the field, kept to the field and its origin", () => {
        const exported = new OutboundSecretExport("acme", [
            "webhookendpoint-crm-auth-config-value",
        ]);

        const id = exported.add(
            "WebhookEndpoint",
            "crm",
            ["auth", "config", "value"],
            "WebhookEndpoint:auth.config.value",
            "https://crm.example/hooks/eudiplo",
        );

        // The tenant has a secret with the first ID already.
        expect(id).toBe("webhookendpoint-crm-auth-config-value-2");
        expect(exported.secrets).toEqual([
            {
                id,
                spec: {
                    id,
                    description: "auth.config.value of WebhookEndpoint 'crm'",
                    uses: ["WebhookEndpoint:auth.config.value"],
                    destinations: ["https://crm.example"],
                    source: {
                        type: "stored",
                        value: "${env:EUDIPLO_ACME__WEBHOOKENDPOINT_CRM_AUTH_CONFIG_VALUE}",
                    },
                },
                requirement: expect.objectContaining({
                    code: "SECRET_REQUIRED",
                    resource: { kind: "Secret", id },
                    path: "/spec/source/value",
                    placeholder:
                        "EUDIPLO_ACME__WEBHOOKENDPOINT_CRM_AUTH_CONFIG_VALUE",
                    reference:
                        "${env:EUDIPLO_ACME__WEBHOOKENDPOINT_CRM_AUTH_CONFIG_VALUE}",
                }),
            },
        ]);
    });

    it("allows any destination when the resource names none, and escapes the resource's ID", () => {
        const exported = new OutboundSecretExport("acme", []);

        exported.add(
            "Tenant",
            "${x}",
            ["statusListPublication", "secretAccessKey"],
            "Tenant:statusListPublication.secretAccessKey",
            undefined,
        );

        const [secret] = exported.secrets;
        expect(secret.spec.allowAnyDestination).toBe(true);
        expect(secret.spec.destinations).toBeUndefined();
        expect(secret.spec.description).toBe(
            "statusListPublication.secretAccessKey of Tenant '$${x}'",
        );
    });

    it("gives two fields that map to one ID different secrets", () => {
        const exported = new OutboundSecretExport("acme", []);
        const field = "AttributeProvider:auth.config.value";
        const path = ["auth", "config", "value"];

        const first = exported.add(
            "AttributeProvider",
            "a.b",
            path,
            field,
            "https://a.example",
        );
        const second = exported.add(
            "AttributeProvider",
            "a-b",
            path,
            field,
            "https://b.example",
        );

        expect(first).not.toBe(second);
    });
});
