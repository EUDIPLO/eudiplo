import { describe, expect, test } from "vitest";
import { parseBasicClientCredentials } from "./basic-client-credentials.js";

const basic = (value: string) =>
    `Basic ${Buffer.from(value).toString("base64")}`;

describe("parseBasicClientCredentials", () => {
    test("splits at the first colon and form-decodes both parts", () => {
        expect(
            parseBasicClientCredentials(basic("my%20client:a:b+c%2B")),
        ).toEqual({
            kind: "present",
            clientId: "my client",
            clientSecret: "a:b c+",
        });
    });

    test("allows an empty secret to be reported by the caller", () => {
        expect(parseBasicClientCredentials(basic("client:"))).toEqual({
            kind: "present",
            clientId: "client",
            clientSecret: "",
        });
    });

    test.each([
        ["no header", undefined],
        ["another scheme", "Bearer token"],
        [
            "a longer scheme name",
            `Basicx ${Buffer.from("c:s").toString("base64")}`,
        ],
    ])("is absent for %s", (_, authorization) => {
        expect(parseBasicClientCredentials(authorization)).toEqual({
            kind: "absent",
        });
    });

    test.each([
        ["no credentials", "Basic   "],
        ["no colon", basic("client")],
        ["an invalid percent-encoding", basic("client:100%")],
    ])("is malformed with %s", (_, authorization) => {
        expect(parseBasicClientCredentials(authorization)).toEqual({
            kind: "malformed",
        });
    });

    test("reads the scheme name in any letter case and padded with whitespace", () => {
        expect(
            parseBasicClientCredentials(
                `bAsIc\t ${Buffer.from("c:s").toString("base64")}  `,
            ),
        ).toEqual({ kind: "present", clientId: "c", clientSecret: "s" });
    });
});
