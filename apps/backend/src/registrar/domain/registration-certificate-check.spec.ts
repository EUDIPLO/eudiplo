import { webcrypto } from "node:crypto";
import * as x509 from "@peculiar/x509";
import { beforeAll, describe, expect, it } from "vitest";
import {
    checkRegistrationCertificate,
    overaskingProblem,
} from "./registration-certificate-check.js";

function unsignedJwt(payload: Record<string, unknown>): string {
    const encode = (value: unknown) =>
        Buffer.from(JSON.stringify(value)).toString("base64url");
    return `${encode({ alg: "none" })}.${encode(payload)}.`;
}

const now = 1_800_000_000;
const pid = {
    format: "dc+sd-jwt",
    meta: { vct_values: ["urn:eudi:pid:1"] },
};
const dcqlQuery = {
    credentials: [
        {
            id: "pid",
            ...pid,
            claims: [{ path: ["given_name"] }, { path: ["family_name"] }],
        },
    ],
};
const certificate = (claims: string[][], extra: object = {}) =>
    unsignedJwt({
        credentials: [{ ...pid, claim: claims.map((path) => ({ path })) }],
        ...extra,
    });
const check = (jwt: string, allowOverasking = false) =>
    checkRegistrationCertificate(jwt, dcqlQuery, { allowOverasking, now });

