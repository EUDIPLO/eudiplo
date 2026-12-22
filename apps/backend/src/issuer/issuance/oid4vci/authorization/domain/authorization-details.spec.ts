import { describe, expect, it } from "vitest";
import {
    boundAuthorizationDetails,
    namedConfigurationIds,
    namedConfigurations,
    storedConfigurationIds,
    unknownConfigurationsDescription,
} from "./authorization-details.js";

const details = (...ids: string[]) =>
    ids.map((id) => ({
        type: "openid_credential",
        credential_configuration_id: id,
    }));

describe("namedConfigurations", () => {
    it("returns the named configurations of the offer", () => {
        expect(namedConfigurations(details("A", "B"), ["A", "B"])).toEqual({
            named: ["A", "B"],
        });
        expect(namedConfigurations(details("B"), ["A", "B"])).toEqual({
            named: ["B"],
        });
    });

    it("names none for a missing or empty value", () => {
        for (const authorizationDetails of [undefined, []]) {
            expect(
                namedConfigurations(authorizationDetails, ["A", "B"]),
            ).toEqual({ named: [] });
        }
    });

    it("refuses a configuration outside the offer", () => {
        for (const authorizationDetails of [details("Z"), details("A", "Z")]) {
            expect(
                namedConfigurations(authorizationDetails, ["A", "B"]),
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
        const result = namedConfigurations(value, ["A", "B"]);
        expect(result).toEqual({ error: expect.stringContaining(message) });
    });

    it("removes duplicates and keeps the request order", () => {
        expect(namedConfigurations(details("B", "A", "B"), ["A", "B"])).toEqual(
            { named: ["B", "A"] },
        );
    });

    it("returns the named configurations without an offer", () => {
        expect(namedConfigurations(details("Z"), undefined)).toEqual({
            named: ["Z"],
        });
    });
});

describe("namedConfigurations, form-encoded", () => {
    it("parses a JSON string like the array it encodes", () => {
        expect(
            namedConfigurations(JSON.stringify(details("B")), ["A", "B"]),
        ).toEqual({ named: ["B"] });
    });

    it("treats an empty array, sent either way, like a scope request", () => {
        expect(namedConfigurations("[]", ["A"])).toEqual({
            named: [],
        });
        expect(namedConfigurations([], undefined)).toEqual({
            named: [],
        });
    });

    it("refuses more than 64 entries", () => {
        const ids = Array.from({ length: 65 }, (_, index) => `c${index}`);
        expect(namedConfigurations(details(...ids), ids)).toEqual({
            error: "authorization_details may hold at most 64 entries",
        });
        expect(namedConfigurations(details(...ids.slice(0, 64)), ids)).toEqual({
            named: ids.slice(0, 64),
        });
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

describe("stored authorization_details", () => {
    it("tells configurations the wallet named from those of a scope request", () => {
        const named = boundAuthorizationDetails(["A"]);
        const byScope = boundAuthorizationDetails(["A"], false);
        expect(storedConfigurationIds(named)).toEqual(["A"]);
        expect(namedConfigurationIds(named)).toEqual(["A"]);
        expect(storedConfigurationIds(byScope)).toEqual(["A"]);
        expect(namedConfigurationIds(byScope)).toEqual([]);
    });

    it("reads a JSON string and any number of entries", () => {
        const ids = Array.from({ length: 65 }, (_, index) => `c${index}`);
        expect(storedConfigurationIds(JSON.stringify(details(...ids)))).toEqual(
            ids,
        );
    });

    it("ignores malformed values", () => {
        for (const value of [undefined, null, "{", {}, [null, { type: "x" }]])
            expect(storedConfigurationIds(value)).toEqual([]);
    });
});

describe("unknownConfigurationsDescription", () => {
    it("names every unknown configuration", () => {
        expect(unknownConfigurationsDescription(["a", "b"])).toBe(
            "Unknown credential configuration: a, b",
        );
    });
});
