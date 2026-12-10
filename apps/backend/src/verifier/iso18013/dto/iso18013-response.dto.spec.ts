import { describe, expect, it } from "vitest";
import {
    ISO18013_RESPONSE_DATA_MAX_LENGTH,
    Iso18013ResponseDto,
} from "./iso18013-response.dto";

describe("Iso18013ResponseDto", () => {
    it("accepts a base64url string and drops other members", () => {
        const result = Iso18013ResponseDto.schema.safeParse({
            data: "gmVkY2FwaQ",
            protocol: "org-iso-mdoc",
        });

        expect(result.success).toBe(true);
        expect(result.data).toEqual({ data: "gmVkY2FwaQ" });
    });

    it("accepts a string of the maximum length", () => {
        const result = Iso18013ResponseDto.schema.safeParse({
            data: "A".repeat(ISO18013_RESPONSE_DATA_MAX_LENGTH),
        });

        expect(result.success).toBe(true);
    });

    it("leaves a body without data to the handler", () => {
        expect(Iso18013ResponseDto.schema.safeParse({}).success).toBe(true);
    });

    it.each([
        ["an array-like object", { length: 1_500_000_000 }],
        ["an array", ["AAAA"]],
        ["a number", 42],
        ["null", null],
        [
            "a string over the limit",
            "A".repeat(ISO18013_RESPONSE_DATA_MAX_LENGTH + 1),
        ],
    ])("refuses %s as data", (_name, data) => {
        expect(Iso18013ResponseDto.schema.safeParse({ data }).success).toBe(
            false,
        );
    });
});
