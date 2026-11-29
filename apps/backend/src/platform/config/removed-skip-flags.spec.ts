import { describe, expect, it } from "vitest";
import { VALIDATION_SCHEMA } from "./combined.schema.js";
import { removedSkipFlagError } from "./removed-skip-flags.js";

const baseEnv = {
    MASTER_SECRET: "x".repeat(40),
    AUTH_CLIENT_ID: "admin",
    AUTH_CLIENT_SECRET: "secret",
};

describe("removed SKIP_* flags", () => {
    it.each([
        ["SKIP_TRUST_AUTHORITY", "allowUntrustedIssuers"],
        ["SKIP_OVERASKING_CHECK", "allowOverasking"],
    ])("refuses %s=true and names %s", (flag, replacement) => {
        expect(removedSkipFlagError({ [flag]: "true" })).toContain(replacement);
        expect(removedSkipFlagError({ [flag]: "TRUE" })).toContain(
            `${flag} was removed`,
        );
        expect(removedSkipFlagError({ [flag]: true })).toEqual(
            expect.any(String),
        );
    });

    it("accepts the flags unset or false", () => {
        expect(removedSkipFlagError({})).toBeUndefined();
        expect(
            removedSkipFlagError({
                SKIP_TRUST_AUTHORITY: "false",
                SKIP_OVERASKING_CHECK: false,
            }),
        ).toBeUndefined();
    });

    it("names every removed flag that is enabled", () => {
        const message = removedSkipFlagError({
            SKIP_TRUST_AUTHORITY: "true",
            SKIP_OVERASKING_CHECK: "true",
        });
        expect(message).toContain("SKIP_TRUST_AUTHORITY was removed");
        expect(message).toContain("SKIP_OVERASKING_CHECK was removed");
    });

    it("makes the combined schema reject the environment", () => {
        for (const flag of ["SKIP_TRUST_AUTHORITY", "SKIP_OVERASKING_CHECK"]) {
            const { error } = VALIDATION_SCHEMA.validate(
                { ...baseEnv, [flag]: "true" },
                { allowUnknown: true },
            );
            expect(error?.message).toContain(`${flag} was removed`);
        }
    });

    it("lets the combined schema accept SKIP_OVERASKING_CHECK=false", () => {
        const { error } = VALIDATION_SCHEMA.validate(
            { ...baseEnv, SKIP_OVERASKING_CHECK: "false" },
            { allowUnknown: true },
        );
        expect(error).toBeUndefined();
    });
});
