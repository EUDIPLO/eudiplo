import { describe, expect, it } from "vitest";
import {
    exportedSecretPrefix,
    exportedSecretVariable,
    TEMPLATE_PATTERN,
    templateAllowed,
    tenantVariableRefusal,
} from "./tenant-placeholders.js";

describe("exported secret names", () => {
    it("prefixes a tenant's variables with its ID and two underscores", () => {
        expect(exportedSecretPrefix("acme")).toBe("ACME__");
        expect(exportedSecretPrefix("acme-shop")).toBe("ACME_SHOP__");
    });

    it("keeps one tenant's prefix out of another's", () => {
        // acme's grant ACME__* does not cover acme-shop's variables.
        expect(
            `${exportedSecretPrefix("acme-shop")}X`.startsWith(
                exportedSecretPrefix("acme"),
            ),
        ).toBe(false);
    });

    it("gives IDs that differ only in - and _ the same prefix, which the policy refuses as overlapping", () => {
        expect(exportedSecretPrefix("a-b")).toBe(exportedSecretPrefix("a_b"));
        expect(exportedSecretPrefix("Acme")).toBe(exportedSecretPrefix("acme"));
    });

    it("names the secret of a resource after its kind, ID and path", () => {
        expect(
            exportedSecretVariable(
                "acme",
                "WebhookEndpoint",
                "crm",
                "auth.config.value",
            ),
        ).toBe("ACME__WEBHOOKENDPOINT_CRM_AUTH_CONFIG_VALUE");
        expect(
            exportedSecretVariable("acme-shop", "Client", "shop-backend", "secret"),
        ).toBe("ACME_SHOP__CLIENT_SHOP_BACKEND_SECRET");
    });
});

describe("templates.tenant", () => {
    it("accepts names and prefixes, and refuses other text", () => {
        for (const entry of ["SHOP_URL", "SHOP_*", "*"])
            expect(TEMPLATE_PATTERN.test(entry)).toBe(true);
        for (const entry of ["shop-url", "SHOP*X", ""])
            expect(TEMPLATE_PATTERN.test(entry)).toBe(false);
    });

    it("covers a cloud credential only by its exact name", () => {
        expect(templateAllowed("SHOP_URL", ["SHOP_*"])).toBe(true);
        expect(templateAllowed("AWS_SESSION_TOKEN", ["AWS_*"])).toBe(false);
        expect(templateAllowed("AWS_SESSION_TOKEN", ["*"])).toBe(false);
        expect(
            templateAllowed("AWS_SESSION_TOKEN", ["AWS_SESSION_TOKEN"]),
        ).toBe(true);
    });

    it("names both ways out in a refusal", () => {
        expect(tenantVariableRefusal("SHOP_URL")).toContain("${env:SHOP_URL}");
        expect(tenantVariableRefusal("SHOP_URL")).toContain(
            "list SHOP_URL in templates.tenant",
        );
        expect(tenantVariableRefusal("AZURE_PASSWORD")).toContain(
            "list AZURE_PASSWORD by its exact name",
        );
    });
});
