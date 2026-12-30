import { describe, expect, it } from "vitest";
import {
    requestedMdocClaims,
    requestedSdJwtClaims,
} from "./unrequested-claims.js";

const claimsPaths = (...paths: unknown[][]) =>
    paths.map((path) => ({ path })) as any;

describe("requestedSdJwtClaims", () => {
    it("keeps requested claims and the claims that describe the credential", () => {
        const payload = {
            iss: "https://issuer.example",
            iat: 1,
            nbf: 1,
            exp: 2,
            vct: "urn:eudi:pid:1",
            "vct#integrity": "sha256-x",
            given_name: "Erika",
            family_name: "Mustermann",
        };
        const { family_name: _, ...kept } = payload;
        expect(
            requestedSdJwtClaims(payload, claimsPaths(["given_name"]), kept),
        ).toEqual({ claims: kept, dropped: ["family_name"] });
    });

    it("drops an iat the wallet disclosed by choice, unless it is requested", () => {
        const payload = { vct: "urn:eudi:pid:1", iat: 1, given_name: "Erika" };
        const issuerPayload = { vct: "urn:eudi:pid:1", _sd: ["digest"] };
        expect(
            requestedSdJwtClaims(
                payload,
                claimsPaths(["given_name"]),
                issuerPayload,
            ),
        ).toEqual({
            claims: { vct: "urn:eudi:pid:1", given_name: "Erika" },
            dropped: ["iat"],
        });
        expect(
            requestedSdJwtClaims(
                payload,
                claimsPaths(["given_name"], ["iat"]),
                issuerPayload,
            ).claims,
        ).toEqual(payload);
    });

    it("keeps only the requested member of an object, and all of a requested object", () => {
        const payload = {
            address: { locality: "Köln", street: "Heidestraße" },
        };
        expect(
            requestedSdJwtClaims(
                payload,
                claimsPaths(["address", "locality"]),
                {},
            ),
        ).toEqual({
            claims: { address: { locality: "Köln" } },
            dropped: ["address.street"],
        });
        expect(
            requestedSdJwtClaims(
                payload,
                claimsPaths(["address"], ["address", "locality"]),
                {},
            ),
        ).toEqual({ claims: payload, dropped: [] });
    });

    it("keeps the requested members of all array elements", () => {
        expect(
            requestedSdJwtClaims(
                {
                    nationalities: ["DE", "FR"],
                    degrees: [
                        { type: "BSc", year: 2010 },
                        { type: "MSc", year: 2012 },
                    ],
                },
                claimsPaths(["nationalities", null], ["degrees", null, "type"]),
                {},
            ),
        ).toEqual({
            claims: {
                nationalities: ["DE", "FR"],
                degrees: [{ type: "BSc" }, { type: "MSc" }],
            },
            dropped: ["degrees.0.year", "degrees.1.year"],
        });
    });

    it("leaves out array elements without the requested member", () => {
        expect(
            requestedSdJwtClaims(
                {
                    degrees: [{ year: 2010 }, { type: "MSc", year: 2012 }],
                },
                claimsPaths(["degrees", null, "type"]),
                {},
            ),
        ).toEqual({
            claims: { degrees: [{ type: "MSc" }] },
            dropped: ["degrees.0.year", "degrees.1.year"],
        });
    });

    it.each([1, "1"])(
        "keeps the whole array for the index %j, which a withheld element shifts",
        (index) => {
            // Issued as [A, B, C]; the wallet withheld A, so B is at 0.
            const payload = { tags: ["B", "C"] };
            expect(
                requestedSdJwtClaims(payload, claimsPaths(["tags", index]), {}),
            ).toEqual({ claims: payload, dropped: [] });
        },
    );

    it("matches claim names with a dot by segment", () => {
        expect(
            requestedSdJwtClaims(
                { "a.b": 1, a: { b: 2 } },
                claimsPaths(["a.b"]),
                {},
            ).claims,
        ).toEqual({ "a.b": 1 });
    });

    it("treats a claim named __proto__ as an ordinary claim", () => {
        const payload = JSON.parse(
            '{ "__proto__": { "admin": true }, "a": 1 }',
        );
        const dropped = requestedSdJwtClaims(payload, claimsPaths(["a"]), {});
        expect(dropped.claims).toEqual({ a: 1 });
        expect(dropped.dropped).toEqual(["__proto__"]);
        const kept = requestedSdJwtClaims(
            payload,
            claimsPaths(["__proto__"]),
            {},
        ).claims;
        expect(Object.keys(kept)).toEqual(["__proto__"]);
        expect((kept as any).admin).toBeUndefined();
    });

    it("keeps what is always disclosed when the query has no claims", () => {
        const issuerPayload = {
            vct: "urn:example:membership:1",
            level: "gold",
            address: { country: "DE", _sd: ["digest"] },
            tags: ["a", { "...": "digest" }],
            _sd: ["digest"],
            _sd_alg: "sha-256",
        };
        expect(
            requestedSdJwtClaims(
                {
                    vct: "urn:example:membership:1",
                    level: "gold",
                    address: { country: "DE", street: "Heidestraße" },
                    tags: ["a", "b"],
                    member_id: "M-001",
                },
                undefined,
                issuerPayload,
            ),
        ).toEqual({
            claims: {
                vct: "urn:example:membership:1",
                level: "gold",
                address: { country: "DE" },
                tags: ["a"],
            },
            dropped: ["address.street", "tags", "member_id"],
        });
    });
});

describe("requestedMdocClaims", () => {
    const claims = { family_name: "Mustermann", age_over_18: true };

    it("keeps the requested elements, with or without a namespace in the path", () => {
        for (const path of [["ns", "age_over_18"], ["age_over_18"]]) {
            expect(requestedMdocClaims(claims, claimsPaths(path))).toEqual({
                claims: { age_over_18: true },
                dropped: ["family_name"],
            });
        }
    });

    it("keeps no element when the query has no claims", () => {
        expect(requestedMdocClaims(claims, undefined)).toEqual({
            claims: {},
            dropped: ["family_name", "age_over_18"],
        });
    });
});
