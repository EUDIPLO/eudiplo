import { describe, expect, it } from "vitest";
import { offeredConfigurationIds } from "./offered-configuration-ids.js";

describe("offeredConfigurationIds", () => {
    it("prefers the session's plaintext copy", () => {
        expect(
            offeredConfigurationIds({
                credentialConfigurationIds: ["pid"],
                credentialPayload: { credentialConfigurationIds: ["mdl"] },
            }),
        ).toEqual(["pid"]);
    });

    it("falls back to the offer request", () => {
        expect(
            offeredConfigurationIds({
                credentialConfigurationIds: null,
                credentialPayload: { credentialConfigurationIds: ["mdl", 3] },
            }),
        ).toEqual(["mdl"]);
    });

    it("is empty without an offer", () => {
        expect(offeredConfigurationIds({})).toEqual([]);
    });
});
