import { describe, expect, it } from "vitest";
import {
    hostedVctDocument,
    sdJwtVct,
    subresourceIntegrity,
} from "./hosted-vct.js";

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

describe("sdJwtVct", () => {
    const url = "https://issuer.example/vct/pid";

    it("uses a vct URI as configured, without integrity", () => {
        expect(sdJwtVct("urn:example:pid", url)).toEqual({
            vct: "urn:example:pid",
        });
    });

    it("pins hosted type metadata with the digest of the served document", () => {
        expect(sdJwtVct({ name: "PID" }, url)).toEqual({
            vct: url,
            vctIntegrity: subresourceIntegrity(
                hostedVctDocument({ name: "PID" }, url),
            ),
        });
    });

    it("pins nothing without type metadata", () => {
        expect(sdJwtVct(null, url)).toEqual({ vct: url });
    });
});
