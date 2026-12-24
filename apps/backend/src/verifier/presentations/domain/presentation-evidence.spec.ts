import { describe, expect, it } from "vitest";
import {
    configurationContent,
    describeRequestedClaims,
    presentationChecks,
    REQUESTED_CLAIMS_BYTES,
    rejectionCode,
    requesterKey,
    requesterOf,
} from "./presentation-evidence.js";

describe("requester of a presentation", () => {
    it.each([
        [
            { type: "client", clientId: "shop" },
            "client:shop",
            { type: "client", clientId: "shop" },
        ],
        [
            { type: "oidc_client", clientId: "urn:shop:1" },
            "oidc_client:urn:shop:1",
            { type: "oidc_client", clientId: "urn:shop:1" },
        ],
        [
            { type: "user", clientId: "web" },
            "user_via:web",
            { type: "user", clientId: "web" },
        ],
        [{ type: "user" }, "user", { type: "user", clientId: null }],
        [{ type: "system" }, "system", { type: "system", clientId: null }],
    ] as const)("keeps %o as %s", (requester, key, requestedBy) => {
        expect(requesterKey(requester)).toBe(key);
        expect(requesterOf(key)).toEqual(requestedBy);
    });

    it("never takes a user's subject over", () => {
        expect(requesterOf("user:alice")).toEqual({
            type: "user",
            clientId: null,
        });
    });

    it.each([undefined, null, ""])("has none for %j", (createdBy) => {
        expect(requesterOf(createdBy)).toBeUndefined();
    });
});

describe("describeRequestedClaims", () => {
    it("names paths and types, never the values a claim must have", () => {
        const queries = [
            {
                id: "pid",
                format: "dc+sd-jwt",
                meta: { vct_values: ["urn:eudi:pid:de:1"] },
                claims: [
                    { path: ["family_name"], values: ["Mustermann"] },
                    { path: ["nationalities", null], values: ["DE"] },
                    { path: ["degrees", 0, "type"] },
                ],
            },
            {
                id: "mdl",
                format: "mso_mdoc",
                meta: { doctype_value: "org.iso.18013.5.1.mDL" },
            },
        ];

        expect(describeRequestedClaims(queries)).toEqual({
            requestedClaims: [
                {
                    id: "pid",
                    format: "dc+sd-jwt",
                    types: ["urn:eudi:pid:de:1"],
                    claims: [
                        "family_name",
                        "nationalities.*",
                        "degrees.0.type",
                    ],
                },
                {
                    id: "mdl",
                    format: "mso_mdoc",
                    types: ["org.iso.18013.5.1.mDL"],
                    claims: null,
                },
            ],
        });
    });

    const query = (paths: (string | null)[][], id = "pid") => ({
        id,
        format: "dc+sd-jwt",
        meta: { vct_values: ["urn:pid"] },
        claims: paths.map((path) => ({ path })),
    });

    it("ends the list with the first text that does not fit", () => {
        const { requestedClaims, requestedClaimsTruncated } =
            describeRequestedClaims([
                query([["given_name"], ["x".repeat(20_000)], ["birthdate"]]),
                query([["family_name"]], "other"),
            ]);

        // No shortened path, which would name another claim.
        expect(requestedClaims).toEqual([
            expect.objectContaining({ id: "pid", claims: ["given_name"] }),
        ]);
        expect(requestedClaimsTruncated).toBe(true);
    });

    it.each([
        ["an ID", [query([], "x".repeat(20_000))]],
        [
            "a type",
            [{ ...query([]), meta: { vct_values: ["x".repeat(20_000)] } }],
        ],
        ["many empty paths", [query(Array(100_000).fill([""]))]],
        ["a path of many segments", [query([Array(100_000).fill(null)])]],
        ["characters JSON escapes", [query([["\u0001".repeat(10_000)]])]],
        ["multi-byte characters", [query([["\u20ac".repeat(10_000)]])]],
        ["many queries", Array(100_000).fill(query([], ""))],
        [
            "many claims",
            [query(Array.from({ length: 5000 }, (_, i) => [`c${i}`]))],
        ],
    ])("bounds %s", (_name, queries) => {
        const description = describeRequestedClaims(queries);

        expect(description.requestedClaimsTruncated).toBe(true);
        expect(
            Buffer.byteLength(JSON.stringify(description.requestedClaims)),
        ).toBeLessThanOrEqual(REQUESTED_CLAIMS_BYTES);
    });

    it("keeps a long list that fits", () => {
        const paths = Array.from({ length: 1000 }, (_, i) => [`claim${i}`]);

        const description = describeRequestedClaims([query(paths)]);

        expect(description).not.toHaveProperty("requestedClaimsTruncated");
        expect(description.requestedClaims[0].claims).toHaveLength(1000);
    });
});

describe("presentationChecks", () => {
    const trusted = {
        id: "pid",
        format: "dc+sd-jwt",
        trusted_authorities: [{ values: ["https://anchor"] }],
    };
    const untrusted = { id: "mdl", format: "mso_mdoc" };

    it.each([
        [{}, [trusted], "passed", "passed"],
        [{ statusCheckMode: "strict" }, [trusted], "passed", "passed"],
        [
            { statusCheckMode: "best_effort", allowUntrustedIssuers: true },
            [trusted],
            "passed",
            "best_effort",
        ],
        [
            { statusCheckMode: "disabled", allowUntrustedIssuers: true },
            [trusted, untrusted],
            "not_checked",
            "not_checked",
        ],
    ])("with %o", (config, queries, trust, status) => {
        expect(presentationChecks(config, queries)).toEqual({
            signature: "passed",
            trust,
            status,
            keyBinding: "passed",
            nonce: "passed",
        });
    });
});

describe("configurationContent", () => {
    it("leaves out what is no content, so a digest changes with the content only", () => {
        expect(
            configurationContent({
                id: "pid",
                tenantId: "tenant",
                tenant: { id: "tenant" },
                createdAt: new Date(),
                updatedAt: new Date(),
                webhookEndpoint: { url: "https://shop.example" },
                webhookEndpointId: "shop",
                redirectUri: null,
                attached: undefined,
                allowUntrustedIssuers: false,
            }),
        ).toEqual({
            id: "pid",
            webhookEndpointId: "shop",
            allowUntrustedIssuers: false,
        });
    });
});

describe("rejectionCode", () => {
    it.each([
        ["wallet", "access_denied", "access_denied"],
        ["wallet", "Jane Doe declined", "wallet_other"],
        // A wallet cannot claim a finding of the verifier.
        ["wallet", "signature_invalid", "wallet_other"],
        ["wallet", undefined, "wallet_other"],
        ["verifier", "credential_revoked", "credential_revoked"],
        ["verifier", "claim_value_mismatch", "claim_value_mismatch"],
        ["verifier", "credential_type_mismatch", "credential_type_mismatch"],
        ["verifier", "constructor", "verification_error"],
        ["verifier", undefined, "verification_error"],
    ] as const)("maps %s code %s to %s", (source, code, expected) => {
        expect(rejectionCode(source, code)).toBe(expected);
    });
});
