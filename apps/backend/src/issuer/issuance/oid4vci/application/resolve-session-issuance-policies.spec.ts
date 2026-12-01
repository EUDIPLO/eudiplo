import { describe, expect, it, vi } from "vitest";
import { PresentationRequiredByPolicy } from "../domain/credential-offer-errors.js";
import {
    ResolveSessionIssuancePolicies,
    toSessionPolicy,
    withSessionPolicy,
} from "./resolve-session-issuance-policies.js";

describe("ResolveSessionIssuancePolicies", () => {
    const configurations = {
        findForTenant: vi.fn(async (_tenantId: string, id: string) =>
            id === "plain"
                ? ({ id } as never)
                : ({ id, policyId: "qeaa" } as never),
        ),
    };
    const policies = {
        current: vi.fn(async () => ({
            id: "qeaa",
            version: 2,
            oid: "1.2.3",
            issuanceMode: "immediate",
        })),
    };
    const resolve = new ResolveSessionIssuancePolicies(
        configurations,
        policies,
    );

    it("records the current version of the policy of each configuration that has one", async () => {
        expect(await resolve.execute("t", ["pid", "plain", "pid"])).toEqual([
            {
                credentialConfigurationId: "pid",
                policyId: "qeaa",
                version: 2,
                oid: "1.2.3",
            },
        ]);
    });

    it("refuses a pre-authorized offer for a configuration whose policy requires a presentation", async () => {
        policies.current.mockResolvedValueOnce({
            id: "qeaa",
            version: 1,
            oid: "1.2.3",
            requiredPresentationConfigId: "pid-presentation",
        } as never);
        await expect(
            resolve.execute("t", ["pid"], true),
        ).rejects.toBeInstanceOf(PresentationRequiredByPolicy);
    });

    it("replaces the recorded entry of the same configuration", () => {
        const recorded = [
            toSessionPolicy("pid", { id: "qeaa", version: 1, oid: "1.2.3" }),
            toSessionPolicy("mdl", { id: "other", version: 4, oid: "1.9" }),
        ];
        expect(
            withSessionPolicy(
                recorded,
                toSessionPolicy("pid", {
                    id: "qeaa",
                    version: 2,
                    oid: "1.2.3",
                }),
            ),
        ).toEqual([recorded[1], { ...recorded[0], version: 2 }]);
    });
});
