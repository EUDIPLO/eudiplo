import { describe, expect, it, vi } from "vitest";
import { Role } from "../../../../auth/roles/role.enum.js";
import { RecordedIssuanceWebhookEndpoints } from "./recorded-issuance-webhook-endpoints.js";

describe("RecordedIssuanceWebhookEndpoints", () => {
    const sides = () => ({
        claim: vi.fn(async () => undefined),
        claimUnrecorded: vi.fn(async () => false),
    });

    it("claims the endpoint of an offer for the issuance side for its creator", async () => {
        const recorded = sides();

        const creator = {
            roles: [Role.IssuanceOffer],
            actor: { type: "client" as const, id: "shop" },
        };

        await new RecordedIssuanceWebhookEndpoints(recorded).claimForOffer(
            "t",
            "hook",
            creator,
        );

        expect(recorded.claim).toHaveBeenCalledWith(
            "t",
            "hook",
            "issuance",
            creator,
            "naming it in a credential offer",
        );
    });

    it("answers a renewal with what the recorded sides allow the issuance side", async () => {
        const recorded = sides();

        await expect(
            new RecordedIssuanceWebhookEndpoints(recorded).usableForRenewal(
                "t",
                "hook",
            ),
        ).resolves.toBe(false);
        // The wallet redeems the token; the audit log names no caller.
        expect(recorded.claimUnrecorded).toHaveBeenCalledWith(
            "t",
            "hook",
            "issuance",
            { type: "system", display: "Refresh token renewal" },
        );
    });
});
