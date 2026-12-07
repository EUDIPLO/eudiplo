import { describe, expect, it } from "vitest";
import { hostedVctDocument, subresourceIntegrity } from "./hosted-vct.js";

describe("hostedVctDocument", () => {
    it("sets vct to the hosted URL, also over a stored one", () => {
        expect(
            JSON.parse(
                hostedVctDocument(
                    { vct: "stale", name: "PID" },
                    "https://issuer.example/vct/pid",
                ),
            ),
        ).toEqual({ vct: "https://issuer.example/vct/pid", name: "PID" });
    });
});

describe("subresourceIntegrity", () => {
    it("is sha256- and the standard Base64 digest of the UTF-8 bytes", () => {
        // SHA-256 of the empty string.
        expect(subresourceIntegrity("")).toBe(
            "sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
        );
    });
});
