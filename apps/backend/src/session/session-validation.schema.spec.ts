import { describe, expect, it } from "vitest";
import { SESSION_VALIDATION_SCHEMA } from "./session-validation.schema.js";

describe("SESSION_TIDY_UP_INTERVAL", () => {
    const validate = (value: unknown) =>
        SESSION_VALIDATION_SCHEMA.validate(
            { SESSION_TIDY_UP_INTERVAL: value },
            { allowUnknown: true },
        );

    it("defaults to one hour", () => {
        expect(
            SESSION_VALIDATION_SCHEMA.validate({}).value
                .SESSION_TIDY_UP_INTERVAL,
        ).toBe(3600);
    });

    it.each([60, "300"])("accepts %j seconds", (value) => {
        expect(validate(value).error).toBeUndefined();
    });

    // 0 or a negative value made setInterval start runs back to back.
    it.each([0, -1, 59, 90.5])("refuses %j seconds", (value) => {
        expect(validate(value).error?.message).toContain(
            "SESSION_TIDY_UP_INTERVAL",
        );
    });
});
