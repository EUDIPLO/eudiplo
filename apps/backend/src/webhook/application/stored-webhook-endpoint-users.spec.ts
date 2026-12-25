import { describe, expect, it, vi } from "vitest";
import { StoredWebhookEndpointUsers } from "./stored-webhook-endpoint-users.js";

describe("StoredWebhookEndpointUsers", () => {
    function users(
        sessions: ("issuance" | "presentation")[],
        events: ("issuance" | "presentation")[],
    ) {
        const typesNamingWebhookEndpoint = vi.fn().mockResolvedValue(sessions);
        const undeliveredSessionTypes = vi.fn().mockResolvedValue(events);
        return {
            source: new StoredWebhookEndpointUsers(
                { typesNamingWebhookEndpoint },
                { undeliveredSessionTypes },
            ),
            typesNamingWebhookEndpoint,
            undeliveredSessionTypes,
        };
    }

    it("names the sides of sessions and of undelivered events, each once", async () => {
        const { source, typesNamingWebhookEndpoint, undeliveredSessionTypes } =
            users(["presentation"], ["issuance", "presentation"]);

        expect((await source.sidesUsing("acme", "shop")).sort()).toEqual([
            "issuance",
            "presentation",
        ]);
        expect(typesNamingWebhookEndpoint).toHaveBeenCalledWith("acme", "shop");
        // Events of an endpoint are stored under this target key.
        expect(undeliveredSessionTypes).toHaveBeenCalledWith(
            "acme",
            "endpoint:shop",
        );
    });

    it("names no side for an endpoint nothing stored goes to", async () => {
        expect(await users([], []).source.sidesUsing("acme", "shop")).toEqual(
            [],
        );
    });
});
