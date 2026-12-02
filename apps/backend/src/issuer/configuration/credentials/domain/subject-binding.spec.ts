import { describe, expect, it } from "vitest";
import type { SubjectBindingRule } from "../schemas/subject-binding.schema.js";
import {
    assertSourceSession,
    comparable,
    evaluateSubjectBinding,
    SubjectBindingRejected,
    SubjectBindingSessionMismatch,
    subjectBindingReason,
} from "./subject-binding.js";

const now = new Date("2026-12-01T10:00:00.000Z");

const pid = [
    {
        id: "pid",
        values: [
            {
                family_name: "Müller",
                given_name: "Anna  Maria",
                birthdate: "1990-01-15",
                address: { locality: "Berlin" },
            },
        ],
    },
];

const rule: SubjectBindingRule = {
    credentialQueryId: "pid",
    fields: [
        {
            presented: ["family_name"],
            source: ["surname"],
            normalize: ["case", "diacritics"],
        },
        {
            presented: ["given_name"],
            source: ["given_name"],
            normalize: ["whitespace"],
        },
        {
            presented: ["birthdate"],
            source: ["birth_date"],
            normalize: ["date"],
        },
    ],
};

function evaluate(
    claims: Record<string, unknown> | undefined,
    overrides: Partial<SubjectBindingRule> = {},
    presented: unknown = pid,
) {
    return evaluateSubjectBinding({
        rule: { ...rule, ...overrides },
        presented,
        claims,
        sessionId: "session-1",
        credentialConfigurationId: "membership",
        stage: "credential_request",
        now,
    });
}

describe("comparable", () => {
    it("compares exactly without normalisations, after Unicode NFC", () => {
        expect(comparable("Muller", [])).not.toBe(comparable("Müller", []));
        expect(comparable("Müller", [])).toBe(comparable("Müller", []));
        expect(comparable("müller", [])).not.toBe(comparable("Müller", []));
    });

    it("ignores case with `case`", () => {
        expect(comparable("MÜLLER", ["case"])).toBe(
            comparable("müller", ["case"]),
        );
    });

    it("removes accents and other combining marks with `diacritics`", () => {
        expect(comparable("Müller", ["diacritics"])).toBe("Muller");
        expect(comparable("José Ñúñez", ["diacritics"])).toBe("Jose Nunez");
        expect(comparable("Łukasz", ["diacritics"])).toBe("Łukasz");
    });

    it("trims and collapses whitespace with `whitespace`", () => {
        expect(comparable("  Anna \t Maria ", ["whitespace"])).toBe(
            "Anna Maria",
        );
    });

    it("compares dates by calendar date with `date`", () => {
        for (const value of [
            "1990-01-15",
            "19900115",
            "15.01.1990",
            "15.1.1990",
            "1990-01-15T00:00:00.000Z",
            "1990-01-15T23:30:00+02:00",
        ])
            expect(comparable(value, ["date"])).toBe("1990-01-15");
    });

    it("compares values that are no valid date unchanged with `date`", () => {
        expect(comparable("1990-02-30", ["date"])).toBe("1990-02-30");
        expect(comparable("01/15/1990", ["date"])).toBe("01/15/1990");
    });

    it("leaves a date-time with an invalid time unchanged with `date`", () => {
        expect(comparable("1990-01-15Tfoo", ["date"])).toBe("1990-01-15Tfoo");
    });

    it("treats null, absent and empty values as missing", () => {
        expect(comparable(undefined, [])).toBeUndefined();
        expect(comparable(null, [])).toBeUndefined();
        expect(comparable("   ", ["whitespace"])).toBeUndefined();
    });

    it("compares numbers and booleans by their text", () => {
        expect(comparable(42, [])).toBe("42");
        expect(comparable(true, [])).toBe("true");
    });
});

