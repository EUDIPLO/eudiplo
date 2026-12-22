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

describe("certificate subject", () => {
    const validate = (env: Record<string, string>) =>
        CRYPTO_VALIDATION_SCHEMA.validate(env);

    it("defaults to DE without an organization", () => {
        expect(validate({}).value).toMatchObject({
            CERTIFICATE_SUBJECT_COUNTRY: "DE",
        });
        expect(validate({}).value).not.toHaveProperty(
            "CERTIFICATE_SUBJECT_ORGANIZATION",
        );
    });

    it("accepts and trims values, and accepts empty ones", () => {
        const organization = "x".repeat(64);
        expect(
            validate({
                CERTIFICATE_SUBJECT_COUNTRY: "AT",
                CERTIFICATE_SUBJECT_ORGANIZATION: `  ${organization} `,
            }),
        ).toMatchObject({
            value: {
                CERTIFICATE_SUBJECT_COUNTRY: "AT",
                CERTIFICATE_SUBJECT_ORGANIZATION: organization,
            },
        });
        const empty = validate({
            CERTIFICATE_SUBJECT_COUNTRY: "",
            CERTIFICATE_SUBJECT_ORGANIZATION: "",
        });
        expect(empty.error).toBeUndefined();
        expect(empty.value.CERTIFICATE_SUBJECT_COUNTRY).toBe("DE");
    });

    it.each([
        { CERTIFICATE_SUBJECT_COUNTRY: "at" },
        { CERTIFICATE_SUBJECT_COUNTRY: "AUT" },
        { CERTIFICATE_SUBJECT_ORGANIZATION: "x".repeat(65) },
    ])("refuses %o", (env) => {
        expect(validate(env).error).toBeDefined();
    });
});
