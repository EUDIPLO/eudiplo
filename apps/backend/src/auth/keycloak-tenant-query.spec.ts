import { describe, expect, it, vi } from "vitest";
import { keycloakEntriesOfTenant } from "./keycloak-tenant-query.js";

interface Entry {
    id: string;
    tenant?: string;
}
const owner = (entry: Entry) => entry.tenant;

describe("keycloakEntriesOfTenant", () => {
    it("asks Keycloak for the tenant's entries and reads every page", async () => {
        const full = Array.from({ length: 100 }, (_, i) => ({
            id: `a${i}`,
            tenant: "acme",
        }));
        const find = vi
            .fn()
            .mockResolvedValueOnce(full)
            .mockResolvedValueOnce([{ id: "last", tenant: "acme" }]);

        const found = await keycloakEntriesOfTenant<Entry>(find, owner, "acme");

        expect(found).toHaveLength(101);
        expect(find).toHaveBeenNthCalledWith(1, {
            q: "tenant_id:acme",
            first: 0,
            max: 100,
        });
        expect(find).toHaveBeenNthCalledWith(2, {
            q: "tenant_id:acme",
            first: 100,
            max: 100,
        });
    });

    it("keeps only the tenant's entries when Keycloak answers with others", async () => {
        const find = vi.fn().mockResolvedValue([
            { id: "mine", tenant: "acme" },
            // A tenant whose ID only starts with the ID, and no tenant at
            // all, such as the bootstrap client.
            { id: "other", tenant: "acme-2" },
            { id: "instance" },
        ]);

        expect(
            await keycloakEntriesOfTenant<Entry>(find, owner, "acme"),
        ).toEqual([{ id: "mine", tenant: "acme" }]);
    });

    it("does not send an ID the attribute query cannot express", async () => {
        const find = vi.fn().mockResolvedValue([]);

        await keycloakEntriesOfTenant<Entry>(find, owner, "acme corp:x");

        expect(find).toHaveBeenCalledWith({ q: undefined, first: 0, max: 100 });
    });
});
