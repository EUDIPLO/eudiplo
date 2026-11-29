import { describe, expect, it } from "vitest";
import {
    publishesWalletProviders,
    takesWalletProviders,
    trustListIdentifiers,
} from "./trust-list-profile.js";

describe("trustListIdentifiers", () => {
    it("replaces the defaults of an eaa-providers list with the ones it names", () => {
        expect(
            trustListIdentifiers("eaa-providers", {
                issuanceServiceType: "https://rulebook.example/Issuance",
            }),
        ).toEqual({
            loteType: "http://uri.etsi.org/19602/LoTEType/EUEAAProvidersList",
            statusDeterminationApproach:
                "http://uri.etsi.org/19602/EUEAAProvidersList/StatusDetn/EU",
            schemeTypeCommunityRules:
                "http://uri.etsi.org/19602/EUEAAProviders/schemerules/EU",
            issuanceServiceType: "https://rulebook.example/Issuance",
            revocationServiceType:
                "http://uri.etsi.org/19602/SvcType/EAA/Revocation",
        });
    });

    it("publishes the annex's identifiers on PID and wallet providers lists", () => {
        expect(
            trustListIdentifiers("pid-providers", {
                loteType: "https://rulebook.example/type",
            }).loteType,
        ).toBe("http://uri.etsi.org/19602/LoTEType/EUPIDProvidersList");
        expect(
            trustListIdentifiers("wallet-providers", null).issuanceServiceType,
        ).toBe("http://uri.etsi.org/19602/SvcType/WalletSolution/Issuance");
    });
});

describe("profile changes", () => {
    const mixed = {
        profile: "eaa-providers" as const,
        entityConfig: [{ providerType: "wallet-provider" }, {}],
    };

    it("counts wallet providers lists and mixed 10.x lists as publishing wallet providers", () => {
        expect(publishesWalletProviders({ profile: "wallet-providers" })).toBe(
            true,
        );
        expect(publishesWalletProviders(mixed)).toBe(true);
        expect(
            publishesWalletProviders({
                profile: "eaa-providers",
                entityConfig: [{}],
            }),
        ).toBe(false);
    });

    it("takes the wallet providers with any other profile, a missing one included", () => {
        const wallets = { profile: "wallet-providers" as const };
        expect(takesWalletProviders(wallets, "wallet-providers")).toBe(false);
        expect(takesWalletProviders(wallets, "pid-providers")).toBe(true);
        // A PUT without profile replaces the list as eaa-providers.
        expect(takesWalletProviders(wallets, undefined)).toBe(true);
        expect(takesWalletProviders(mixed, "wallet-providers")).toBe(false);
        expect(takesWalletProviders(mixed, "eaa-providers")).toBe(true);
        expect(
            takesWalletProviders({ profile: "eaa-providers" }, "pid-providers"),
        ).toBe(false);
    });
});
