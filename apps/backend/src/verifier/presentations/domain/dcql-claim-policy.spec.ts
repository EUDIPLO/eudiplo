import { describe, expect, it } from "vitest";
import {
    CLAIM_VALUE_MISMATCH,
    CREDENTIAL_TYPE_MISMATCH,
    claimSelections,
    claimSetNotSatisfied,
    claimValueMismatchViolation,
    credentialTypeViolation,
    evaluateClaimSelection,
    evaluateMdocClaimSelection,
    findMissingCredentials,
    isClaimSelectionSatisfied,
    missingClaimsViolation,
    selectClaimValues,
    UnknownClaimSetReferenceError,
} from "./dcql-claim-policy.js";

describe("credentialTypeViolation", () => {
    const pid = { vct_values: ["urn:eudi:pid:1", "urn:eudi:pid:de:1"] };
    const mdocPid = { doctype_value: "eu.europa.ec.eudi.pid.1" };

    it("accepts an SD-JWT VC whose vct is one of vct_values", () => {
        expect(
            credentialTypeViolation(
                "pid",
                "dc+sd-jwt",
                pid,
                "urn:eudi:pid:de:1",
            ),
        ).toBeUndefined();
    });

    it("rejects an SD-JWT VC of another, missing or non-string vct", () => {
        for (const vct of [
            "urn:eudi:other:1",
            "URN:EUDI:PID:1",
            undefined,
            1,
        ]) {
            expect(
                credentialTypeViolation("pid", "dc+sd-jwt", pid, vct),
            ).toEqual({
                code: CREDENTIAL_TYPE_MISMATCH,
                message:
                    "Credential 'pid' is not of a requested type: vct_values accepts urn:eudi:pid:1, urn:eudi:pid:de:1",
                details: {},
            });
        }
    });

    it("compares an mdoc docType with doctype_value", () => {
        expect(
            credentialTypeViolation(
                "pid",
                "mso_mdoc",
                mdocPid,
                "eu.europa.ec.eudi.pid.1",
            ),
        ).toBeUndefined();
        expect(
            credentialTypeViolation(
                "pid",
                "mso_mdoc",
                mdocPid,
                "org.iso.18013.5.1.mDL",
            )?.message,
        ).toBe(
            "Credential 'pid' is not of a requested type: doctype_value accepts eu.europa.ec.eudi.pid.1",
        );
    });

    it("uses only the meta field of the credential's format", () => {
        expect(
            credentialTypeViolation("pid", "mso_mdoc", pid, "anything"),
        ).toBeUndefined();
        expect(
            credentialTypeViolation("pid", "dc+sd-jwt", mdocPid, "anything"),
        ).toBeUndefined();
    });

    it("accepts any type without meta or with empty vct_values", () => {
        expect(
            credentialTypeViolation("pid", "dc+sd-jwt", undefined, "x"),
        ).toBeUndefined();
        expect(
            credentialTypeViolation(
                "pid",
                "dc+sd-jwt",
                { vct_values: [] },
                "x",
            ),
        ).toBeUndefined();
        expect(
            credentialTypeViolation("pid", "mso_mdoc", undefined, "x"),
        ).toBeUndefined();
    });
});

