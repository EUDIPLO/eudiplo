import { describe, expect, it } from "vitest";
import { LOG_VALIDATION_SCHEMA } from "./log-validation.schema.js";

function validated(env: Record<string, string>) {
    const { value, error } = LOG_VALIDATION_SCHEMA.validate(env);
    expect(error).toBeUndefined();
    return value;
}

describe("LOG_VALIDATION_SCHEMA", () => {
    it("exports logs at LOG_LEVEL unless LOG_OTEL_LEVEL is set", () => {
        expect(validated({ LOG_LEVEL: "error" }).LOG_OTEL_LEVEL).toBe("error");

        const defaults = validated({});
        expect(defaults.LOG_OTEL_LEVEL).toBe(defaults.LOG_LEVEL);

        expect(
            validated({ LOG_LEVEL: "warn", LOG_OTEL_LEVEL: "info" }),
        ).toMatchObject({ LOG_LEVEL: "warn", LOG_OTEL_LEVEL: "info" });
    });

    it("writes the console logs in the pretty format by default", () => {
        expect(validated({}).LOG_FORMAT).toBe("pretty");
        expect(validated({ LOG_FORMAT: "json" }).LOG_FORMAT).toBe("json");
    });

    it("refuses an unknown level or format", () => {
        for (const env of [{ LOG_OTEL_LEVEL: "loud" }, { LOG_FORMAT: "xml" }]) {
            expect(LOG_VALIDATION_SCHEMA.validate(env).error).toBeDefined();
        }
    });
});
