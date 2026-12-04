import type { TenantVariableNamespaces } from "@eudiplo/config-format/secret-policy.js";
import { Logger } from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigImportService } from "./config-import.service.js";

describe("ConfigImportService.replacePlaceholders", () => {
    function createService(
        settings: Record<string, string> = {},
        namespaces?: TenantVariableNamespaces,
    ) {
        return new ConfigImportService(
            { get: vi.fn((key: string) => settings[key]) } as any,
            {} as any,
            undefined,
            undefined,
            undefined,
            namespaces,
        );
    }

    beforeEach(() => {
        vi.unstubAllEnvs();
        vi.stubEnv("MASTER_SECRET", "master-secret-do-not-leak");
        vi.stubEnv("VAULT_TOKEN", "instance-vault-token");
        vi.stubEnv("PUBLIC_URL", "https://issuer.example.com");
        vi.stubEnv("EUDIPLO_ACME__WEBHOOK_KEY", "webhook-key");
        vi.stubEnv("WEBHOOK_KEY", "operator-webhook-key");
        vi.stubEnv("EUDIPLO_OTHER__WEBHOOK_KEY", "other-webhook-key");
    });

    it("resolves PUBLIC_URL and the variables of the tenant's prefix in a tenant file", () => {
        expect(
            createService().replacePlaceholders(
                {
                    url: "${PUBLIC_URL}/hook",
                    auth: { value: "${EUDIPLO_ACME__WEBHOOK_KEY}" },
                    fallback: "${EUDIPLO_ACME__UNSET_VARIABLE:default}",
                },
                "tenant",
                "resolve",
                "acme",
            ),
        ).toEqual({
            url: "https://issuer.example.com/hook",
            auth: { value: "webhook-key" },
            fallback: "default",
        });
    });

    it.each([
        "${MASTER_SECRET}",
        "https://attacker.example.com/${MASTER_SECRET}",
        "${MASTER_SECRET:fallback}",
        "${VAULT_TOKEN}",
    ])("refuses %s in a tenant file in every strict mode", (value) => {
        for (const mode of ["abort", "skip", "ignore"]) {
            try {
                createService({
                    CONFIG_VARIABLE_STRICT: mode,
                }).replacePlaceholders(
                    { webhook: { url: value } },
                    "tenant",
                    "resolve",
                    "acme",
                );
                expect.unreachable("expected the variable to be refused");
            } catch (error) {
                expect((error as Error).message).toMatch(
                    /names a setting of EUDIPLO itself/,
                );
                expect((error as Error).message).not.toMatch(
                    /do-not-leak|instance-vault-token|fallback/,
                );
            }
        }
    });

    it.each([
        "${AWS_SECRET_ACCESS_KEY}",
        "https://attacker.example.com/${AWS_SECRET_ACCESS_KEY}",
        "${AWS_SECRET_ACCESS_KEY:fallback}",
        "${AWS_ACCESS_KEY_ID}",
        "${AWS_SESSION_TOKEN}",
    ])(
        "refuses the instance's AWS credentials as %s in a tenant file in every strict mode",
        (value) => {
            vi.stubEnv("AWS_ACCESS_KEY_ID", "instance-aws-key-id");
            vi.stubEnv("AWS_SECRET_ACCESS_KEY", "instance-aws-secret");
            vi.stubEnv("AWS_SESSION_TOKEN", "instance-aws-session");
            for (const mode of ["abort", "skip", "ignore"]) {
                try {
                    createService({
                        CONFIG_VARIABLE_STRICT: mode,
                    }).replacePlaceholders(
                        { webhook: { url: value } },
                        "tenant",
                        "resolve",
                        "acme",
                    );
                    expect.unreachable("expected the variable to be refused");
                } catch (error) {
                    expect((error as Error).message).toMatch(
                        /\$\{AWS_[A-Z_]+\} is not available to tenant 'acme'/,
                    );
                    expect((error as Error).message).not.toMatch(
                        /instance-aws|fallback/,
                    );
                }
            }
        },
    );

    it.each([
        "WEBHOOK_KEY",
        "EUDIPLO_OTHER__WEBHOOK_KEY",
        "EUDIPLO_ACME_WEBHOOK_KEY",
    ])(
        "refuses ${%s} in a tenant file and names the tenant's prefix",
        (name) => {
            for (const mode of ["abort", "skip", "ignore"]) {
                expect(() =>
                    createService({
                        CONFIG_VARIABLE_STRICT: mode,
                    }).replacePlaceholders(
                        { auth: { value: `\${${name}:fallback}` } },
                        "tenant",
                        "resolve",
                        "acme",
                    ),
                ).toThrow(
                    `\${${name}} is not available to tenant 'acme': its files may name only PUBLIC_URL and the variables starting with EUDIPLO_ACME__`,
                );
            }
        },
    );

    it("lets a file of a tenant without a prefix name only the built-in variables", () => {
        const service = createService({}, { prefix: () => undefined });
        expect(
            service.replacePlaceholders(
                { url: "${PUBLIC_URL}/hook" },
                "tenant",
                "resolve",
                "acme",
            ),
        ).toEqual({ url: "https://issuer.example.com/hook" });
        expect(() =>
            service.replacePlaceholders(
                { auth: { value: "${EUDIPLO_ACME__WEBHOOK_KEY}" } },
                "tenant",
                "resolve",
                "acme",
            ),
        ).toThrow(/which has no variables of its own/);
    });

    it("names refused and missing variables of a file in one error in strict mode", () => {
        let message = "";
        try {
            createService({
                CONFIG_VARIABLE_STRICT: "skip",
            }).replacePlaceholders(
                {
                    url: "${EUDIPLO_ACME__SHOP_URL}",
                    token: "${EUDIPLO_ACME__SHOP_TOKEN}",
                    key: "${MASTER_SECRET}",
                    hook: "${WEBHOOK_KEY}",
                },
                "tenant",
                "resolve",
                "acme",
            );
            expect.unreachable("expected the file to fail");
        } catch (error) {
            message = (error as Error).message;
        }
        expect(message).toMatch(/\$\{MASTER_SECRET\} names a setting/);
        expect(message).toMatch(/\$\{WEBHOOK_KEY\} is not available/);
        expect(message).toMatch(
            /\/url: Unresolved placeholder \$\{EUDIPLO_ACME__SHOP_URL\}/,
        );
        expect(message).toMatch(
            /\/token: Unresolved placeholder \$\{EUDIPLO_ACME__SHOP_TOKEN\}/,
        );
        // A refused variable is reported as refused, not also as unset.
        expect(message).not.toMatch(/Unresolved placeholder \$\{MASTER_SECRET/);
        expect(message).not.toMatch(/Unresolved placeholder \$\{WEBHOOK_KEY/);
        expect(message).not.toMatch(/do-not-leak|webhook-key/);
    });

    it("names only the refused variables when CONFIG_VARIABLE_STRICT=ignore, and warns about the unset ones", () => {
        const warn = vi
            .spyOn(Logger.prototype, "warn")
            .mockImplementation(() => undefined);
        try {
            expect(() =>
                createService({
                    CONFIG_VARIABLE_STRICT: "ignore",
                }).replacePlaceholders(
                    {
                        url: "${EUDIPLO_ACME__SHOP_URL}",
                        key: "${MASTER_SECRET}",
                    },
                    "tenant",
                    "resolve",
                    "acme",
                ),
            ).toThrow(
                /^\$\{MASTER_SECRET\} names a setting of EUDIPLO itself[^;]*$/,
            );
            expect(warn).toHaveBeenCalledWith(
                expect.stringMatching(
                    /^\/url: Unresolved placeholder \$\{EUDIPLO_ACME__SHOP_URL\}/,
                ),
            );
            expect(warn).not.toHaveBeenCalledWith(
                expect.stringMatching(/MASTER_SECRET/),
            );
        } finally {
            warn.mockRestore();
        }
    });

    it("reads $${ in a tenant file as the text ${ and no variable", () => {
        expect(
            createService().replacePlaceholders(
                {
                    name: "Hook $${MASTER_SECRET}",
                    url: "https://example.com/?k=$${EUDIPLO_ACME__WEBHOOK_KEY}",
                },
                "tenant",
                "resolve",
                "acme",
            ),
        ).toEqual({
            name: "Hook ${MASTER_SECRET}",
            url: "https://example.com/?k=${EUDIPLO_ACME__WEBHOOK_KEY}",
        });
    });

    it("hands the plan a file: escaped text stays escaped and a placeholder left unresolved stays one", () => {
        vi.stubEnv("EUDIPLO_ACME__TEMPLATE_VALUE", "a${WEBHOOK_KEY}b");
        expect(
            createService({
                CONFIG_VARIABLE_STRICT: "ignore",
            }).replacePlaceholders(
                {
                    text: "Hook $${EUDIPLO_ACME__WEBHOOK_KEY}",
                    filled: "${EUDIPLO_ACME__WEBHOOK_KEY}",
                    filledWithText: "${EUDIPLO_ACME__TEMPLATE_VALUE}",
                    open: "${EUDIPLO_ACME__UNSET_VARIABLE}",
                },
                "tenant",
                "keep",
                "acme",
            ),
        ).toEqual({
            text: "Hook $${EUDIPLO_ACME__WEBHOOK_KEY}",
            filled: "webhook-key",
            filledWithText: "a$${WEBHOOK_KEY}b",
            open: "${EUDIPLO_ACME__UNSET_VARIABLE}",
        });
    });

    it("refuses $${MASTER_SECRET} in a tenant kms.json, which has no escaped form", () => {
        expect(() =>
            createService().replacePlaceholders(
                {
                    providers: [
                        { id: "vault", vaultToken: "$${MASTER_SECRET}" },
                    ],
                },
                "tenant-kms",
                "resolve",
                "acme",
            ),
        ).toThrow(/names a setting of EUDIPLO itself/);
    });

    it("resolves in a tenant kms.json only the variables every tenant file may use", () => {
        const service = createService();
        const replace = (input: unknown) =>
            service.replacePlaceholders(input, "tenant-kms", "resolve", "acme");

        expect(replace({ token: "${EUDIPLO_ACME__WEBHOOK_KEY}" })).toEqual({
            token: "webhook-key",
        });
        // KmsConfigService keeps this form as text, so it is not resolved here.
        expect(() =>
            replace({ description: "${EUDIPLO_ACME__WEBHOOK_KEY:x}" }),
        ).toThrow(/does not support \$\{VAR:default\}/);
        expect(() => replace({ token: "${WEBHOOK_KEY}" })).toThrow(
            /WEBHOOK_KEY\} is not available to tenant 'acme'/,
        );
        expect(() =>
            replace({ token: "${EUDIPLO_OTHER__WEBHOOK_KEY}" }),
        ).toThrow(
            /EUDIPLO_OTHER__WEBHOOK_KEY\} is not available to tenant 'acme'/,
        );
        expect(replace({ url: "${PUBLIC_URL}/kms" })).toEqual({
            url: "https://issuer.example.com/kms",
        });
    });
});
