import { describe, expect, it } from "vitest";
import {
    buildClaimsByNamespace,
    buildClaimsMetadata,
    groupClaimsByNamespace,
} from "./derive.js";
import type { ClaimFieldDefinition } from "./types.js";

const ISO = "org.iso.18013.5.1";
const EU = "org.iso.18013.5.1.EU";
const group = (fields: unknown[], claims: Record<string, unknown>) =>
    groupClaimsByNamespace(fields as ClaimFieldDefinition[], claims, ISO);

describe("groupClaimsByNamespace", () => {
    it("moves an element as a whole, children and undescribed members included", () => {
        const fields = [
            {
                namespace: EU,
                path: ["address"],
                type: "object",
                children: [{ path: ["street"], type: "string" }],
            },
        ];
        const address = { street: "Main", unit: 4 };

        expect(group(fields, { address })).toEqual({ [EU]: { address } });
        // The same place the metadata names.
        expect(
            buildClaimsMetadata(fields as ClaimFieldDefinition[], ISO).map(
                ({ path }) => path,
            ),
        ).toEqual([
            [EU, "address"],
            [EU, "address", "street"],
        ]);
    });

    it("splits an element whose fields name different namespaces", () => {
        expect(
            group(
                [
                    { namespace: ISO, path: ["codes", null, "a"] },
                    { namespace: EU, path: ["codes", null, "b"] },
                ],
                { codes: [{ a: 1, b: 2 }, { a: 3 }] },
            ),
        ).toEqual({
            [ISO]: { codes: [{ a: 1 }, { a: 3 }] },
            [EU]: { codes: [{ b: 2 }] },
        });
    });

    it("keeps the members of a child in another namespace out of the parent's", () => {
        expect(
            group(
                [
                    {
                        namespace: ISO,
                        path: ["address"],
                        children: [
                            { path: ["city"] },
                            { namespace: EU, path: ["street"] },
                        ],
                    },
                ],
                { address: { city: "Bonn", street: "Main" } },
            ),
        ).toEqual({
            [ISO]: { address: { city: "Bonn" } },
            [EU]: { address: { street: "Main" } },
        });
    });

    it("leaves no holes in a split array", () => {
        const result = group(
            [
                { namespace: ISO, path: ["codes", null, "a"] },
                { namespace: EU, path: ["codes", null, "b"] },
            ],
            { codes: [{ a: 1 }, { b: 2 }] },
        );

        expect(result).toStrictEqual({
            [ISO]: { codes: [{ a: 1 }] },
            [EU]: { codes: [{ b: 2 }] },
        });
    });

    it.each([
        [["address", "street"], { address: { street: "Main" } }],
        [["address", 0], { address: ["Main"] }],
    ])("issues %j once when its parent is a field too", (path, claims) => {
        expect(group([{ path: ["address"] }, { path }], claims)).toEqual({
            [ISO]: claims,
        });
    });

    it("reads claims nested under a namespace whose field describes no element", () => {
        const claims = { [EU]: { code: "95" } };
        expect(group([{ namespace: EU, path: [EU] }], claims)).toEqual(claims);
    });

    it("agrees with the metadata and the defaults on an element that is also a parent", () => {
        const fields = [
            { path: ["address"], type: "object" },
            { path: ["address", "street"], type: "string", defaultValue: "X" },
            { path: ["codes", 0], type: "string", defaultValue: "Y" },
        ] as ClaimFieldDefinition[];

        expect(
            buildClaimsMetadata(fields, ISO).map(({ path }) => path),
        ).toEqual([
            [ISO, "address"],
            [ISO, "address", "street"],
            [ISO, "codes", 0],
        ]);
        expect(buildClaimsByNamespace(fields, ISO)).toEqual({
            [ISO]: { address: { street: "X" }, codes: ["Y"] },
        });
    });

    it("leaves members no field describes out of a split element", () => {
        expect(
            group(
                [
                    { namespace: ISO, path: ["address", "city"] },
                    { namespace: EU, path: ["address", "street"] },
                ],
                { address: { city: "Bonn", street: "Main", unit: 4 } },
            ),
        ).toEqual({
            [ISO]: { address: { city: "Bonn" } },
            [EU]: { address: { street: "Main" } },
        });
    });

    it("takes no array index as an element identifier", () => {
        const claims = { nationalities: ["AT", "DE"] };
        expect(group([{ path: ["nationalities", 0] }], claims)).toEqual({
            [ISO]: claims,
        });
    });

    it("gives an element declared in two namespaces to both", () => {
        expect(
            group(
                [
                    { namespace: ISO, path: ["country"] },
                    { namespace: EU, path: ["country"] },
                ],
                { country: "AT" },
            ),
        ).toEqual({ [ISO]: { country: "AT" }, [EU]: { country: "AT" } });
    });

    it("keeps claims without a field in the namespace they are nested under, else in the default", () => {
        expect(
            group([{ namespace: EU, path: ["code"] }], {
                [EU]: { other: 1 },
                unknown: { nested: true },
                __proto__x: 2,
            }),
        ).toEqual({
            [EU]: { other: 1 },
            [ISO]: { unknown: { nested: true }, __proto__x: 2 },
        });
    });

    it("takes a one-segment field named like a namespace as an element", () => {
        expect(
            group([{ path: [EU] }, { namespace: EU, path: ["code"] }], {
                [EU]: { a: 1 },
                code: "95",
            }),
        ).toEqual({ [ISO]: { [EU]: { a: 1 } }, [EU]: { code: "95" } });
    });

    it("does not reach Object.prototype and keeps absent claims absent", () => {
        const claims = JSON.parse('{"__proto__": {"polluted": true}}');
        const result = group([{ namespace: EU, path: ["toString"] }], claims);

        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        expect(Object.keys(result)).toEqual([ISO]);
        expect(Object.keys(result[ISO])).toEqual(["__proto__"]);
    });
});
