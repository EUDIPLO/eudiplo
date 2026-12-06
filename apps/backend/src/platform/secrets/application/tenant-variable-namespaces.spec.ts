import { describe, expect, it } from "vitest";
import { TenantVariableNamespaceRegistry } from "./tenant-variable-namespaces.js";

describe("TenantVariableNamespaceRegistry", () => {
    it("gives every tenant the prefix its ID gives it before any tenant is known", () => {
        const namespaces = new TenantVariableNamespaceRegistry();
        expect(namespaces.prefix("acme")).toBe("EUDIPLO_ACME__");
        expect(namespaces.prefix("acme-shop")).toBe("EUDIPLO_ACME_SHOP__");
        expect(namespaces.sharingPrefix("acme")).toBeUndefined();
    });

    it("withholds the prefix from both of two tenants whose IDs share one", () => {
        const namespaces = new TenantVariableNamespaceRegistry();
        namespaces.load(["acme-shop", "acme_shop", "beta"]);

        expect(namespaces.prefix("acme-shop")).toBeUndefined();
        expect(namespaces.prefix("acme_shop")).toBeUndefined();
        expect(namespaces.prefix("beta")).toBe("EUDIPLO_BETA__");
        expect(namespaces.sharingPrefix("acme-shop")).toBe("acme_shop");
        expect(namespaces.sharingPrefix("acme_shop")).toBe("acme-shop");
        // A tenant that does not exist yet learns which one it would collide with.
        expect(namespaces.sharingPrefix("acme--shop")).toBeDefined();
        expect(namespaces.sharingPrefix("beta")).toBeUndefined();
    });

    it("gives the prefix back when the other tenant is removed, and takes it on add", () => {
        const namespaces = new TenantVariableNamespaceRegistry();
        namespaces.load(["acme-shop"]);

        namespaces.add("acme_shop");
        expect(namespaces.prefix("acme-shop")).toBeUndefined();

        namespaces.remove("acme_shop");
        expect(namespaces.prefix("acme-shop")).toBe("EUDIPLO_ACME_SHOP__");
        expect(namespaces.sharingPrefix("acme_shop")).toBe("acme-shop");

        namespaces.remove("acme-shop");
        expect(namespaces.sharingPrefix("acme_shop")).toBeUndefined();
        // Removing an unknown tenant changes nothing.
        expect(() => namespaces.remove("unknown")).not.toThrow();
    });

    it("replaces the known tenants on load", () => {
        const namespaces = new TenantVariableNamespaceRegistry();
        namespaces.load(["acme-shop", "acme_shop"]);
        namespaces.load(["acme-shop"]);
        expect(namespaces.prefix("acme-shop")).toBe("EUDIPLO_ACME_SHOP__");
    });

    it("gives an ID from before the 10.0 pattern a prefix, which collides like any other", () => {
        const namespaces = new TenantVariableNamespaceRegistry();
        // IDs from before 10.0, such as with upper case letters or dots.
        namespaces.load(["Acme", "a.b"]);
        expect(namespaces.prefix("Acme")).toBe("EUDIPLO_ACME__");
        expect(namespaces.prefix("a.b")).toBe("EUDIPLO_A_B__");
        // "Acme" and "acme" map to the same prefix: neither gets it.
        namespaces.add("acme");
        expect(namespaces.sharingPrefix("Acme")).toBe("acme");
        expect(namespaces.prefix("Acme")).toBeUndefined();
        expect(namespaces.prefix("acme")).toBeUndefined();
        namespaces.remove("Acme");
        expect(namespaces.prefix("acme")).toBe("EUDIPLO_ACME__");
    });
});
