import { describe, expect, it, vi } from "vitest";
import { TypeOrmIssuancePolicyPresentationConfigReferences } from "./typeorm-issuance-policy-presentation-config-references.js";

describe("TypeOrmIssuancePolicyPresentationConfigReferences", () => {
    it("finds the tenant's policies that require the presentation config", async () => {
        const find = vi.fn().mockResolvedValue([
            {
                id: "high",
                description: "High",
                rules: { requiredPresentationConfigId: "pid" },
            },
            {
                id: "other",
                description: null,
                rules: { requiredPresentationConfigId: "pid-2" },
            },
            { id: "none", description: null, rules: {} },
        ]);
        const source = new TypeOrmIssuancePolicyPresentationConfigReferences({
            find,
        } as any);

        expect(await source.findReferences("tenant", "pid")).toEqual([
            { kind: "IssuancePolicy", id: "high", description: "High" },
        ]);
        expect(find.mock.calls[0][0].where).toEqual({ tenantId: "tenant" });
        expect(source.namesPresentationConfig(null, "pid")).toBe(false);
    });
});
