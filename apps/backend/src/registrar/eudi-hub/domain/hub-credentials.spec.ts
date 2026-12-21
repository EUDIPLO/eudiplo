import { describe, expect, it } from "vitest";
import {
    hubCredentialsForDcql,
    hubPurpose,
    sameCredentialRequest,
} from "./hub-credentials.js";

const pid = {
    id: "pid",
    format: "dc+sd-jwt",
    meta: { vct_values: ["urn:eudi:pid:de:1"] },
    claims: [{ path: ["given_name"] }, { id: "fn", path: ["family_name"] }],
};
const mdl = {
    id: "mdl",
    format: "mso_mdoc",
    meta: { doctype_value: "org.iso.18013.5.1.mDL" },
    claims: [{ path: ["org.iso.18013.5.1", "age_over_18"], values: [true] }],
};

describe("hubCredentialsForDcql", () => {
    it("names each credential query's vct or docType and claim paths", () => {
        expect(hubCredentialsForDcql({ credentials: [pid, mdl] })).toEqual({
            credentials: [
                {
                    format: "dc+sd-jwt",
                    type: "urn:eudi:pid:de:1",
                    claims: [
                        { path: ["given_name"] },
                        { path: ["family_name"] },
                    ],
                },
                {
                    format: "mso_mdoc",
                    type: "org.iso.18013.5.1.mDL",
                    claims: [{ path: ["org.iso.18013.5.1", "age_over_18"] }],
                },
            ],
        });
    });

    it("registers a credential query without claims with an empty claim list", () => {
        const { claims: _pidClaims, ...pidWithoutClaims } = pid;
        const { claims: _mdlClaims, ...mdlWithoutClaims } = mdl;
        expect(
            hubCredentialsForDcql({
                credentials: [pidWithoutClaims, mdlWithoutClaims],
            }),
        ).toEqual({
            credentials: [
                { format: "dc+sd-jwt", type: "urn:eudi:pid:de:1", claims: [] },
                {
                    format: "mso_mdoc",
                    type: "org.iso.18013.5.1.mDL",
                    claims: [],
                },
            ],
        });
    });

    it.each([
        ["no credential queries", { credentials: [] }, /no credential queries/],
        [
            "several vct values",
            {
                credentials: [
                    { ...pid, meta: { vct_values: ["urn:a", "urn:b"] } },
                ],
            },
            /one vct per credential/,
        ],
        [
            "more meta than the vct",
            {
                credentials: [
                    {
                        ...pid,
                        meta: { vct_values: ["urn:a"], extra: true },
                    },
                ],
            },
            /one vct per credential/,
        ],
        [
            "an mdoc query without doctype_value",
            { credentials: [{ ...mdl, meta: {} }] },
            /doctype_value/,
        ],
        [
            "more meta than the doctype_value",
            {
                credentials: [
                    { ...mdl, meta: { doctype_value: "x", extra: 1 } },
                ],
            },
            /doctype_value/,
        ],
        [
            "a claim that is no object",
            { credentials: [{ ...pid, claims: [null] }] },
            /array indexes or wildcards/,
        ],
        [
            "an empty claim path",
            { credentials: [{ ...pid, claims: [{ path: [] }] }] },
            /array indexes or wildcards/,
        ],
        [
            "another format",
            { credentials: [{ ...pid, format: "jwt_vc_json" }] },
            /dc\+sd-jwt and mso_mdoc only/,
        ],
        [
            "an array index in a claim path",
            {
                credentials: [
                    { ...pid, claims: [{ path: ["nationalities", null] }] },
                ],
            },
            /array indexes or wildcards/,
        ],
    ])("refuses a DCQL query with %s", (_, dcql, problem) => {
        expect(hubCredentialsForDcql(dcql).problem).toMatch(problem);
    });

    it("names the credential query it refuses", () => {
        expect(
            hubCredentialsForDcql({
                credentials: [pid, { ...mdl, meta: {} }],
            }).problem,
        ).toContain('Credential query "mdl"');
    });
});

