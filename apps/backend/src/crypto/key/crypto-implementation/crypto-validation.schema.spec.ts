import { describe, expect, it } from "vitest";
import { CRYPTO_VALIDATION_SCHEMA } from "./crypto-validation.schema.js";

describe("KEY_CHAIN_PRIVATE_KEY_EXPORT", () => {
    const validate = (value?: string) =>
        CRYPTO_VALIDATION_SCHEMA.validate(
            value === undefined ? {} : { KEY_CHAIN_PRIVATE_KEY_EXPORT: value },
        );

    it("is off by default and on with the environment value true", () => {
        expect(validate().value.KEY_CHAIN_PRIVATE_KEY_EXPORT).toBe(false);
        expect(validate("true").value.KEY_CHAIN_PRIVATE_KEY_EXPORT).toBe(true);
    });

    it("refuses a value that is no boolean", () => {
        expect(validate("sometimes").error).toBeDefined();
    });
});
