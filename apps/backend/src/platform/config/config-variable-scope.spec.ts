import { BUILT_IN_TENANT_VARIABLES } from "@eudiplo/config-format/tenant-placeholders.js";
import Joi from "joi";
import { describe, expect, it } from "vitest";
import {
    builtInTenantVariables,
    CLOUD_CREDENTIAL_VARIABLES,
    declaredPlaceholderScopes,
    refusedConfigVariable,
} from "./config-variable-scope.js";

describe("configuration variable scope", () => {
    it("reads the placeholder scope from the schema, none by default", () => {
        const scopes = declaredPlaceholderScopes(
            Joi.object({
                PLAIN: Joi.string(),
                GLOBAL_ONLY: Joi.string().meta({ placeholder: "global" }),
                EVERYWHERE: Joi.string()
                    .meta({ group: "general" })
                    .meta({ placeholder: "any" }),
            }),
        );

        expect(Object.fromEntries(scopes)).toEqual({
            PLAIN: "none",
            GLOBAL_ONLY: "global",
            EVERYWHERE: "any",
        });
        expect(() =>
            declaredPlaceholderScopes(
                Joi.object({
                    TYPO: Joi.string().meta({ placeholder: "tenant" }),
                }),
            ),
        ).toThrow(/TYPO: unknown placeholder scope 'tenant'/);
    });

    const TENANT_SCOPES = ["tenant", "tenant-kms"] as const;
    const ACME = { id: "acme", prefix: "EUDIPLO_ACME__" };

    it.each(["global", ...TENANT_SCOPES] as const)(
        "refuses EUDIPLO's own settings in a %s file, listed or not",
        (scope) => {
            for (const name of [
                "MASTER_SECRET",
                "AUTH_CLIENT_SECRET",
                "DB_PASSWORD",
                "S3_SECRET_ACCESS_KEY",
            ]) {
                expect(refusedConfigVariable(name, scope, ACME)).toContain(
                    "setting of EUDIPLO itself",
                );
            }
        },
    );

    it("keeps the Vault and AWS settings to the global kms.json", () => {
        for (const name of ["VAULT_ADDR", "VAULT_TOKEN", "AWS_REGION"]) {
            expect(refusedConfigVariable(name, "global")).toBeUndefined();
            for (const scope of TENANT_SCOPES) {
                expect(refusedConfigVariable(name, scope, ACME)).toContain(
                    "only the global kms.json",
                );
            }
        }
    });

    it("lets every file use the built-in variables, PUBLIC_URL", () => {
        expect(builtInTenantVariables()).toEqual(["PUBLIC_URL"]);
        // The list the CLI and removed-settings.ts use, from the package.
        expect([...BUILT_IN_TENANT_VARIABLES].sort()).toEqual(
            builtInTenantVariables(),
        );
        for (const scope of ["global", ...TENANT_SCOPES] as const) {
            expect(refusedConfigVariable("PUBLIC_URL", scope)).toBeUndefined();
        }
    });

    it("lets the global files use the operator's own variables", () => {
        for (const name of ["MY_TOKEN", "AWS_SECRET_ACCESS_KEY"]) {
            expect(refusedConfigVariable(name, "global")).toBeUndefined();
        }
    });

    it.each(TENANT_SCOPES)(
        "refuses every other variable in a %s file and names the tenant's prefix",
        (scope) => {
            for (const name of [
                "MY_TOKEN",
                "AZURE_TENANT_ID",
                "MY_AWS_SECRET_ACCESS_KEY",
                "EUDIPLO_OTHER__TOKEN",
                "EUDIPLO_ACME_TOKEN",
            ]) {
                const reason = refusedConfigVariable(name, scope, ACME);
                expect(reason).toContain(
                    `\${${name}} is not available to tenant 'acme'`,
                );
                expect(reason).toContain(
                    "the variables starting with EUDIPLO_ACME__",
                );
                expect(reason).toContain(
                    `for example to EUDIPLO_ACME__${name}`,
                );
            }
        },
    );

    it.each(TENANT_SCOPES)(
        "refuses the cloud credentials of the instance in a %s file",
        (scope) => {
            for (const name of CLOUD_CREDENTIAL_VARIABLES.keys()) {
                expect(refusedConfigVariable(name, scope, ACME)).toContain(
                    `\${${name}} is not available to tenant 'acme'`,
                );
            }
        },
    );

    it.each(TENANT_SCOPES)(
        "lets a %s file use the variables of its tenant's prefix",
        (scope) => {
            for (const name of ["EUDIPLO_ACME__SHOP_URL", "EUDIPLO_ACME__X"]) {
                expect(
                    refusedConfigVariable(name, scope, ACME),
                ).toBeUndefined();
            }
            // Another tenant's prefix is not the tenant's own.
            expect(
                refusedConfigVariable("EUDIPLO_ACME__SHOP_URL", scope, {
                    id: "other",
                    prefix: "EUDIPLO_OTHER__",
                }),
            ).toBeDefined();
            // A prefix never opens EUDIPLO's own settings.
            expect(
                refusedConfigVariable("MASTER_SECRET", scope, ACME),
            ).toContain("setting of EUDIPLO itself");
        },
    );

    it.each(TENANT_SCOPES)(
        "lets a %s file of a tenant without a prefix, or without a tenant, use only the built-in variables",
        (scope) => {
            const none = { id: "acme-shop", prefix: undefined };
            expect(
                refusedConfigVariable("EUDIPLO_ACME_SHOP__X", scope, none),
            ).toContain("which has no variables of its own");
            expect(
                refusedConfigVariable("PUBLIC_URL", scope, none),
            ).toBeUndefined();
            expect(refusedConfigVariable("EUDIPLO_ACME__X", scope)).toContain(
                "is not available to tenant '(unknown)'",
            );
            expect(refusedConfigVariable("PUBLIC_URL", scope)).toBeUndefined();
        },
    );
});
