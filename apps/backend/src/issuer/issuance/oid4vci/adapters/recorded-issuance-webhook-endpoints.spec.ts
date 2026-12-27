import { describe, expect, it, vi } from "vitest";
import { WebhookEndpointKeptForOtherSide } from "../../../configuration/webhook-endpoint/application/webhook-endpoint-sides.js";
import { WebhookEndpointOfOtherSide } from "../ports/issuance-webhook-endpoints.js";
import { RecordedIssuanceWebhookEndpoints } from "./recorded-issuance-webhook-endpoints.js";

function fixture(usable = true, marked = true) {
    const order: string[] = [];
    const sides = {
        claim: vi.fn(async () => void order.push("side")),
        claimUnrecorded: vi.fn(async () => {
            order.push("side");
            return usable;
        }),
    };
    const offerUse = {
        mark: vi.fn(async () => {
            order.push("mark");
            return marked;
        }),
    };
    return {
        order,
        sides,
        offerUse,
        endpoints: new RecordedIssuanceWebhookEndpoints(sides, offerUse),
    };
}

const creator = {
    manages: [],
    actor: { type: "client" as const, id: "offers" },
    requestId: "request-1",
};

describe("RecordedIssuanceWebhookEndpoints", () => {
    it("records the issuance side on the endpoint of an offer for its creator, then marks the ID", async () => {
        const { endpoints, sides, offerUse, order } = fixture();

        await endpoints.claimForOffer("t", "hook", creator);

        expect(sides.claim).toHaveBeenCalledExactlyOnceWith(
            "t",
            "hook",
            "issuance",
            creator,
        );
        expect(offerUse.mark).toHaveBeenCalledExactlyOnceWith("t", "hook");
        expect(order).toEqual(["side", "mark"]);
    });

    it("marks nothing for an offer that may not name the endpoint, and names the side that keeps it", async () => {
        const { endpoints, sides, offerUse } = fixture();
        sides.claim.mockRejectedValue(
            new WebhookEndpointKeptForOtherSide("hook", "presentation"),
        );

        const refused = await endpoints
            .claimForOffer("t", "hook", creator)
            .catch((error) => error);

        expect(refused).toBeInstanceOf(WebhookEndpointOfOtherSide);
        expect(refused).toMatchObject({
            endpointId: "hook",
            side: "presentation",
        });
        expect(offerUse.mark).not.toHaveBeenCalled();
    });

    it("passes on every other failure of an offer as it is", async () => {
        const { endpoints, sides, offerUse } = fixture();
        const failure = new Error("database is gone");
        sides.claim.mockRejectedValue(failure);

        await expect(
            endpoints.claimForOffer("t", "hook", creator),
        ).rejects.toBe(failure);
        expect(offerUse.mark).not.toHaveBeenCalled();
    });

    it("marks the ID of a renewal that may use the endpoint, as the system", async () => {
        const { endpoints, sides, offerUse } = fixture();

        await expect(endpoints.usableForRenewal("t", "hook")).resolves.toBe(
            true,
        );

        expect(sides.claimUnrecorded).toHaveBeenCalledExactlyOnceWith(
            "t",
            "hook",
            "issuance",
            { type: "system", display: "Refresh token" },
        );
        expect(offerUse.mark).toHaveBeenCalledExactlyOnceWith("t", "hook");
    });

    it("refuses a renewal whose ID has no endpoint and no mark", async () => {
        const { endpoints, offerUse } = fixture(true, false);

        await expect(endpoints.usableForRenewal("t", "gone")).resolves.toBe(
            false,
        );

        expect(offerUse.mark).toHaveBeenCalledExactlyOnceWith("t", "gone");
    });

    it("marks nothing for a renewal whose endpoint the presentation side has", async () => {
        const { endpoints, offerUse } = fixture(false);

        await expect(endpoints.usableForRenewal("t", "hook")).resolves.toBe(
            false,
        );

        expect(offerUse.mark).not.toHaveBeenCalled();
    });
});
