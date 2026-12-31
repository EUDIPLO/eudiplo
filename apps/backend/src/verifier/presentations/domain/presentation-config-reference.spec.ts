import { describe, expect, it } from "vitest";
import {
    describePresentationConfigReferences,
    isPresentationConfigReferenceKind,
    PRESENTATION_CONFIG_REFERENCE_KINDS,
    PresentationConfigInUseError,
    presentationConfigInUseMessage,
    presentationConfigReferenceId,
} from "./presentation-config-reference.js";

describe("presentationConfigReferenceId", () => {
    it("carries no ID for the issuance configuration, so a rewritten document replaces the stored reference", () => {
        expect(
            presentationConfigReferenceId("IssuanceConfig", "issuance"),
        ).toBeUndefined();
    });

    it("carries the ID of every other kind", () => {
        for (const kind of PRESENTATION_CONFIG_REFERENCE_KINDS.filter(
            (kind) => kind !== "IssuanceConfig",
        ))
            expect(presentationConfigReferenceId(kind, "card")).toBe("card");
    });
});

describe("isPresentationConfigReferenceKind", () => {
    it("accepts the kinds that can name a presentation config", () => {
        for (const kind of PRESENTATION_CONFIG_REFERENCE_KINDS)
            expect(isPresentationConfigReferenceKind(kind)).toBe(true);
    });

    it("refuses other kinds", () => {
        expect(isPresentationConfigReferenceKind("PresentationConfig")).toBe(
            false,
        );
        expect(isPresentationConfigReferenceKind("WebhookEndpoint")).toBe(
            false,
        );
    });
});

describe("describePresentationConfigReferences", () => {
    it("names an OpenID Connect client by its name and the issuance configuration without one", () => {
        expect(
            describePresentationConfigReferences([
                { kind: "OidcClient", id: "c1", description: "Shop" },
                { kind: "IssuanceConfig" },
                { kind: "IssuancePolicy", id: "high" },
            ]),
        ).toBe(
            '1 OpenID Connect client ("Shop"), the issuance configuration (authorization servers) and 1 issuance policy ("high")',
        );
    });

    it("only counts a kind whose references carry no ID, with the roles that show them", () => {
        expect(
            describePresentationConfigReferences(
                [{ kind: "CredentialConfig" }, { kind: "CredentialConfig" }],
                () => ["issuance:read"],
            ),
        ).toBe("2 credential configs (issuance:read shows which)");
    });
});

describe("PresentationConfigInUseError", () => {
    it("says what uses the presentation config and what to do", () => {
        const references = [
            { kind: "CredentialConfig" as const, id: "membership" },
        ];

        const error = new PresentationConfigInUseError("check", references);

        expect(error.presentationConfigId).toBe("check");
        expect(error.references).toBe(references);
        expect(error.message).toBe(
            presentationConfigInUseMessage("check", references),
        );
        expect(error.message).toBe(
            'Presentation config "check" is still used by 1 credential config ("membership"). Remove these references before deleting the presentation config.',
        );
    });
});
