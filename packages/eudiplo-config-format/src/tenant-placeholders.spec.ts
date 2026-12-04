import { describe, expect, it } from "vitest";
import {
    exportedSecretPrefix,
    exportedSecretVariable,
    inTenantVariableSpace,
    tenantVariableAllowed,
    tenantVariablePrefix,
    tenantVariableRefusal,
} from "./tenant-placeholders.js";

describe("tenant variables", () => {
    it("prefixes a tenant's variables with EUDIPLO_, its ID and two underscores", () => {
        expect(tenantVariablePrefix("acme")).toBe("EUDIPLO_ACME__");
        expect(tenantVariablePrefix("acme-shop")).toBe("EUDIPLO_ACME_SHOP__");
        expect(exportedSecretPrefix("acme-shop")).toBe("EUDIPLO_ACME_SHOP__");
    });

    it("keeps one tenant's prefix out of another's", () => {
        const acme = tenantVariablePrefix("acme") as string;
        const shop = tenantVariablePrefix("acme-shop") as string;
        expect(`${shop}X`.startsWith(acme)).toBe(false);
        expect(`${acme}SHOP__X`.startsWith(shop)).toBe(false);
    });

    it("gives IDs that differ only in - and _ the same prefix", () => {
        expect(tenantVariablePrefix("a-b")).toBe(tenantVariablePrefix("a_b"));
        expect(tenantVariablePrefix("a--b")).toBe(tenantVariablePrefix("a_b"));
    });

    it("gives an ID from before the 10.0 pattern a prefix too, which may collide", () => {
        expect(tenantVariablePrefix("Acme")).toBe("EUDIPLO_ACME__");
        expect(tenantVariablePrefix("a/../b")).toBe("EUDIPLO_A_B__");
        expect(tenantVariablePrefix("a/../b")).toBe(tenantVariablePrefix("a-b"));
        expect(tenantVariablePrefix("--")).toBeUndefined();
        expect(exportedSecretPrefix("a/../b")).toBe("EUDIPLO_A_B__");
    });

    it("allows the built-in variables and the tenant's own", () => {
        const prefix = tenantVariablePrefix("acme");
        expect(tenantVariableAllowed("PUBLIC_URL", prefix)).toBe(true);
        expect(tenantVariableAllowed("EUDIPLO_ACME__URL", prefix)).toBe(true);
        for (const name of [
            "ACME__URL",
            "EUDIPLO_ACME_URL",
            "EUDIPLO_ACME_SHOP__URL",
            "EUDIPLO_URL",
            "AWS_SECRET_ACCESS_KEY",
        ])
            expect(tenantVariableAllowed(name, prefix)).toBe(false);
        expect(tenantVariableAllowed("EUDIPLO_ACME__URL", undefined)).toBe(
            false,
        );
    });

    it("tells which names lie inside some tenant's variables", () => {
        for (const name of ["EUDIPLO_ACME__", "EUDIPLO_A_B__X"])
            expect(inTenantVariableSpace(name)).toBe(true);
        for (const name of [
            "EUDIPLO_",
            "EUDIPLO_ACME",
            "EUDIPLO_URL",
            "EUDIPLO_CLIENT_SECRET",
            "ACME__X",
            "EUDIPLO__X",
        ])
            expect(inTenantVariableSpace(name)).toBe(false);
    });

    it("names the rename in a refusal", () => {
        expect(
            tenantVariableRefusal(
                "SHOP_URL",
                "acme",
                tenantVariablePrefix("acme"),
            ),
        ).toBe(
            "${SHOP_URL} is not available to tenant 'acme': its files may name only PUBLIC_URL and the variables starting with EUDIPLO_ACME__. Rename the variable, for example to EUDIPLO_ACME__SHOP_URL",
        );
        expect(tenantVariableRefusal("X", "a-b", undefined)).toContain(
            "has no variables of its own",
        );
    });

    it("names the secret of a resource after its kind, ID and path", () => {
        expect(
            exportedSecretVariable(
                "acme",
                "WebhookEndpoint",
                "crm",
                "auth.config.value",
            ),
        ).toBe("EUDIPLO_ACME__WEBHOOKENDPOINT_CRM_AUTH_CONFIG_VALUE");
        expect(
            exportedSecretVariable("acme-shop", "Client", "shop-backend", "secret"),
        ).toBe("EUDIPLO_ACME_SHOP__CLIENT_SHOP_BACKEND_SECRET");
    });
});
