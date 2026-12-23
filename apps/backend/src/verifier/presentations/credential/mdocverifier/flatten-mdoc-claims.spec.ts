import { describe, expect, it } from "vitest";
import { flattenMdocClaims } from "./flatten-mdoc-claims.js";

describe("flattenMdocClaims", () => {
    const ISO = "org.iso.18013.5.1";
    const OTHER = "com.example.extra";

    it("returns the elements of all namespaces by name", () => {
        expect(
            flattenMdocClaims(
                { [ISO]: { family_name: "Mustermann" }, [OTHER]: { tier: 2 } },
                undefined,
            ),
        ).toEqual({ family_name: "Mustermann", tier: 2 });
    });

    it.each([
        [
            "first",
            { [ISO]: { age_over_18: false }, [OTHER]: { age_over_18: true } },
        ],
        [
            "last",
            { [OTHER]: { age_over_18: true }, [ISO]: { age_over_18: false } },
        ],
    ])(
        "takes a requested element from its namespace when the wallet sends that namespace %s",
        (_position, claimsByNamespace) => {
            expect(
                flattenMdocClaims(claimsByNamespace, [[ISO, "age_over_18"]]),
            ).toEqual({ age_over_18: false });
        },
    );

    it("leaves out a requested element its namespace does not disclose, also when another namespace has the name", () => {
        expect(
            flattenMdocClaims({ [OTHER]: { age_over_18: true } }, [
                [ISO, "age_over_18"],
            ]),
        ).toEqual({});
        expect(
            flattenMdocClaims(
                { [ISO]: { family_name: "M" }, [OTHER]: { age_over_18: true } },
                [[ISO, "age_over_18"]],
            ),
        ).toEqual({ family_name: "M" });
    });

    it("takes an element requested from several namespaces from the first one that discloses it", () => {
        const both = { [ISO]: { x: "iso" }, [OTHER]: { x: "other" } };
        expect(
            flattenMdocClaims(both, [
                [ISO, "x"],
                [OTHER, "x"],
            ]),
        ).toEqual({ x: "iso" });
        expect(
            flattenMdocClaims({ [OTHER]: { x: "other" } }, [
                [ISO, "x"],
                [OTHER, "x"],
            ]),
        ).toEqual({ x: "other" });
    });

    it("reads no namespace or element from a prototype", () => {
        const claimsByNamespace: Record<
            string,
            Record<string, unknown>
        > = Object.create(null);
        claimsByNamespace.__proto__ = { [ISO]: { age_over_18: true } };
        const claims = flattenMdocClaims(claimsByNamespace, [
            [ISO, "age_over_18"],
            ["constructor", "name"],
        ]);
        expect(Object.keys(claims)).toEqual([ISO]);
        expect(Object.hasOwn(claims, "age_over_18")).toBe(false);
        expect(Object.hasOwn(claims, "name")).toBe(false);
    });

    it("treats a numeric path element as the element of that name", () => {
        expect(
            flattenMdocClaims({ [OTHER]: { "5": "other" } }, [[ISO, 5]]),
        ).toEqual({});
    });

    it("keeps the flattened value for a path without namespace", () => {
        expect(
            flattenMdocClaims({ [OTHER]: { age_over_18: true } }, [
                ["age_over_18"],
            ]),
        ).toEqual({ age_over_18: true });
    });
});
