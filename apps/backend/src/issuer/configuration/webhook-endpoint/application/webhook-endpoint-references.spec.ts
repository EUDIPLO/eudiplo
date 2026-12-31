import { describe, expect, it, vi } from "vitest";
import { WebhookEndpointReferences } from "./webhook-endpoint-references.js";

function setup() {
    const references = new WebhookEndpointReferences();
    const presentations = vi
        .fn()
        .mockResolvedValue([{ kind: "PresentationConfig", id: "pid" }]);
    references.registerConfigurations(presentations);
    return { references, presentations };
}

describe("WebhookEndpointReferences", () => {
    it("counts configurations for their side, next to other uses", async () => {
        const { references, presentations } = setup();
        expect(await references.sidesUsing("tenant", "hook")).toEqual(
            new Set(["presentation"]),
        );

        references.register(async () => ["issuance"]);

        expect(await references.sidesUsing("tenant", "hook")).toEqual(
            new Set(["issuance", "presentation"]),
        );
        expect(presentations).toHaveBeenCalledWith("tenant", "hook");
    });

    it("counts a credential config for the issuance side", async () => {
        const references = new WebhookEndpointReferences();
        references.registerConfigurations(async () => [
            { kind: "CredentialConfig", id: "card" },
        ]);

        expect(await references.sidesUsing("tenant", "hook")).toEqual(
            new Set(["issuance"]),
        );
    });

    it("names only configurations, not offers, sessions or events", async () => {
        const { references } = setup();
        references.register(async () => ["issuance"]);

        expect(await references.configurationsNaming("tenant", "hook")).toEqual(
            [{ kind: "PresentationConfig", id: "pid" }],
        );
    });

    it("names the configurations that name the endpoint after a change", async () => {
        const { references } = setup();

        expect(
            await references.configurationsNamingAfter("tenant", "hook", {
                written: [
                    {
                        kind: "PresentationConfig",
                        id: "pid",
                        content: { webhookEndpointId: "other" },
                    },
                    {
                        kind: "CredentialConfig",
                        id: "card",
                        content: { webhookEndpointId: "hook" },
                    },
                    { kind: "CredentialConfig", id: "plain", content: null },
                ],
                removed: [],
            }),
        ).toEqual([{ kind: "CredentialConfig", id: "card" }]);
    });
});
