import { describe, expect, it } from "vitest";
import { unverifiedJwtIssuer } from "./jwt-issuer.util.js";

const jwt = (payload: unknown) =>
    `e30.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;

describe("unverifiedJwtIssuer", () => {
    it("reads the issuer, at most 512 characters of it", () => {
        expect(
            unverifiedJwtIssuer(jwt({ iss: "https://wallet.example" })),
        ).toBe("https://wallet.example");
        expect(unverifiedJwtIssuer(jwt({ iss: "a".repeat(600) }))).toHaveLength(
            512,
        );
    });

    it.each([
        ["no JWT", undefined],
        ["no payload", "e30"],
        ["a payload that is not JSON", "e30.!!!.sig"],
        ["no issuer", jwt({})],
        ["an issuer that is no string", jwt({ iss: 1 })],
    ])("returns null for %s", (_, value) => {
        expect(unverifiedJwtIssuer(value)).toBeNull();
    });
});