describe("checkRegistrationCertificate", () => {
    it("returns the payload of a certificate covering the request in any claim order", () => {
        const result = check(
            certificate([["family_name"], ["given_name"]], { exp: now + 10 }),
        );
        expect(result.problem).toBeUndefined();
        expect(result.payload?.exp).toBe(now + 10);
    });

    it("accepts a request for fewer claims than the certificate authorizes", () => {
        expect(
            check(
                certificate([["birth_date"], ["family_name"], ["given_name"]]),
            ).problem,
        ).toBeUndefined();
    });

    it("refuses a requested claim the certificate does not authorize, even next to authorized ones", () => {
        const result = check(
            certificate([["given_name"], ["birth_date"], ["nationality"]]),
        );
        expect(result.problem?.code).toBe("OVERASKING");
        expect(result.problem?.unauthorizedCredentialIds).toEqual(["pid"]);
    });

    it("refuses a request whose format or meta differs from every authorized credential", () => {
        const claims = [{ path: ["given_name"] }];
        const query = (credential: object) => ({
            credentials: [{ id: "pid", ...pid, claims, ...credential }],
        });
        const result = (credential: object) =>
            checkRegistrationCertificate(
                certificate([["given_name"], ["family_name"]]),
                query(credential),
                { allowOverasking: false, now },
            ).problem?.code;
        expect(result({})).toBeUndefined();
        expect(result({ format: "mso_mdoc" })).toBe("OVERASKING");
        expect(result({ meta: { vct_values: ["urn:other"] } })).toBe(
            "OVERASKING",
        );
    });

    it("needs one authorized credential to cover all claims of a credential query", () => {
        const twoEntries = unsignedJwt({
            credentials: [
                { ...pid, claim: [{ path: ["given_name"] }] },
                { ...pid, claim: [{ path: ["family_name"] }] },
            ],
        });
        // Split across two entries: not covered.
        expect(check(twoEntries).problem?.code).toBe("OVERASKING");
        // Covered by the second entry alone.
        const query = {
            credentials: [
                { id: "pid", ...pid, claims: [{ path: ["family_name"] }] },
            ],
        };
        expect(
            checkRegistrationCertificate(twoEntries, query, {
                allowOverasking: false,
                now,
            }).problem,
        ).toBeUndefined();
    });

    it("ignores query fields and claim IDs, values and intent_to_retain", () => {
        const query = {
            credentials: [
                {
                    id: "pid",
                    ...pid,
                    trusted_authorities: [{ type: "aki", values: ["abc"] }],
                    claims: [
                        {
                            id: "a",
                            path: ["given_name"],
                            values: ["Erika"],
                            intent_to_retain: true,
                        },
                    ],
                },
            ],
        };
        expect(
            checkRegistrationCertificate(
                certificate([["given_name"], ["family_name"]]),
                query,
                { allowOverasking: false, now },
            ).problem,
        ).toBeUndefined();
    });

    it("compares whole claim paths, not prefixes", () => {
        const result = (authorized: string[][], requested: string[]) =>
            checkRegistrationCertificate(
                certificate(authorized),
                {
                    credentials: [
                        { id: "pid", ...pid, claims: [{ path: requested }] },
                    ],
                },
                { allowOverasking: false, now },
            ).problem?.code;
        expect(result([["address"]], ["address", "locality"])).toBe(
            "OVERASKING",
        );
        expect(result([["address", "locality"]], ["address"])).toBe(
            "OVERASKING",
        );
        expect(
            result([["address", "locality"]], ["address", "locality"]),
        ).toBeUndefined();
    });

    it("treats a DCQL credential without claims as requesting none", () => {
        const { claims: _claims, ...withoutClaims } = dcqlQuery.credentials[0];
        const result = (jwt: string) =>
            checkRegistrationCertificate(
                jwt,
                { credentials: [withoutClaims] },
                { allowOverasking: false, now },
            ).problem;
        // An empty claim list, no claim list, or authorized claims all cover it.
        expect(result(certificate([]))).toBeUndefined();
        expect(
            result(unsignedJwt({ credentials: [{ ...pid }] })),
        ).toBeUndefined();
        expect(result(certificate([["given_name"]]))).toBeUndefined();
        // A certificate without claims does not cover a request for claims.
        expect(check(certificate([])).problem?.code).toBe("OVERASKING");
    });

    it("refuses a value that is not a JWT", () => {
        expect(check("not-a-jwt").problem).toEqual({
            code: "INVALID_JWT",
            message: "Registration certificate is not a valid JWT",
        });
    });

    it("tolerates 60 seconds of clock skew on exp and nbf", () => {
        const claims = [["given_name"], ["family_name"]];
        expect(
            check(certificate(claims, { exp: now - 60 })).problem,
        ).toBeUndefined();
        expect(
            check(certificate(claims, { nbf: now + 60 })).problem,
        ).toBeUndefined();
        expect(check(certificate(claims, { exp: now - 61 })).problem).toEqual({
            code: "EXPIRED",
            message: "Registration certificate is expired",
        });
        expect(check(certificate(claims, { nbf: now + 61 })).problem).toEqual({
            code: "NOT_YET_VALID",
            message: "Registration certificate is not yet valid",
        });
    });

    it("refuses a certificate without authorized credentials", () => {
        expect(check(unsignedJwt({})).problem).toEqual({
            code: "NO_AUTHORIZED_CREDENTIALS",
            message: "Registration certificate has no authorized credentials",
        });
    });

    it("refuses overasking and names the unauthorized credential queries", () => {
        expect(check(certificate([["given_name"]])).problem).toEqual({
            code: "OVERASKING",
            message:
                "Registration certificate does not authorize the requested DCQL credentials: pid. Request a new certificate for the DCQL query, or set allowOverasking to true in the presentation configuration for development and interoperability tests only.",
            unauthorizedCredentialIds: ["pid"],
        });
    });

    it("names only string credential query IDs in the overasking message", () => {
        const query = {
            credentials: [
                { ...dcqlQuery.credentials[0], id: { nested: "pid" } },
                { ...dcqlQuery.credentials[0], id: "mdl" },
            ],
        };
        const message = (credentials: unknown[]) =>
            checkRegistrationCertificate(
                certificate([["given_name"]]),
                { credentials },
                { allowOverasking: false, now },
            ).problem?.message;
        expect(message(query.credentials)).toContain(
            "does not authorize the requested DCQL credentials: mdl.",
        );
        expect(message(query.credentials)).not.toContain("[object Object]");
        // Without a string ID, the sentence ends without a list.
        expect(message([query.credentials[0]])).toMatch(
            /^Registration certificate does not authorize the requested DCQL credentials\. Request/,
        );
    });

    it("runs the overasking check alone, without the time check, and ignores a non-JWT", () => {
        expect(
            overaskingProblem(certificate([["given_name"]]), dcqlQuery)?.code,
        ).toBe("OVERASKING");
        expect(
            overaskingProblem(
                certificate([["given_name"], ["family_name"]], {
                    exp: now - 3600,
                }),
                dcqlQuery,
            ),
        ).toBeUndefined();
        expect(overaskingProblem("not-a-jwt", dcqlQuery)).toBeUndefined();
    });

    it("skips the overasking check when asked to, but not the time check", () => {
        expect(
            check(certificate([["given_name"]]), true).problem,
        ).toBeUndefined();
        expect(
            check(certificate([], { exp: now - 3600 }), true).problem?.code,
        ).toBe("EXPIRED");
    });

    it("accepts any certificate for a query without credentials", () => {
        expect(
            checkRegistrationCertificate(unsignedJwt({}), undefined, {
                allowOverasking: false,
                now,
            }).problem,
        ).toBeUndefined();
    });
});

