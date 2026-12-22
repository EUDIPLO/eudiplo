import { describe, expect, it } from "vitest";
import { grantedConfigurations } from "./requested-scope.js";

const configurations = [
    { id: "pid-sdjwt", scope: "pid" },
    { id: "pid-mdoc", scope: "pid" },
    { id: "mdl", scope: "mdl" },
];

const grant = (
    scope: string | undefined,
    offerIds?: string[],
    named: string[] = [],
) => grantedConfigurations({ named, scope, offerIds }, configurations);

describe("grantedConfigurations", () => {
    it("grants every configuration that shares the scope", () => {
        expect(grant("pid")).toEqual({
            ids: ["pid-sdjwt", "pid-mdoc"],
            scope: "pid",
        });
    });

    it("interprets several values individually and ignores unknown ones", () => {
        expect(grant("openid mdl  pid mdl")).toEqual({
            ids: ["pid-sdjwt", "pid-mdoc", "mdl"],
            scope: "pid mdl",
        });
    });

    it("limits the scope to the offer", () => {
        expect(grant("pid mdl", ["pid-mdoc"])).toEqual({
            ids: ["pid-mdoc"],
            scope: "pid",
        });
    });

    it("keeps the order of the offer", () => {
        expect(grant("pid mdl", ["mdl", "pid-mdoc", "pid-sdjwt"]).ids).toEqual([
            "mdl",
            "pid-mdoc",
            "pid-sdjwt",
        ]);
    });

    it("does not replace a scope outside the offer by the offer", () => {
        expect(grant("mdl", ["pid-mdoc"])).toEqual({ ids: [] });
    });

    it("grants the offer when no value is known", () => {
        expect(grant("openid", ["mdl", "no-scope"])).toEqual({
            ids: ["mdl", "no-scope"],
            scope: "mdl",
        });
        expect(grant(undefined, ["mdl"])).toEqual({ ids: ["mdl"] });
        expect(grant("openid", ["no-scope"])).toEqual({ ids: ["no-scope"] });
    });

    it("grants nothing without an offer when no value is known", () => {
        for (const scope of [undefined, "", "openid"])
            expect(grant(scope)).toEqual({ ids: [] });
    });

    it("adds the scope to the authorization_details, which decide for a shared scope", () => {
        expect(grant("mdl", undefined, ["pid-mdoc"])).toEqual({
            ids: ["pid-mdoc", "mdl"],
            scope: "mdl",
        });
        expect(grant("pid mdl", undefined, ["pid-mdoc"])).toEqual({
            ids: ["pid-mdoc", "mdl"],
            scope: "pid mdl",
        });
    });

    it("keeps the authorization_details when the scope is outside the offer", () => {
        expect(grant("mdl", ["pid-mdoc"], ["pid-mdoc"])).toEqual({
            ids: ["pid-mdoc"],
            scope: "pid",
        });
    });
});
