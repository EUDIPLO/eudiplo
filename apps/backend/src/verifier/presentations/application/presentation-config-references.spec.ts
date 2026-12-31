import { describe, expect, it, vi } from "vitest";
import type { PresentationConfigReference } from "../domain/presentation-config-reference.js";
import type { PresentationConfigReferenceSource } from "../ports/presentation-config-reference-source.js";
import { PresentationConfigReferences } from "./presentation-config-references.js";

/** A source whose configurations name a presentation config by their content. */
function source(
    kind: PresentationConfigReferenceSource["kind"],
    stored: PresentationConfigReference[],
): PresentationConfigReferenceSource {
    return {
        kind,
        findReferences: vi.fn().mockResolvedValue(stored),
        namesPresentationConfig: (config, id) => config === `${kind}:${id}`,
    };
}

describe("PresentationConfigReferences", () => {
    it("collects the references of every source for the tenant", async () => {
        const clients = source("OidcClient", [{ kind: "OidcClient", id: "c" }]);
        const policies = source("IssuancePolicy", [
            { kind: "IssuancePolicy", id: "p" },
        ]);
        const references = new PresentationConfigReferences();
        references.register(clients);
        references.register(policies);

        expect(await references.find("tenant", "pid")).toEqual([
            { kind: "OidcClient", id: "c" },
            { kind: "IssuancePolicy", id: "p" },
        ]);
        expect(clients.findReferences).toHaveBeenCalledWith("tenant", "pid");
        expect(policies.findReferences).toHaveBeenCalledWith("tenant", "pid");
    });

    it("reads a written configuration with the source of its kind", async () => {
        const references = new PresentationConfigReferences();
        references.register(
            source("CredentialConfig", [
                { kind: "CredentialConfig", id: "rewritten" },
            ]),
        );
        references.register(source("IssuancePolicy", []));

        expect(
            await references.findAfter("tenant", "pid", {
                written: [
                    {
                        kind: "CredentialConfig",
                        id: "rewritten",
                        content: "CredentialConfig:other",
                    },
                    {
                        kind: "IssuancePolicy",
                        id: "new",
                        content: "IssuancePolicy:pid",
                    },
                    {
                        kind: "IssuancePolicy",
                        id: "wrong-kind",
                        content: "CredentialConfig:pid",
                    },
                ],
                removed: [],
            }),
        ).toEqual([{ kind: "IssuancePolicy", id: "new" }]);
    });
});
