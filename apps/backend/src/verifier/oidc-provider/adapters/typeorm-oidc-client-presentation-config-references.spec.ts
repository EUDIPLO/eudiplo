import { describe, expect, it, vi } from "vitest";
import { TypeOrmOidcClientPresentationConfigReferences } from "./typeorm-oidc-client-presentation-config-references.js";

describe("TypeOrmOidcClientPresentationConfigReferences", () => {
    it("finds the tenant's clients with a scope that names the presentation config, by name", async () => {
        const find = vi.fn().mockResolvedValue([
            {
                id: "c1",
                name: "Shop",
                scopes: [
                    { scope: "address", presentationConfigId: "address" },
                    { scope: "pid", presentationConfigId: "pid" },
                ],
            },
            {
                id: "c2",
                name: "Library",
                scopes: [{ scope: "pid", presentationConfigId: "pid-2" }],
            },
        ]);
        const source = new TypeOrmOidcClientPresentationConfigReferences({
            find,
        } as any);

        expect(await source.findReferences("tenant", "pid")).toEqual([
            { kind: "OidcClient", id: "c1", description: "Shop" },
        ]);
        expect(find.mock.calls[0][0].where).toEqual({ tenantId: "tenant" });
    });

    it.each([[null], [{}], [{ scopes: null }], [{ scopes: [null] }]])(
        "finds none in %j",
        (config) => {
            const source = new TypeOrmOidcClientPresentationConfigReferences(
                {} as any,
            );
            expect(source.namesPresentationConfig(config, "pid")).toBe(false);
        },
    );
});
