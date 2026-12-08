import { describe, expect, it } from "vitest";
import { exportedSecretId } from "./secret-ids.js";

const PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/;

describe("exportedSecretId", () => {
    it("names kind, resource and path in the pattern of a secret ID", () => {
        expect(
            exportedSecretId(
                "WebhookEndpoint",
                "CRM Hook",
                "auth.config.value",
                new Set(),
            ),
        ).toBe("webhookendpoint-crm-hook-auth-config-value");
        expect(
            exportedSecretId(
                "IssuanceConfig",
                "issuance",
                "authorizationServers.0.upstream.clientSecret",
                new Set(),
            ),
        ).toBe("issuanceconfig-issuance-authorizationservers-0-upstream-clients");
    });

    it("adds a number for a taken ID and stays within 63 characters", () => {
        const long = "x".repeat(80);
        const first = exportedSecretId("AttributeProvider", long, "auth.config.value", new Set());
        const second = exportedSecretId("AttributeProvider", long, "auth.config.value", new Set([first]));
        expect(first).toMatch(PATTERN);
        expect(second).toMatch(PATTERN);
        expect(second).not.toBe(first);
        expect(second.endsWith("-2")).toBe(true);
        expect(
            exportedSecretId("WebhookEndpoint", "a", "b", new Set(["webhookendpoint-a-b"])),
        ).toBe("webhookendpoint-a-b-2");
    });

    it("starts with a letter or digit whatever the resource ID holds", () => {
        expect(exportedSecretId("", "__${x}", "", new Set())).toMatch(PATTERN);
    });
});