describe("findMissingCredentials", () => {
    const credentials = [{ id: "pid" }, { id: "mdl" }];

    it("requires every credential when there are no credential sets", () => {
        expect(findMissingCredentials(["pid", "mdl"], credentials)).toBe(
            undefined,
        );
        expect(findMissingCredentials(["pid"], credentials)).toEqual({
            message: "Missing required credentials: mdl",
            details: { missingCredentials: ["mdl"] },
        });
    });

    it("accepts any fully present option of each required credential set", () => {
        const sets = [{ options: [["pid"], ["mdl"]] }];
        expect(findMissingCredentials(["mdl"], credentials, sets)).toBe(
            undefined,
        );
    });

    it("needs every credential of one option when options share a credential", () => {
        const pidOrPidWithDiploma = [
            {
                options: [
                    ["pid-sd-jwt", "diploma"],
                    ["pid-mso-mdoc", "diploma"],
                ],
            },
        ];
        const query = [
            { id: "pid-sd-jwt" },
            { id: "pid-mso-mdoc" },
            { id: "diploma" },
        ];
        const check = (received: string[]) =>
            findMissingCredentials(received, query, pidOrPidWithDiploma);

        expect(check(["pid-sd-jwt", "diploma"])).toBeUndefined();
        expect(check(["pid-mso-mdoc", "diploma"])).toBeUndefined();
        expect(
            check(["pid-sd-jwt", "pid-mso-mdoc", "diploma"]),
        ).toBeUndefined();
        for (const received of [
            ["diploma"],
            ["pid-sd-jwt"],
            ["pid-sd-jwt", "pid-mso-mdoc"],
        ]) {
            expect(check(received)?.details).toEqual({
                unsatisfiedCredentialSets: [0],
            });
        }
    });

    it("reports unsatisfied required sets by index and skips optional sets", () => {
        const sets = [
            { options: [["pid", "mdl"]] },
            { options: [["other"]], required: false },
            { options: [["mdl"]], required: true },
        ];
        expect(findMissingCredentials(["pid"], credentials, sets)).toEqual({
            message: "Credential sets not satisfied: set[0], set[2]",
            details: { unsatisfiedCredentialSets: [0, 2] },
        });
    });
});

describe("mdoc claim evaluation", () => {
    it("reports absent elements with their full path", () => {
        const result = evaluateMdocClaimSelection({ given_name: "Erika" }, [
            { path: ["ns", "given_name"] },
            { path: ["ns", "age"] },
        ]);
        expect(result).toEqual({ missing: ["ns.age"], mismatched: [] });
        expect(missingClaimsViolation("pid", result.missing)).toEqual({
            message: "Missing required claims for credential 'pid': ns.age",
            details: { missingClaims: { pid: ["ns.age"] } },
        });
    });

    it("accepts present elements and empty claim queries", () => {
        expect(
            evaluateMdocClaimSelection({ age: 0 }, [{ path: ["ns", "age"] }]),
        ).toEqual({ missing: [], mismatched: [] });
        expect(evaluateMdocClaimSelection({}, [])).toEqual({
            missing: [],
            mismatched: [],
        });
    });

    it("does not treat inherited properties as disclosed elements", () => {
        expect(
            evaluateMdocClaimSelection({}, [{ path: ["ns", "toString"] }])
                .missing,
        ).toEqual(["ns.toString"]);
    });
});

describe("claimSelections", () => {
    const claims = [
        { id: "a", path: ["a"] },
        { id: "b", path: ["b"] },
    ];

    it("returns all claims as the single selection without claim sets", () => {
        expect(claimSelections({ id: "pid", claims })).toEqual([claims]);
        expect(claimSelections({ id: "pid" })).toEqual([[]]);
    });

    it("resolves each claim set option by claim id", () => {
        expect(
            claimSelections({ id: "pid", claims, claim_sets: [["b"], ["a"]] }),
        ).toEqual([[claims[1]], [claims[0]]]);
    });

    it("rejects unknown claim ids", () => {
        expect(() =>
            claimSelections({ id: "pid", claims, claim_sets: [["c"]] }),
        ).toThrow(new UnknownClaimSetReferenceError("c", "pid").message);
    });
});

