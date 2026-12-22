import { describe, expect, it } from "vitest";
import { disabledConfigurationRequestRefused } from "./disabled-configuration-request.js";

describe("disabledConfigurationRequestRefused", () => {
    const disabled = { id: "pid", disabled: true };

    it("issues an enabled configuration to any session", () => {
        expect(disabledConfigurationRequestRefused({ id: "pid" }, {})).toBe(
            false,
        );
    });

    it("issues a disabled configuration to the session whose offer named it", () => {
        expect(
            disabledConfigurationRequestRefused(disabled, {
                credentialConfigurationIds: ["pid"],
            }),
        ).toBe(false);
        expect(
            disabledConfigurationRequestRefused(disabled, {
                credentialPayload: { credentialConfigurationIds: ["pid"] },
            }),
        ).toBe(false);
    });

    it("refuses it to a wallet-initiated session or one whose offer named another", () => {
        expect(disabledConfigurationRequestRefused(disabled, {})).toBe(true);
        // A chained or OID4VP server keeps what the wallet requested.
        expect(
            disabledConfigurationRequestRefused(disabled, {
                credentialConfigurationIds: [],
                credentialPayload: { credentialConfigurationIds: ["pid"] },
            }),
        ).toBe(true);
        expect(
            disabledConfigurationRequestRefused(disabled, {
                credentialConfigurationIds: ["mdl"],
            }),
        ).toBe(true);
    });
});
