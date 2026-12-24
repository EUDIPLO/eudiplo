import { describe, expect, test } from "vitest";
import { rejectionReason } from "./event-reasons.js";

describe("rejectionReason", () => {
    test("names a known error code", () => {
        expect(rejectionReason("invalid_dpop_proof")).toBe(
            "The DPoP proof was refused",
        );
    });

    test.each(["Erika Mustermann", "constructor", "http_404", ""])(
        "does not repeat the unknown code %j",
        (code) => {
            expect(rejectionReason(code)).toBe("The request was refused");
        },
    );
});
