import { describe, expect, it } from "vitest";
import {
    decodeBase64UrlStrict,
    MalformedBase64UrlError,
} from "./base64url.util.js";

describe("decodeBase64UrlStrict", () => {
    it("decodes base64url without padding", () => {
        expect([...decodeBase64UrlStrict("AQID", "Value")]).toEqual([1, 2, 3]);
        expect([...decodeBase64UrlStrict("AQI", "Value")]).toEqual([1, 2]);
        expect([...decodeBase64UrlStrict("-_8", "Value")]).toEqual([
            0xfb, 0xff,
        ]);
    });

    it.each([
        ["characters outside the alphabet", "AQ*!ID"],
        ["padding", "AQI="],
        ["two padding characters", "AQ=="],
        ["a space", "AQ ID"],
        ["a line break", "AQ\nID"],
        ["a trailing line break", "AQID\n"],
        ["the standard base64 alphabet", "+/8"],
        ["a length of 4n + 1", "AQIDB"],
        ["empty text", ""],
    ])("refuses %s", (_, text) => {
        expect(() => decodeBase64UrlStrict(text, "Value")).toThrow(
            MalformedBase64UrlError,
        );
    });

    it("names the value in the message", () => {
        expect(() =>
            decodeBase64UrlStrict("AQ*!ID", "mDOC presentation"),
        ).toThrow("mDOC presentation is not base64url without padding");
    });

    it("refuses a value that is not text", () => {
        expect(() => decodeBase64UrlStrict(undefined as any, "Value")).toThrow(
            MalformedBase64UrlError,
        );
    });
});
