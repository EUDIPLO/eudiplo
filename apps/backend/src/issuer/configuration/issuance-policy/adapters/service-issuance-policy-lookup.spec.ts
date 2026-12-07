import { describe, expect, it, vi } from "vitest";
import { ServiceIssuancePolicyLookup } from "./service-issuance-policy-lookup.js";

describe("ServiceIssuancePolicyLookup", () => {
    it("maps the current version to what issuance applies", async () => {
        const find = vi.fn().mockResolvedValueOnce({
            id: "qeaa",
            tenantId: "t",
            oid: "1.2.3",
            version: 4,
            rules: {
                issuanceMode: "immediate",
                requiredPresentationConfigId: "pid",
                statusManagementRequired: true,
                maxCredentialLifetimeSeconds: 600,
            },
        });
        const lookup = new ServiceIssuancePolicyLookup({ find });
        expect(await lookup.current("t", "qeaa")).toEqual({
            id: "qeaa",
            version: 4,
            oid: "1.2.3",
            issuanceMode: "immediate",
            requiredPresentationConfigId: "pid",
            maxCredentialLifetimeSeconds: 600,
        });
        find.mockResolvedValueOnce(null);
        expect(await lookup.current("t", "gone")).toBeNull();
    });
});
