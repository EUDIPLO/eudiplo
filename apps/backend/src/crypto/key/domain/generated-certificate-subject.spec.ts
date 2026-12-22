import { AsnConvert } from "@peculiar/asn1-schema";
import { Name as AsnName } from "@peculiar/asn1-x509";
import { describe, expect, it } from "vitest";
import { generatedSubject } from "./generated-certificate-subject.js";

describe("generatedSubject", () => {
    it.each([
        ["Example Agency", "C=AT, O=Example Agency, CN=Tenant"],
        ["", "C=AT, CN=Tenant"],
        [undefined, "C=AT, CN=Tenant"],
    ])("names the organization %o only when set", (organization, expected) => {
        expect(
            generatedSubject(
                { country: "AT", organization },
                "Tenant",
            ).toString(),
        ).toBe(expected);
    });

    it.each([
        ["Example Agency", "printableString"],
        ["#1 Agency", "utf8String"],
        ["A\\B", "utf8String"],
        ["Behörde Österreich", "utf8String"],
    ] as const)("takes %s literally, as %s", (organization, type) => {
        const name = generatedSubject({ country: "AT", organization }, "T");
        expect(name.getField("O")).toEqual([organization]);
        const { value } = AsnConvert.parse(name.toArrayBuffer(), AsnName)[1][0];
        expect(value[type]).toBe(organization);
    });
});
