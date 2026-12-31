import { describe, expect, it, vi } from "vitest";
import { TypeOrmAuthorizationServerIds } from "./typeorm-authorization-server-ids.js";

describe("TypeOrmAuthorizationServerIds", () => {
    const adapterWith = (stored: unknown) => {
        const findOneBy = vi.fn().mockResolvedValue(stored);
        return {
            findOneBy,
            adapter: new TypeOrmAuthorizationServerIds({ findOneBy } as never),
        };
    };

    it("returns the IDs of the stored entries, disabled ones too", async () => {
        const { adapter, findOneBy } = adapterWith({
            authorizationServers: [
                { type: "built-in", id: "built-in" },
                { type: "chained", id: "keycloak", enabled: false },
            ],
        });
        await expect(adapter.forTenant("t")).resolves.toEqual([
            "built-in",
            "keycloak",
        ]);
        expect(findOneBy).toHaveBeenCalledWith({ tenantId: "t" });
    });

    it("returns the default built-in entry for a tenant without a stored configuration", async () => {
        const { adapter } = adapterWith(null);
        await expect(adapter.forTenant("t")).resolves.toEqual([
            "issuer-built-in",
        ]);
    });
});