describe("sameCredentialRequest", () => {
    const wanted = {
        credentials: hubCredentialsForDcql({ credentials: [pid, mdl] })
            .credentials!,
        purpose: [
            { lang: "en", content: "Age check" },
            { lang: "de", content: "Altersprüfung" },
        ],
        privacyPolicy: "https://verifier.example/privacy",
    };

    it("ignores the order of credentials, claims and languages", () => {
        expect(
            sameCredentialRequest(
                {
                    credentials: [
                        wanted.credentials[1],
                        {
                            ...wanted.credentials[0],
                            claims: [
                                ...wanted.credentials[0].claims!,
                            ].reverse(),
                        },
                    ],
                    purpose: [...wanted.purpose].reverse(),
                    privacyPolicy: wanted.privacyPolicy,
                },
                wanted,
            ),
        ).toBe(true);
    });

    it.each([
        ["another privacy policy", { privacyPolicy: "https://other.example" }],
        [
            "another purpose",
            {
                purpose: [
                    { lang: "en", content: "Age check" },
                    { lang: "de", content: "Anders" },
                ],
            },
        ],
        ["fewer credentials", { credentials: [wanted.credentials[0]] }],
        [
            "another claim",
            {
                credentials: [
                    { ...wanted.credentials[0], claims: [{ path: ["x"] }] },
                    wanted.credentials[1],
                ],
            },
        ],
    ])("tells a request with %s apart", (_, change) => {
        expect(sameCredentialRequest({ ...wanted, ...change }, wanted)).toBe(
            false,
        );
    });
});

describe("sameCredentialRequest without claims", () => {
    const { claims: _claims, ...withoutClaims } = pid;
    const wanted = {
        credentials: hubCredentialsForDcql({ credentials: [withoutClaims] })
            .credentials!,
        purpose: [{ lang: "en", content: "Diploma check" }],
        privacyPolicy: "https://verifier.example/privacy",
    };
    const { claims: _none, ...credential } = wanted.credentials[0];

    it("matches a request the EUDI Hub lists without a claims member", () => {
        expect(
            sameCredentialRequest(
                { ...wanted, credentials: [credential] },
                wanted,
            ),
        ).toBe(true);
    });

    it("tells a request with claims apart", () => {
        expect(
            sameCredentialRequest(
                {
                    ...wanted,
                    credentials: [{ ...credential, claims: [{ path: ["x"] }] }],
                },
                wanted,
            ),
        ).toBe(false);
    });
});

describe("hubPurpose", () => {
    const text = (lang: string) => ({ lang, content: `text ${lang}` });

    it("sends the two-letter languages and keeps the others back", () => {
        expect(
            hubPurpose([text("en"), text("pt-BR"), text("de"), text("fr")]),
        ).toEqual({
            sent: [text("en"), text("de"), text("fr")],
            notSent: ["pt-BR"],
        });
    });

    it("keeps back three-letter codes, which the EUDI Hub does not take", () => {
        expect(hubPurpose([text("de"), text("en"), text("eng")])).toEqual({
            sent: [text("de"), text("en")],
            notSent: ["eng"],
        });
    });

    it("never drops German or English for the limit of 24 texts", () => {
        const others = Array.from({ length: 30 }, (_, index) =>
            text(
                String.fromCharCode(97 + Math.floor(index / 26)) +
                    String.fromCharCode(97 + (index % 26)),
            ),
        ).filter(({ lang }) => lang !== "de" && lang !== "en");
        const { sent, notSent } = hubPurpose([
            ...others,
            text("de"),
            text("en"),
        ]);

        expect(sent).toHaveLength(24);
        expect(sent.slice(0, 2).map(({ lang }) => lang)).toEqual(["de", "en"]);
        expect(notSent).toHaveLength(others.length - 22);
    });
});