describe("claim selection evaluation", () => {
    it("matches SD-JWT VC payloads on every selected path", () => {
        const payload = {
            address: { locality: "Berlin" },
            nationalities: ["DE"],
        };
        const satisfied = evaluateClaimSelection(payload, [
            { path: ["address", "locality"] },
            { path: ["nationalities", "0"] },
        ]);
        expect(satisfied).toEqual({ missing: [], mismatched: [] });
        expect(isClaimSelectionSatisfied(satisfied)).toBe(true);

        const missing = evaluateClaimSelection(payload, [{ path: ["age"] }]);
        expect(missing).toEqual({ missing: ["age"], mismatched: [] });
        expect(isClaimSelectionSatisfied(missing)).toBe(false);
    });

    it("matches mdoc claims on element names", () => {
        expect(
            evaluateMdocClaimSelection({ age: 1 }, [{ path: ["ns", "age"] }]),
        ).toEqual({ missing: [], mismatched: [] });
        expect(
            evaluateMdocClaimSelection({ age: 1 }, [{ path: ["ns", "name"] }]),
        ).toEqual({ missing: ["ns.name"], mismatched: [] });
    });

    it("reports all claim paths when no claim set is satisfied", () => {
        expect(
            claimSetNotSatisfied({
                id: "pid",
                claims: [{ path: ["a", "b"] }],
            }),
        ).toEqual({
            message: 'Credential "pid" does not satisfy any claim_set',
            details: { missingClaims: { pid: ["a.b"] } },
        });
    });
});

describe("claim value constraints", () => {
    const over18 = (values: Array<string | number | boolean>) => [
        { path: ["age_equal_or_over", "18"], values },
    ];
    const mdocOver18 = (values: Array<string | number | boolean>) => [
        { path: ["eu.europa.ec.eudi.pid.1", "age_over_18"], values },
    ];

    it("accepts a disclosed value that is one of the requested values", () => {
        expect(
            evaluateClaimSelection(
                { age_equal_or_over: { "18": true } },
                over18([true]),
            ),
        ).toEqual({ missing: [], mismatched: [] });
        expect(
            evaluateClaimSelection({ level: "gold" }, [
                { path: ["level"], values: ["gold", "platinum"] },
            ]),
        ).toEqual({ missing: [], mismatched: [] });
        expect(
            evaluateMdocClaimSelection(
                { age_over_18: true },
                mdocOver18([true]),
            ),
        ).toEqual({ missing: [], mismatched: [] });
    });

    it("rejects a disclosed value that is not requested", () => {
        expect(
            evaluateClaimSelection(
                { age_equal_or_over: { "18": false } },
                over18([true]),
            ),
        ).toEqual({ missing: [], mismatched: ["age_equal_or_over.18"] });
        expect(
            evaluateMdocClaimSelection(
                { age_over_18: false },
                mdocOver18([true]),
            ),
        ).toEqual({
            missing: [],
            mismatched: ["eu.europa.ec.eudi.pid.1.age_over_18"],
        });
    });

    it("requires the requested type, not only an equal rendering", () => {
        const sdJwt = (value: unknown) =>
            evaluateClaimSelection({ age_equal_or_over: { "18": value } }, [
                { path: ["age_equal_or_over", "18"], values: [true, 18] },
            ]).mismatched;
        expect(sdJwt("true")).toEqual(["age_equal_or_over.18"]);
        expect(sdJwt("18")).toEqual(["age_equal_or_over.18"]);
        expect(sdJwt(1)).toEqual(["age_equal_or_over.18"]);
        expect(sdJwt(null)).toEqual(["age_equal_or_over.18"]);
        expect(sdJwt(18)).toEqual([]);

        expect(
            evaluateMdocClaimSelection(
                { age_over_18: "true" },
                mdocOver18([true]),
            ).mismatched,
        ).toEqual(["eu.europa.ec.eudi.pid.1.age_over_18"]);
        expect(
            evaluateMdocClaimSelection(
                { age_over_18: true },
                mdocOver18(["true"]),
            ).mismatched,
        ).toEqual(["eu.europa.ec.eudi.pid.1.age_over_18"]);
    });

    it("reports an undisclosed constrained claim as missing", () => {
        expect(evaluateClaimSelection({}, over18([true]))).toEqual({
            missing: ["age_equal_or_over.18"],
            mismatched: [],
        });
        expect(evaluateMdocClaimSelection({}, mdocOver18([true]))).toEqual({
            missing: ["eu.europa.ec.eudi.pid.1.age_over_18"],
            mismatched: [],
        });
    });

    it("matches when one value selected by a null segment is requested", () => {
        // OID4VP JSON form; configured paths have no null segments.
        const claims = JSON.parse(
            '[{ "path": ["nationalities", null], "values": ["DE"] }]',
        );
        expect(
            evaluateClaimSelection({ nationalities: ["FR", "DE"] }, claims),
        ).toEqual({ missing: [], mismatched: [] });
        expect(
            evaluateClaimSelection({ nationalities: ["FR"] }, claims)
                .mismatched,
        ).toHaveLength(1);
    });

    it("reports the mismatch without the disclosed value", () => {
        const violation = claimValueMismatchViolation("pid", [
            "age_equal_or_over.18",
        ]);
        expect(violation).toEqual({
            code: CLAIM_VALUE_MISMATCH,
            message:
                "Disclosed claim values do not match the requested values for credential 'pid': age_equal_or_over.18",
            details: { mismatchedClaims: { pid: ["age_equal_or_over.18"] } },
        });
        expect(CLAIM_VALUE_MISMATCH).toBe("claim_value_mismatch");
    });
});