describe("checkRegistrationCertificate access certificate match", () => {
    const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
    const crypto = webcrypto as Crypto;

    async function accessCertificate(name: string): Promise<string> {
        const keys = (await crypto.subtle.generateKey(algorithm, true, [
            "sign",
            "verify",
        ])) as CryptoKeyPair;
        const cert = await x509.X509CertificateGenerator.createSelfSigned(
            {
                serialNumber: "01",
                name,
                notBefore: new Date(Date.now() - 60_000),
                notAfter: new Date(Date.now() + 3_600_000),
                signingAlgorithm: algorithm,
                keys,
            },
            crypto,
        );
        return cert.toString("pem");
    }

    let legalPerson: string;
    let naturalPerson: string;
    let withoutIdentifier: string;
    beforeAll(async () => {
        legalPerson = await accessCertificate(
            "CN=Example, O=Example GmbH, 2.5.4.97=LEIXG-529900T8BM49AURSDO55, C=DE",
        );
        naturalPerson = await accessCertificate(
            "CN=Erika, 2.5.4.42=Erika, 2.5.4.4=Mustermann, 2.5.4.5=TINDE-123456789, C=DE",
        );
        withoutIdentifier = await accessCertificate("CN=localhost");
    });

    const matched = (extra: object, accessCertificate: string) =>
        checkRegistrationCertificate(
            certificate([["given_name"], ["family_name"]], extra),
            dcqlQuery,
            { allowOverasking: false, accessCertificate, now },
        );

    it("accepts a certificate whose sub (v1.2.1) is the organizationIdentifier", () => {
        expect(
            matched({ sub: "LEIXG-529900T8BM49AURSDO55" }, legalPerson).problem,
        ).toBeUndefined();
        expect(
            matched({ sub: "VATDE-999999999" }, legalPerson).problem?.message,
        ).toContain("its sub is 'VATDE-999999999'");
    });

    it("matches intermediary.sub (v1.2.1) instead of sub when an intermediary is named", () => {
        expect(
            matched(
                {
                    sub: "VATDE-999999999",
                    intermediary: {
                        sub: "LEIXG-529900T8BM49AURSDO55",
                        sname: "Example",
                    },
                },
                legalPerson,
            ).problem,
        ).toBeUndefined();
        expect(
            matched(
                {
                    sub: "LEIXG-529900T8BM49AURSDO55",
                    intermediary: { sub: "VATDE-1", sname: "Other" },
                },
                legalPerson,
            ).problem?.message,
        ).toContain("its intermediary.sub is 'VATDE-1'");
        expect(
            matched(
                {
                    sub: "LEIXG-529900T8BM49AURSDO55",
                    intermediary: { sname: "Other" },
                },
                legalPerson,
            ).problem?.message,
        ).toContain("no intermediary.sub");
    });

    it("accepts a certificate whose sub.id is the organizationIdentifier", () => {
        expect(
            matched(
                {
                    sub: {
                        legal_name: "Example GmbH",
                        id: "LEIXG-529900T8BM49AURSDO55",
                    },
                },
                legalPerson,
            ).problem,
        ).toBeUndefined();
    });

    it("accepts a certificate whose sub.id is the serialNumber of a natural person", () => {
        expect(
            matched({ sub: { id: "TINDE-123456789" } }, naturalPerson).problem,
        ).toBeUndefined();
    });

    it("does not take the serialNumber of a legal person's access certificate", async () => {
        const legalWithSerial = await accessCertificate(
            "CN=Example, 2.5.4.97=LEIXG-529900T8BM49AURSDO55, 2.5.4.5=VATDE-1",
        );
        expect(
            matched({ sub: { id: "VATDE-1" } }, legalWithSerial).problem?.code,
        ).toBe("ACCESS_CERTIFICATE_MISMATCH");
    });

    it("accepts several identifiers when one matches", () => {
        expect(
            matched(
                { sub: { id: ["VATDE-1", "LEIXG-529900T8BM49AURSDO55"] } },
                legalPerson,
            ).problem,
        ).toBeUndefined();
    });

    it("refuses a certificate issued to another relying party", () => {
        const { problem } = matched(
            { sub: { id: "VATDE-999999999" } },
            legalPerson,
        );
        expect(problem?.code).toBe("ACCESS_CERTIFICATE_MISMATCH");
        expect(problem?.message).toContain("'VATDE-999999999'");
        expect(problem?.message).toContain("'LEIXG-529900T8BM49AURSDO55'");
    });

    it("refuses when the access certificate carries no identifier", () => {
        const { problem } = matched(
            { sub: { id: "LEIXG-529900T8BM49AURSDO55" } },
            withoutIdentifier,
        );
        expect(problem?.code).toBe("ACCESS_CERTIFICATE_MISMATCH");
        expect(problem?.message).toContain(
            "has no organizationIdentifier or serialNumber",
        );
    });

    it("compares the intermediary in act.sub.id when the relying party acts through one", () => {
        const intermediated = {
            sub: { id: "VATDE-999999999" },
            act: { sub: { id: "LEIXG-529900T8BM49AURSDO55", name: "Example" } },
        };
        expect(matched(intermediated, legalPerson).problem).toBeUndefined();
        expect(
            matched(
                {
                    sub: { id: "LEIXG-529900T8BM49AURSDO55" },
                    act: { sub: { id: "VATDE-1" } },
                },
                legalPerson,
            ).problem?.message,
        ).toContain("act.sub.id");
    });

    it("refuses an intermediated certificate without act.sub.id", () => {
        expect(
            matched(
                { sub: { id: "LEIXG-529900T8BM49AURSDO55" }, act: { sub: {} } },
                legalPerson,
            ).problem?.message,
        ).toContain("no act.sub.id");
    });

    it("refuses an act claim without sub", () => {
        expect(
            matched(
                { sub: { id: "LEIXG-529900T8BM49AURSDO55" }, act: {} },
                legalPerson,
            ).problem?.message,
        ).toContain("no act.sub");
    });

    it("accepts the intermediary as a string act.sub", () => {
        expect(
            matched(
                {
                    sub: { id: "VATDE-1" },
                    act: { sub: "LEIXG-529900T8BM49AURSDO55" },
                },
                legalPerson,
            ).problem,
        ).toBeUndefined();
        expect(
            matched(
                { sub: { id: "VATDE-1" }, act: { sub: "VATDE-2" } },
                legalPerson,
            ).problem?.message,
        ).toContain("its act.sub is 'VATDE-2'");
    });

    it("does not compare certificates without an identifier", () => {
        expect(matched({}, withoutIdentifier).problem).toBeUndefined();
        expect(matched({ sub: "" }, withoutIdentifier).problem).toBeUndefined();
        expect(matched({ sub: {} }, withoutIdentifier).problem).toBeUndefined();
    });

    it("does not compare without an access certificate", () => {
        expect(
            check(
                certificate([["given_name"], ["family_name"]], {
                    sub: { id: "VATDE-1" },
                }),
            ).problem,
        ).toBeUndefined();
    });

    it("reports an access certificate it cannot read", () => {
        expect(
            matched({ sub: { id: "VATDE-1" } }, "not a certificate").problem
                ?.code,
        ).toBe("ACCESS_CERTIFICATE_MISMATCH");
    });
});
