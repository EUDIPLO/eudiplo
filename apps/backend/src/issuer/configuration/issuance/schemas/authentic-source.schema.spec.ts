import { describe, expect, it } from "vitest";
import { AuthenticSourcesSchema } from "./authentic-source.schema.js";

const source = {
    type: "etsi-119478",
    id: "registry",
    issuer: "https://as.example",
    authorizationEndpoint: "https://as.example/authorize",
    tokenEndpoint: "https://as.example/token",
    jwksUri: "https://as.example/jwks",
    retrieveEndpoint: "https://asip.example/retrieve",
    clientId: "eudiplo",
    keyChainId: "kc",
    holderBinding: {
        fields: [{ presented: ["family_name"], source: ["family_name"] }],
    },
    attributes: [{ path: ["town"], attributeIdentifier: "urn:example:town" }],
};

const issues = (value: unknown) => {
    const result = AuthenticSourcesSchema.safeParse(value);
    return result.success
        ? []
        : result.error.issues.map((issue) => issue.message);
};

describe("AuthenticSourcesSchema", () => {
    it("accepts an authentic source", () => {
        expect(issues([source])).toEqual([]);
    });

    it.each([
        [
            "without verify and retrieve endpoints",
            { ...source, retrieveEndpoint: undefined },
            "set verifyEndpoint, retrieveEndpoint or both",
        ],
        [
            "with an ID token holder binding but no JWKS",
            { ...source, jwksUri: undefined },
            "a holder binding from the ID token needs jwksUri",
        ],
        [
            "with a path listed twice",
            {
                ...source,
                attributes: [...source.attributes, ...source.attributes],
            },
            "path is listed twice",
        ],
        [
            "with an attribute identifier that is no URI",
            {
                ...source,
                attributes: [{ path: ["town"], attributeIdentifier: "town" }],
            },
            "must be a URI",
        ],
    ])("refuses a source %s", (_, value, message) => {
        expect(issues([value])).toContain(message);
    });

    it("refuses two sources with the same ID", () => {
        expect(issues([source, source])).toEqual([
            'authentic source "registry" is listed twice',
        ]);
    });

    it("accepts an access token binding without JWKS", () => {
        expect(
            issues([
                {
                    ...source,
                    jwksUri: undefined,
                    holderBinding: {
                        ...source.holderBinding,
                        from: "access_token",
                    },
                },
            ]),
        ).toEqual([]);
    });

    it.each([
        ["none", "none"],
        ["missing", undefined],
    ])("refuses a holder binding that is %s", (_, holderBinding) => {
        expect(issues([{ ...source, holderBinding }])).not.toEqual([]);
    });

    it.each(["onMismatch", "onIncomplete"])(
        "refuses a holder binding whose %s issues anyway",
        (action) => {
            expect(
                issues([
                    {
                        ...source,
                        holderBinding: {
                            ...source.holderBinding,
                            [action]: "issue",
                        },
                    },
                ]),
            ).not.toEqual([]);
        },
    );
});
