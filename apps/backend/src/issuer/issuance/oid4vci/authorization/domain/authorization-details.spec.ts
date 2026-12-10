import { describe, expect, it } from "vitest";
import {
    authorizedConfigurations,
    boundAuthorizationDetails,
    unknownConfigurationsDescription,
} from "./authorization-details.js";

const details = (...ids: string[]) =>
    ids.map((id) => ({
        type: "openid_credential",
        credential_configuration_id: id,
    }));

describe("authorizedConfigurations", () => {
    it("covers the requested configurations of the offer", () => {
        expect(authorizedConfigurations(details("A", "B"), ["A", "B"])).toEqual(
            { ids: ["A", "B"], requested: ["A", "B"] },
        );
        expect(authorizedConfigurations(details("B"), ["A", "B"])).toEqual({
            ids: ["B"],
            requested: ["B"],
        });
    });

    it("covers the whole offer when the request names no configuration", () => {
        for (const authorizationDetails of [undefined, []]) {
            expect(
                authorizedConfigurations(authorizationDetails, ["A", "B"]),
            ).toEqual({ ids: ["A", "B"], requested: [] });
        }
    });

    it("refuses a configuration outside the offer", () => {
        for (const authorizationDetails of [details("Z"), details("A", "Z")]) {
            expect(
                authorizedConfigurations(authorizationDetails, ["A", "B"]),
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
        [{ type: "openid_credential" }, "must be an array"],
        ["not json", "must be a JSON array"],
        ['"a string"', "must be an array"],
    ])("refuses the malformed authorization_details %j", (value, message) => {
        const result = authorizedConfigurations(value, ["A", "B"]);
        expect(result).toEqual({ error: expect.stringContaining(message) });
    });

    it("removes duplicates and keeps the request order", () => {
        expect(
            authorizedConfigurations(details("B", "A", "B"), ["A", "B"]),
        ).toEqual({ ids: ["B", "A"], requested: ["B", "A"] });
    });

    it("covers the requested configurations without an offer", () => {
        expect(authorizedConfigurations(details("Z"), undefined)).toEqual({
            ids: ["Z"],
            requested: ["Z"],
        });
    });
});

describe("authorizedConfigurations, form-encoded", () => {
    it("parses a JSON string like the array it encodes", () => {
        expect(
            authorizedConfigurations(JSON.stringify(details("B")), ["A", "B"]),
        ).toEqual({ ids: ["B"], requested: ["B"] });
    });

    it("treats an empty array, sent either way, like a scope request", () => {
        expect(authorizedConfigurations("[]", ["A"])).toEqual({
            ids: ["A"],
            requested: [],
        });
        expect(authorizedConfigurations([], undefined)).toEqual({
            ids: [],
            requested: [],
        });
    });

    it("refuses more than 64 entries", () => {
        const ids = Array.from({ length: 65 }, (_, index) => `c${index}`);
        expect(authorizedConfigurations(details(...ids), ids)).toEqual({
            error: "authorization_details may hold at most 64 entries",
        });
        expect(
            authorizedConfigurations(details(...ids.slice(0, 64)), ids),
        ).toEqual({ ids: ids.slice(0, 64), requested: ids.slice(0, 64) });
    });
});

describe("boundAuthorizationDetails", () => {
    it("binds one openid_credential entry per requested configuration", () => {
        expect(boundAuthorizationDetails(["A", "B"])).toEqual(
            details("A", "B"),
        );
    });

    it("binds nothing when the request named no configuration", () => {
        expect(boundAuthorizationDetails([])).toBeUndefined();
    });
});

describe("unknownConfigurationsDescription", () => {
    it("names every unknown configuration", () => {
        expect(unknownConfigurationsDescription(["a", "b"])).toBe(
            "Unknown credential configuration: a, b",
        );
    });
});
