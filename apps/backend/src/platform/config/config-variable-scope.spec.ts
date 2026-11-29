import { BUILT_IN_TENANT_VARIABLES } from "@eudiplo/config-format/tenant-placeholders.js";
import Joi from "joi";
import { describe, expect, it } from "vitest";
import {
    builtInTenantVariables,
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

    it.each(["global", ...TENANT_SCOPES] as const)(
        "refuses EUDIPLO's own settings in a %s file, listed or not",
        (scope) => {
            for (const name of [
                "MASTER_SECRET",
                "AUTH_CLIENT_SECRET",
                "DB_PASSWORD",
                "S3_SECRET_ACCESS_KEY",
                "SECRET_POLICY_FILE",
            ]) {
                expect(refusedConfigVariable(name, scope, [name])).toContain(
                    "setting of EUDIPLO itself",
                );
            }
        },
    );

    it("keeps the Vault and AWS settings to the global kms.json", () => {
        for (const name of ["VAULT_ADDR", "VAULT_TOKEN", "AWS_REGION"]) {
            expect(refusedConfigVariable(name, "global")).toBeUndefined();
            for (const scope of TENANT_SCOPES) {
                expect(refusedConfigVariable(name, scope, [name])).toContain(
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
        "refuses every other variable in a %s file and names both ways out",
        (scope) => {
            for (const name of [
                "MY_TOKEN",
                "AZURE_TENANT_ID",
                "MY_AWS_SECRET_ACCESS_KEY",
            ]) {
                const reason = refusedConfigVariable(name, scope);
                expect(reason).toContain(
                    `\${${name}} is not available to tenants`,
                );
                expect(reason).toContain(`\${env:${name}}`);
                expect(reason).toContain(
                    `list ${name} in templates.tenant of the secret policy`,
                );
            }
        },
    );

    it.each(TENANT_SCOPES)(
        "names the cloud credentials of the instance in a %s file",
        (scope) => {
            for (const [name, provider] of [
                ["AWS_ACCESS_KEY_ID", "AWS"],
                ["AWS_SECRET_ACCESS_KEY", "AWS"],
                ["AWS_SESSION_TOKEN", "AWS"],
                ["AWS_CONTAINER_AUTHORIZATION_TOKEN", "AWS"],
                ["AZURE_CLIENT_SECRET", "Azure"],
                ["AZURE_CLIENT_CERTIFICATE_PASSWORD", "Azure"],
                ["AZURE_PASSWORD", "Azure"],
            ]) {
                const reason = refusedConfigVariable(name, scope);
                expect(reason).toContain(
                    `${provider} credentials of the instance`,
                );
                expect(reason).toContain(`list ${name} by its exact name`);
            }
        },
    );

    it.each(TENANT_SCOPES)(
        "lets templates.tenant of the secret policy add variables to a %s file",
        (scope) => {
            const allowed = [
                "SHOP_*",
                "PARTNER_TOKEN",
                "AWS_SECRET_ACCESS_KEY",
            ];
            expect(
                refusedConfigVariable("SHOP_URL", scope, allowed),
            ).toBeUndefined();
            expect(
                refusedConfigVariable("PARTNER_TOKEN", scope, allowed),
            ).toBeUndefined();
            expect(
                refusedConfigVariable("WEBHOOK_KEY", scope, allowed),
            ).toContain("is not available to tenants");
            expect(
                refusedConfigVariable("PARTNER", scope, allowed),
            ).toBeDefined();
            // A cloud credential only by name, never by a prefix.
            expect(
                refusedConfigVariable("AWS_SECRET_ACCESS_KEY", scope, allowed),
            ).toBeUndefined();
            expect(
                refusedConfigVariable("AWS_SESSION_TOKEN", scope, ["AWS_*"]),
            ).toBeDefined();
            // `*` alone opens every variable but the cloud credentials.
            expect(
                refusedConfigVariable("ANY_VAR", scope, ["*"]),
            ).toBeUndefined();
            expect(
                refusedConfigVariable("AWS_SECRET_ACCESS_KEY", scope, ["*"]),
            ).toBeDefined();
            // An empty list keeps the built-in variables only.
            expect(
                refusedConfigVariable("WEBHOOK_KEY", scope, []),
            ).toBeDefined();
            expect(
                refusedConfigVariable("PUBLIC_URL", scope, []),
            ).toBeUndefined();
        },
    );
});
