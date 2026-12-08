import { describe, expect, it } from "vitest";
import { VALIDATION_SCHEMA } from "./combined.schema.js";
import { builtInTenantVariables } from "./config-variable-scope.js";
import { removedSettingError } from "./removed-settings.js";

describe("removed settings", () => {
    it("refuses KMS_TENANT_VARIABLES with a value and names the replacements", () => {
        const error = removedSettingError({
            KMS_TENANT_VARIABLES: "TENANT_A_VAULT_TOKEN",
        });
        expect(error).toContain(
            "KMS_TENANT_VARIABLES is no setting of EUDIPLO 11.0",
        );
        expect(error).not.toContain("templates.tenant");
        // The package's built-in list, which equals the schema's (config-variable-scope.spec.ts).
        expect(error).toContain(
            `may name only ${builtInTenantVariables().join(", ")} and`,
        );
        expect(error).toContain(
            "and the tenant's own variables, EUDIPLO_<TENANT>__",
        );
        expect(error).toContain(
            "Rename the variables into the tenant's prefix, and unset KMS_TENANT_VARIABLES.",
        );
    });

    it("refuses SECRET_POLICY_FILE with a value and points to CONFIG_FOLDER", () => {
        const error = removedSettingError({
            SECRET_POLICY_FILE: "secret-policy.json",
        });
        expect(error).toContain(
            "SECRET_POLICY_FILE is no setting of EUDIPLO 11.0",
        );
        expect(error).toContain("secret-policy.json in CONFIG_FOLDER");
        expect(removedSettingError({ SECRET_POLICY_FILE: "" })).toBeUndefined();
    });

    it("refuses KMS_TENANT_FILES with a value and names the catalogue", () => {
        const error = removedSettingError({
            KMS_TENANT_FILES: "/usr/lib/softhsm/libsofthsm2.so",
        });
        expect(error).toContain(
            "KMS_TENANT_FILES is no setting of EUDIPLO 11.0",
        );
        expect(error).toContain(
            "Move each such provider into the global kms.json with the same id, list the tenants that may use it in its tenants",
        );
        expect(removedSettingError({ KMS_TENANT_FILES: "" })).toBeUndefined();
    });

    it("refuses KMS_TENANT_AWS_DEFAULT_CREDENTIALS=true and names the catalogue", () => {
        const error = removedSettingError({
            KMS_TENANT_AWS_DEFAULT_CREDENTIALS: "true",
        });
        expect(error).toContain(
            "KMS_TENANT_AWS_DEFAULT_CREDENTIALS is no setting of EUDIPLO 11.0",
        );
        expect(error).toContain("needs accessKeyId and secretAccessKey");
        expect(error).toContain("global kms.json");
    });

    it("accepts KMS_TENANT_AWS_DEFAULT_CREDENTIALS empty or false, which granted nothing", () => {
        for (const value of ["", "false", "FALSE", " false "]) {
            expect(
                removedSettingError({
                    KMS_TENANT_AWS_DEFAULT_CREDENTIALS: value,
                }),
            ).toBeUndefined();
        }
    });

    it.each(["ignore", "false", "abort", "IGNORE", false])(
        "refuses CONFIG_VARIABLE_STRICT=%s, a mode that no longer exists",
        (value) => {
            const error = removedSettingError({
                CONFIG_VARIABLE_STRICT: value,
            });
            expect(error).toContain(
                "CONFIG_VARIABLE_STRICT was removed in EUDIPLO 11.0",
            );
            expect(error).toContain("always fails its file");
        },
    );

    it("accepts CONFIG_VARIABLE_STRICT empty, skip or true, which is what every file does now", () => {
        for (const value of ["", "skip", "SKIP", "true", " true ", true])
            expect(
                removedSettingError({ CONFIG_VARIABLE_STRICT: value }),
            ).toBeUndefined();
    });

    it("accepts the setting unset or empty", () => {
        expect(removedSettingError({})).toBeUndefined();
        expect(
            removedSettingError({ KMS_TENANT_VARIABLES: "" }),
        ).toBeUndefined();
        expect(
            removedSettingError({ KMS_TENANT_VARIABLES: "  " }),
        ).toBeUndefined();
    });

    it("makes the combined schema reject the environment, with the whole message", () => {
        const { error } = VALIDATION_SCHEMA.validate(
            {
                KMS_TENANT_VARIABLES: "TENANT_A_VAULT_TOKEN",
                MASTER_SECRET: "x".repeat(40),
                AUTH_CLIENT_ID: "admin",
                AUTH_CLIENT_SECRET: "secret",
            },
            { allowUnknown: true },
        );
        expect(error?.message).toBe(
            removedSettingError({ KMS_TENANT_VARIABLES: "x" }),
        );
    });

    it("reports a removed setting together with a removed SKIP_* flag", () => {
        const { error } = VALIDATION_SCHEMA.validate(
            {
                KMS_TENANT_VARIABLES: "A",
                SKIP_TRUST_AUTHORITY: "true",
                MASTER_SECRET: "x".repeat(40),
                AUTH_CLIENT_ID: "admin",
                AUTH_CLIENT_SECRET: "secret",
            },
            { allowUnknown: true },
        );
        expect(error?.message).toContain("SKIP_TRUST_AUTHORITY was removed");
        expect(error?.message).toContain(
            "KMS_TENANT_VARIABLES is no setting of EUDIPLO 11.0",
        );
    });
});
