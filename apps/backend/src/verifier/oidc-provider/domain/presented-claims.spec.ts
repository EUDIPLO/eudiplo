import { describe, expect, test } from "vitest";
import {
    claimAt,
    credentialClaims,
    pairwiseSubject,
    subjectClaimsProblem,
    subjectFromPresentation,
    topLevelClaims,
} from "./presented-claims.js";

const KEY = new Uint8Array(32).fill(1);
const ISSUERS = { pid: "https://issuer.example" };

const credentials = [
    { id: "other", values: [{ given_name: "Eve" }] },
    {
        id: "pid",
        values: [
            {
                vct: "urn:eudi:pid:1",
                "vct#integrity":
                    "sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
                iss: "https://issuer.example",
                given_name: "Ada",
                personal_administrative_number: "AB-123",
                address: { country: "DE" },
            },
        ],
    },
];

describe("presented claims", () => {
    test("reads the first values of the named credential", () => {
        expect(credentialClaims(credentials, "pid")?.given_name).toBe("Ada");
        expect(credentialClaims(credentials, "missing")).toBeUndefined();
        expect(credentialClaims(undefined, "pid")).toBeUndefined();
    });

    test("follows a dotted path", () => {
        const claims = credentialClaims(credentials, "pid");
        expect(claimAt(claims, "address.country")).toBe("DE");
        expect(claimAt(claims, "address.city")).toBeUndefined();
        expect(claimAt(claims, "given_name.x")).toBeUndefined();
        expect(claimAt(claims, "__proto__")).toBeUndefined();
        expect(claimAt(claims, "constructor.name")).toBeUndefined();
    });

    test("derives a subject that is stable per client and differs between clients", () => {
        const subject = {
            credentialId: "pid",
            claim: "personal_administrative_number",
        };
        const first = subjectFromPresentation(
            KEY,
            "t",
            "c1",
            subject,
            credentials,
            ISSUERS,
        );
        expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(
            subjectFromPresentation(
                KEY,
                "t",
                "c1",
                subject,
                structuredClone(credentials),
                ISSUERS,
            ),
        ).toBe(first);
        expect(
            subjectFromPresentation(
                KEY,
                "t",
                "c2",
                subject,
                credentials,
                ISSUERS,
            ),
        ).not.toBe(first);
        expect(first).not.toContain("AB-123");
    });

    test("has no subject for a missing or non-scalar claim", () => {
        for (const claim of ["missing", "address"]) {
            expect(
                subjectFromPresentation(
                    KEY,
                    "t",
                    "c",
                    { credentialId: "pid", claim },
                    credentials,
                    ISSUERS,
                ),
            ).toBeUndefined();
        }
    });

    test("the subject depends on tenant and key, and accepts only non-empty strings and finite numbers", () => {
        const subject = { credentialId: "pid", claim: "value" };
        const withValue = (value: unknown) => [
            { id: "pid", values: [{ value }] },
        ];
        const base = subjectFromPresentation(
            KEY,
            "t1",
            "c",
            subject,
            withValue("x"),
            ISSUERS,
        );
        expect(
            subjectFromPresentation(
                KEY,
                "t2",
                "c",
                subject,
                withValue("x"),
                ISSUERS,
            ),
        ).not.toBe(base);
        expect(
            subjectFromPresentation(
                new Uint8Array(32).fill(2),
                "t1",
                "c",
                subject,
                withValue("x"),
                ISSUERS,
            ),
        ).not.toBe(base);
        expect(
            subjectFromPresentation(
                KEY,
                "t",
                "c",
                subject,
                withValue(42),
                ISSUERS,
            ),
        ).toMatch(/^[A-Za-z0-9_-]{43}$/);
        for (const value of ["", Number.NaN, Number.POSITIVE_INFINITY, true]) {
            expect(
                subjectFromPresentation(
                    KEY,
                    "t",
                    "c",
                    subject,
                    withValue(value),
                    ISSUERS,
                ),
            ).toBeUndefined();
        }
    });

    test("the issuer is part of the subject, and an unknown issuer gives none", () => {
        const subject = {
            credentialId: "pid",
            claim: "personal_administrative_number",
        };
        const one = subjectFromPresentation(
            KEY,
            "t",
            "c",
            subject,
            credentials,
            {
                pid: "issuer-a",
            },
        );
        const other = subjectFromPresentation(
            KEY,
            "t",
            "c",
            subject,
            credentials,
            { pid: "issuer-b" },
        );
        expect(one).toBeDefined();
        expect(other).not.toBe(one);
        expect(
            subjectFromPresentation(KEY, "t", "c", subject, credentials, {}),
        ).toBeUndefined();
    });

    test("puts claims at the top level without reserved names", () => {
        expect(topLevelClaims(credentials, "pid")).toEqual({
            given_name: "Ada",
            personal_administrative_number: "AB-123",
            address: { country: "DE" },
        });
        expect(topLevelClaims(credentials, "missing")).toEqual({});
    });

    test("several claims give one subject, which needs all of them and their order", () => {
        const pid = [
            {
                id: "pid",
                values: [
                    {
                        given_name: "ERIKA",
                        family_name: "MUSTERMANN",
                        birthdate: "1964-08-12",
                        place_of_birth: { locality: "BERLIN" },
                    },
                ],
            },
        ];
        const issuers = { pid: "x509:abc" };
        const subject = (claims: string[]) =>
            subjectFromPresentation(
                KEY,
                "t",
                "c",
                { credentialId: "pid", claims },
                pid,
                issuers,
            );
        const all = subject([
            "given_name",
            "family_name",
            "birthdate",
            "place_of_birth.locality",
        ]);
        expect(all).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(
            subject([
                "given_name",
                "family_name",
                "birthdate",
                "place_of_birth.locality",
            ]),
        ).toBe(all);
        expect(
            subject([
                "family_name",
                "given_name",
                "birthdate",
                "place_of_birth.locality",
            ]),
        ).not.toBe(all);
        expect(subject(["given_name", "nationality"])).toBeUndefined();
        // One claim keeps the subject it had before `claims` existed, and
        // a list never equals it.
        expect(
            subjectFromPresentation(
                KEY,
                "t",
                "c",
                { credentialId: "pid", claim: "family_name" },
                pid,
                issuers,
            ),
        ).toBe(pairwiseSubject(KEY, "t", "c", "x509:abc", "MUSTERMANN"));
        expect(
            pairwiseSubject(KEY, "t", "c", "x509:abc", ["MUSTERMANN"]),
        ).not.toBe(pairwiseSubject(KEY, "t", "c", "x509:abc", "MUSTERMANN"));
    });

    test("a query requests a subject claim through its path or an object above it, in every claim set", () => {
        const query = {
            claims: [
                { id: "a", path: ["given_name"] },
                { id: "b", path: ["address"] },
                { id: "c", path: ["birthdate"] },
                { id: "d", path: ["nationalities", null] },
            ],
        };
        expect(
            subjectClaimsProblem(query, ["given_name", "address.locality"]),
        ).toBeUndefined();
        expect(subjectClaimsProblem(query, ["family_name"])).toContain(
            "'family_name'",
        );
        expect(subjectClaimsProblem(query, ["address"])).toBeUndefined();
        // A request for one element does not disclose its parent.
        expect(
            subjectClaimsProblem(
                { claims: [{ path: ["address", "locality"] }] },
                ["address"],
            ),
        ).toContain("'address'");
        expect(
            subjectClaimsProblem(
                { ...query, claim_sets: [["a", "c"], ["a"]] },
                ["given_name"],
            ),
        ).toBeUndefined();
        expect(
            subjectClaimsProblem(
                { ...query, claim_sets: [["a", "c"], ["a"]] },
                ["birthdate"],
            ),
        ).toContain("only in some of its claim_sets");
        // An mdoc pointer is [namespace, element]; the verifier puts the
        // elements of all namespaces side by side.
        const mdoc = {
            format: "mso_mdoc",
            claims: [
                { path: ["eu.europa.ec.eudi.pid.1", "family_name"] },
                { path: ["eu.europa.ec.eudi.pid.1", "birth_date"] },
            ],
        };
        expect(
            subjectClaimsProblem(mdoc, ["family_name", "birth_date"]),
        ).toBeUndefined();
        expect(subjectClaimsProblem(mdoc, ["given_name"])).toContain(
            "'given_name'",
        );
        // Without claims, the query requests only what is always disclosed.
        expect(subjectClaimsProblem({}, ["anything"])).toBeUndefined();
    });
});
