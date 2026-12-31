import { describe, expect, it, vi } from "vitest";
import { TypeOrmCredentialConfigPresentationConfigReferences } from "./typeorm-credential-config-presentation-config-references.js";

describe("TypeOrmCredentialConfigPresentationConfigReferences", () => {
    it("finds the tenant's configs with a presentation step that names the config", async () => {
        const web = { type: "redirect_to_web", url: "https://shop.example" };
        const step = (presentationConfigId: string) => ({
            type: "openid4vp_presentation",
            presentationConfigId,
        });
        const find = vi.fn().mockResolvedValue([
            { id: "a", description: "A", iaeActions: [web, step("pid")] },
            { id: "b", description: null, iaeActions: [step("pid")] },
            { id: "c", description: "C", iaeActions: [step("pid-2")] },
            { id: "d", description: "D", iaeActions: null },
        ]);
        const source = new TypeOrmCredentialConfigPresentationConfigReferences({
            find,
        } as any);

        expect(await source.findReferences("tenant", "pid")).toEqual([
            { kind: "CredentialConfig", id: "a", description: "A" },
            { kind: "CredentialConfig", id: "b", description: undefined },
        ]);
        expect(find.mock.calls[0][0].where).toEqual({ tenantId: "tenant" });
    });

    it.each([[null], [{}], [{ iaeActions: "pid" }], [{ iaeActions: [null] }]])(
        "finds none in %j",
        (config) => {
            const source =
                new TypeOrmCredentialConfigPresentationConfigReferences(
                    {} as any,
                );
            expect(source.namesPresentationConfig(config, "pid")).toBe(false);
        },
    );
});
