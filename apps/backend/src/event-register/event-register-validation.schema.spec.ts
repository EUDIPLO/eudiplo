import { describe, expect, test } from "vitest";
import { EVENT_REGISTER_VALIDATION_SCHEMA } from "./event-register-validation.schema.js";

describe("EVENT_REGISTER_REFERENCE", () => {
    test.each([
        [{}, true],
        [{ EVENT_REGISTER_REFERENCE: "true" }, true],
        [{ EVENT_REGISTER_REFERENCE: "false" }, false],
    ])("%j stores the reference: %s", (env, stored) => {
        expect(EVENT_REGISTER_VALIDATION_SCHEMA.validate(env)).toEqual({
            value: { EVENT_REGISTER_REFERENCE: stored },
        });
    });
});