describe("selectClaimValues", () => {
    it("walks objects and array indices", () => {
        const value = { a: [{ b: null }], c: 0 };
        expect(selectClaimValues(value, ["a", "0", "b"])).toEqual([null]);
        expect(selectClaimValues(value, ["a", 0, "b"])).toEqual([null]);
        expect(selectClaimValues(value, ["c"])).toEqual([0]);
    });

    it("selects every array element for a null segment", () => {
        const value = { degrees: [{ type: "BSc" }, { type: "MSc" }, {}] };
        expect(selectClaimValues(value, ["degrees", null, "type"])).toEqual([
            "BSc",
            "MSc",
        ]);
        expect(selectClaimValues({ a: {} }, ["a", null])).toEqual([]);
    });

    it("selects nothing for missing, undefined and non-traversable segments", () => {
        const value = { a: [1], b: undefined, c: "text" };
        expect(selectClaimValues(value, ["a", "x"])).toEqual([]);
        expect(selectClaimValues(value, ["a", "-1"])).toEqual([]);
        expect(selectClaimValues(value, ["a", ""])).toEqual([]);
        expect(selectClaimValues(value, ["a", "1"])).toEqual([]);
        expect(selectClaimValues(value, ["b"])).toEqual([]);
        expect(selectClaimValues(value, ["c", "length"])).toEqual([]);
        expect(selectClaimValues(value, ["missing"])).toEqual([]);
        expect(selectClaimValues(value, ["toString"])).toEqual([]);
    });
});

describe("evaluateMdocClaimSelection by namespace", () => {
    const byNamespace = {
        "org.iso.18013.5.1": { age_over_18: false },
        "com.example.extra": { age_over_18: true },
    };
    const claim = (namespace: string, values?: unknown[]) =>
        ({
            path: [namespace, "age_over_18"],
            ...(values ? { values } : {}),
        }) as never;

    it("checks values against the element of the requested namespace only", () => {
        const flat = { age_over_18: true };
        expect(
            isClaimSelectionSatisfied(
                evaluateMdocClaimSelection(
                    flat,
                    [claim("org.iso.18013.5.1", [true])],
                    byNamespace,
                ),
            ),
        ).toBe(false);
        expect(
            isClaimSelectionSatisfied(
                evaluateMdocClaimSelection(
                    flat,
                    [
                        claim("org.iso.18013.5.1", [false]),
                        claim("com.example.extra", [true]),
                    ],
                    byNamespace,
                ),
            ),
        ).toBe(true);
    });

    it("reports an element its namespace does not disclose as missing, also when another namespace has it", () => {
        expect(
            isClaimSelectionSatisfied(
                evaluateMdocClaimSelection(
                    { age_over_18: true },
                    [claim("org.iso.18013.5.1")],
                    { "com.example.extra": { age_over_18: true } },
                ),
            ),
        ).toBe(false);
    });
});