describe("evaluateSubjectBinding", () => {
    it("matches with normalised values and records digests only", () => {
        const record = evaluate({
            surname: "MULLER",
            given_name: "Anna Maria",
            birth_date: "15.01.1990",
        });

        expect(record).toMatchObject({
            credentialConfigurationId: "membership",
            stage: "credential_request",
            outcome: "match",
            action: "issue",
            credentialQueryId: "pid",
            checkedAt: "2026-12-01T10:00:00.000Z",
        });
        expect(record.fields.map((f) => f.result)).toEqual([
            "match",
            "match",
            "match",
        ]);
        for (const field of record.fields) {
            expect(field.presentedDigest).toMatch(/^[A-Za-z0-9_-]{43}$/);
            expect(field.presentedDigest).toBe(field.sourceDigest);
        }
        const serialized = JSON.stringify(record);
        for (const value of ["MULLER", "Müller", "muller", "Anna", "1990"])
            expect(serialized).not.toContain(value);
    });

    it("salts the digests with the session ID", () => {
        const claims = {
            surname: "Muller",
            given_name: "Anna Maria",
            birth_date: "1990-01-15",
        };
        const other = evaluateSubjectBinding({
            rule,
            presented: pid,
            claims,
            sessionId: "session-2",
            credentialConfigurationId: "membership",
            stage: "credential_request",
            now,
        });
        expect(other.fields[0].sourceDigest).not.toBe(
            evaluate(claims).fields[0].sourceDigest,
        );
    });

    it("reports a mismatch with the differing fields and rejects by default", () => {
        const record = evaluate({
            surname: "Schmidt",
            given_name: "Anna Maria",
            birth_date: "1990-01-16",
        });
        expect(record.outcome).toBe("mismatch");
        expect(record.action).toBe("reject");
        expect(record.fields.map((f) => f.result)).toEqual([
            "mismatch",
            "match",
            "mismatch",
        ]);
        expect(subjectBindingReason(record)).toBe(
            "Subject binding mismatch: surname, birth_date",
        );
        expect(new SubjectBindingRejected(record)).toMatchObject({
            code: "subject_binding_mismatch",
            // The wallet sees the outcome only, not which claims differed.
            message: "Subject binding mismatch",
        });
    });

    it("is incomplete when a claim is missing on either side", () => {
        const record = evaluate({
            surname: "Muller",
            given_name: "Anna Maria",
        });
        expect(record.outcome).toBe("incomplete");
        expect(record.action).toBe("reject");
        expect(record.fields[2]).toEqual({
            presented: ["birthdate"],
            source: ["birth_date"],
            result: "missing_source",
            presentedDigest: expect.any(String),
        });
        expect(subjectBindingReason(record)).toBe(
            "Subject binding incomplete: birth_date (missing_source)",
        );
    });

    it("prefers mismatch over incomplete", () => {
        expect(evaluate({ surname: "Schmidt" }).outcome).toBe("mismatch");
    });

    it("applies the action configured per outcome", () => {
        const claims = {
            surname: "Schmidt",
            given_name: "Anna Maria",
            birth_date: "1990-01-15",
        };
        expect(evaluate(claims, { onMismatch: "defer" }).action).toBe("defer");
        expect(evaluate({}, { onIncomplete: "issue" }).action).toBe("issue");
        expect(
            evaluate(
                {
                    surname: "Muller",
                    given_name: "Anna Maria",
                    birth_date: "1990-01-15",
                },
                { onMatch: "defer" },
            ).action,
        ).toBe("defer");
    });

    it("follows nested claim paths", () => {
        const record = evaluate(
            { residence: { city: "Berlin" } },
            {
                fields: [
                    {
                        presented: ["address", "locality"],
                        source: ["residence", "city"],
                    },
                ],
            },
        );
        expect(record.outcome).toBe("match");
    });

    it("is incomplete without the presented credential", () => {
        expect(evaluate({ surname: "Muller" }, {}, undefined).outcome).toBe(
            "incomplete",
        );
        const record = evaluate(
            { surname: "Muller" },
            { credentialQueryId: "other" },
        );
        expect(record.outcome).toBe("incomplete");
        expect(record.fields[0].result).toBe("missing_presented");
        expect(record.credentialQueryId).toBeUndefined();
    });

    it("uses the only presented credential when no query ID is configured", () => {
        const claims = {
            surname: "Muller",
            given_name: "Anna Maria",
            birth_date: "1990-01-15",
        };
        expect(evaluate(claims, { credentialQueryId: undefined }).outcome).toBe(
            "match",
        );
        expect(
            evaluate(claims, { credentialQueryId: undefined }, [
                ...pid,
                { id: "other", values: [{}] },
            ]).outcome,
        ).toBe("incomplete");
    });

    it("requires every presented credential of the query to match", () => {
        const record = evaluate(
            { surname: "Muller" },
            { fields: [rule.fields[0]] },
            [
                {
                    id: "pid",
                    values: [
                        { family_name: "Müller" },
                        { family_name: "Meier" },
                    ],
                },
            ],
        );
        expect(record.outcome).toBe("mismatch");
    });

    it("is incomplete without source claims, as for static defaults", () => {
        const record = evaluate(undefined);
        expect(record.outcome).toBe("incomplete");
        expect(record.fields.every((f) => f.result === "missing_source")).toBe(
            true,
        );
    });

    it("reads mDOC claims by element identifier, as flattened across namespaces on the session", () => {
        const record = evaluate(
            { surname: "Muller" },
            { fields: [rule.fields[0]] },
            [
                {
                    id: "pid",
                    values: [{ family_name: "MÜLLER", age_over_18: true }],
                },
            ],
        );
        expect(record.outcome).toBe("match");
    });

    it("follows array indices in claim paths", () => {
        const field = {
            presented: ["nationalities", 0],
            source: ["nationality"],
        };
        const presented = [{ id: "pid", values: [{ nationalities: ["DE"] }] }];
        expect(
            evaluate({ nationality: "DE" }, { fields: [field] }, presented)
                .outcome,
        ).toBe("match");
        const record = evaluate(
            { nationality: "DE" },
            { fields: [{ ...field, presented: ["nationalities", 1] }] },
            presented,
        );
        expect(record.fields[0].result).toBe("missing_presented");
    });

    it("reads `values` given as one object, and nothing from non-object values", () => {
        const fields = [rule.fields[0]];
        expect(
            evaluate({ surname: "Muller" }, { fields }, [
                { id: "pid", values: { family_name: "Müller" } },
            ]).outcome,
        ).toBe("match");
        expect(
            evaluate({ surname: "Muller" }, { fields }, [
                { id: "pid", values: ["x"] },
            ]).fields[0].result,
        ).toBe("missing_presented");
    });

    it("does not read inherited properties", () => {
        const record = evaluate(
            { surname: "Muller" },
            {
                fields: [
                    { presented: ["constructor"], source: ["constructor"] },
                ],
            },
        );
        expect(record.fields[0].result).toBe("missing_presented");
    });
});

describe("assertSourceSession", () => {
    it("accepts the session's own ID", () => {
        expect(() =>
            assertSourceSession("session-1", "session-1", true),
        ).not.toThrow();
    });

    it("refuses an answer for another session", () => {
        expect(() =>
            assertSourceSession("session-1", "session-2", false),
        ).toThrow(SubjectBindingSessionMismatch);
    });

    it("requires the session ID only when asked to", () => {
        expect(() =>
            assertSourceSession("session-1", undefined, false),
        ).not.toThrow();
        expect(() => assertSourceSession("session-1", undefined, true)).toThrow(
            SubjectBindingSessionMismatch,
        );
    });
});
