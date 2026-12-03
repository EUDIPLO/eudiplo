import { describe, expect, it } from "vitest";
import {
    combineIaeSteps,
    iaeAuthorizedConfigurations,
    iaeBoundAuthorizationDetails,
} from "./iae-steps.js";

const details = (...ids: string[]) =>
    ids.map((id) => ({
        type: "openid_credential",
        credential_configuration_id: id,
    }));

describe("iaeAuthorizedConfigurations", () => {
    it("covers the requested configurations of the offer", () => {
        expect(
            iaeAuthorizedConfigurations(details("A", "B"), ["A", "B"]),
        ).toEqual({ ids: ["A", "B"], requested: ["A", "B"] });
        expect(iaeAuthorizedConfigurations(details("B"), ["A", "B"])).toEqual({
            ids: ["B"],
            requested: ["B"],
        });
    });

    it("covers the whole offer when the request names no configuration", () => {
        for (const authorizationDetails of [undefined, []]) {
            expect(
                iaeAuthorizedConfigurations(authorizationDetails, ["A", "B"]),
            ).toEqual({ ids: ["A", "B"], requested: [] });
        }
    });

    it("refuses a configuration outside the offer", () => {
        for (const authorizationDetails of [details("Z"), details("A", "Z")]) {
            expect(
                iaeAuthorizedConfigurations(authorizationDetails, ["A", "B"]),
            ).toEqual({
                error: "authorization_details names a credential configuration that is not in the credential offer: Z",
            });
        }
    });

    it.each([
        [[{ type: "other" }], "only contain entries of type openid_credential"],
        [
            [...details("A"), null],
            "only contain entries of type openid_credential",
        ],
        [
            [{ type: "openid_credential" }],
            "needs a credential_configuration_id",
        ],
        [
            [{ type: "openid_credential", credential_configuration_id: "" }],
            "needs a credential_configuration_id",
        ],
        ["not-an-array", "must be an array"],
    ])("refuses the malformed authorization_details %j", (value, message) => {
        const result = iaeAuthorizedConfigurations(value, ["A", "B"]);
        expect(result).toEqual({ error: expect.stringContaining(message) });
    });

    it("removes duplicates and keeps the request order", () => {
        expect(
            iaeAuthorizedConfigurations(details("B", "A", "B"), ["A", "B"]),
        ).toEqual({ ids: ["B", "A"], requested: ["B", "A"] });
    });

    it("covers the requested configurations without an offer", () => {
        expect(iaeAuthorizedConfigurations(details("Z"), undefined)).toEqual({
            ids: ["Z"],
            requested: ["Z"],
        });
    });
});

describe("combineIaeSteps", () => {
    const pid = {
        type: "openid4vp_presentation",
        presentationConfigId: "pid",
        label: "PID",
    };
    const web = {
        type: "redirect_to_web",
        url: "https://issuer.example/register",
    };
    const mdl = { type: "openid4vp_presentation", presentationConfigId: "mdl" };

    it("concatenates the steps in configuration order", () => {
        expect(combineIaeSteps([[pid], undefined, [web, mdl]])).toEqual([
            pid,
            web,
            mdl,
        ]);
    });

    it("keeps the first of steps that ask the same thing", () => {
        expect(
            combineIaeSteps([
                [pid, web],
                [{ ...pid, label: "Again" }, { ...web, label: "Again" }, mdl],
            ]),
        ).toEqual([pid, web, mdl]);
    });

    it("is empty when no configuration has steps", () => {
        expect(combineIaeSteps([undefined, null, []])).toEqual([]);
    });
});

describe("iaeBoundAuthorizationDetails", () => {
    it("binds one openid_credential entry per requested configuration", () => {
        expect(iaeBoundAuthorizationDetails(["A", "B"])).toEqual(
            details("A", "B"),
        );
    });

    it("binds nothing when the request named no configuration", () => {
        expect(iaeBoundAuthorizationDetails([])).toBeUndefined();
    });
});
