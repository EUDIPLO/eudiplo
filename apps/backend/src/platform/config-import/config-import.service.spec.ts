import { Logger } from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigImportService } from "./config-import.service.js";

describe("ConfigImportService.replacePlaceholders", () => {
    function createService(
        settings: Record<string, string> = {},
        templates?: { tenant?: string[] },
    ) {
        return new ConfigImportService(
            { get: vi.fn((key: string) => settings[key]) } as any,
            {} as any,
            undefined,
            undefined,
            undefined,
            templates,
        );
    }

    beforeEach(() => {
        vi.unstubAllEnvs();
        vi.stubEnv("MASTER_SECRET", "master-secret-do-not-leak");
        vi.stubEnv("VAULT_TOKEN", "instance-vault-token");
        vi.stubEnv("PUBLIC_URL", "https://issuer.example.com");
        vi.stubEnv("WEBHOOK_KEY", "webhook-key");
    });

    it("resolves PUBLIC_URL and the variables templates.tenant lists in a tenant file", () => {
        expect(
            createService(
                {},
                { tenant: ["WEBHOOK_*", "UNSET_*"] },
            ).replacePlaceholders({
                url: "${PUBLIC_URL}/hook",
                auth: { value: "${WEBHOOK_KEY}" },
                fallback: "${UNSET_VARIABLE:default}",
            }),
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
                }).replacePlaceholders({ webhook: { url: value } });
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
                    }).replacePlaceholders({ webhook: { url: value } });
                    expect.unreachable("expected the variable to be refused");
                } catch (error) {
                    expect((error as Error).message).toMatch(
                        /AWS credentials of the instance/,
                    );
                    expect((error as Error).message).not.toMatch(
                        /instance-aws|fallback/,
                    );
                }
            }
        },
    );

    it.each([undefined, {}, { tenant: [] }])(
        "refuses every other variable in a tenant file, with the policy %j",
        (templates) => {
            expect(
                createService({}, templates).replacePlaceholders({
                    url: "${PUBLIC_URL}/hook",
                }),
            ).toEqual({ url: "https://issuer.example.com/hook" });
            for (const mode of ["abort", "skip", "ignore"]) {
                expect(() =>
                    createService(
                        { CONFIG_VARIABLE_STRICT: mode },
                        templates,
                    ).replacePlaceholders({
                        auth: { value: "${WEBHOOK_KEY:fallback}" },
                    }),
                ).toThrow(
                    /\$\{WEBHOOK_KEY\} is not available to tenants.*\$\{env:WEBHOOK_KEY\}.*list WEBHOOK_KEY in templates\.tenant/,
                );
            }
        },
    );

    it("names refused and missing variables of a file in one error in strict mode", () => {
        let message = "";
        try {
            createService(
                { CONFIG_VARIABLE_STRICT: "skip" },
                { tenant: ["SHOP_*"] },
            ).replacePlaceholders({
                url: "${SHOP_URL}",
                token: "${SHOP_TOKEN}",
                key: "${MASTER_SECRET}",
                hook: "${WEBHOOK_KEY}",
            });
            expect.unreachable("expected the file to fail");
        } catch (error) {
            message = (error as Error).message;
        }
        expect(message).toMatch(/\$\{MASTER_SECRET\} names a setting/);
        expect(message).toMatch(/\$\{WEBHOOK_KEY\} is not available/);
        expect(message).toMatch(/\/url: Unresolved placeholder \$\{SHOP_URL\}/);
        expect(message).toMatch(
            /\/token: Unresolved placeholder \$\{SHOP_TOKEN\}/,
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
                createService(
                    { CONFIG_VARIABLE_STRICT: "ignore" },
                    { tenant: ["SHOP_*"] },
                ).replacePlaceholders({
                    url: "${SHOP_URL}",
                    key: "${MASTER_SECRET}",
                }),
            ).toThrow(
                /^\$\{MASTER_SECRET\} names a setting of EUDIPLO itself[^;]*$/,
            );
            expect(warn).toHaveBeenCalledWith(
                expect.stringMatching(
                    /^\/url: Unresolved placeholder \$\{SHOP_URL\}/,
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
            createService({}, { tenant: ["WEBHOOK_KEY"] }).replacePlaceholders({
                name: "Hook $${MASTER_SECRET}",
                url: "https://example.com/?k=$${WEBHOOK_KEY}",
            }),
        ).toEqual({
            name: "Hook ${MASTER_SECRET}",
            url: "https://example.com/?k=${WEBHOOK_KEY}",
        });
    });

    it("hands the plan a file: escaped text stays escaped and a placeholder left unresolved stays one", () => {
        vi.stubEnv("TEMPLATE_VALUE", "a${WEBHOOK_KEY}b");
        expect(
            createService(
                { CONFIG_VARIABLE_STRICT: "ignore" },
                { tenant: ["WEBHOOK_KEY", "TEMPLATE_VALUE", "UNSET_VARIABLE"] },
            ).replacePlaceholders(
                {
                    text: "Hook $${WEBHOOK_KEY}",
                    filled: "${WEBHOOK_KEY}",
                    filledWithText: "${TEMPLATE_VALUE}",
                    open: "${UNSET_VARIABLE}",
                },
                "tenant",
                "keep",
            ),
        ).toEqual({
            text: "Hook $${WEBHOOK_KEY}",
            filled: "webhook-key",
            filledWithText: "a$${WEBHOOK_KEY}b",
            open: "${UNSET_VARIABLE}",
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
            ),
        ).toThrow(/names a setting of EUDIPLO itself/);
    });

    it("resolves in a tenant kms.json only the variables every tenant file may use", () => {
        const service = createService({}, { tenant: ["WEBHOOK_KEY"] });

        expect(
            service.replacePlaceholders(
                { token: "${WEBHOOK_KEY}" },
                "tenant-kms",
            ),
        ).toEqual({ token: "webhook-key" });
        // KmsConfigService keeps this form as text, so it is not resolved here.
        expect(() =>
            service.replacePlaceholders(
                { description: "${WEBHOOK_KEY:x}" },
                "tenant-kms",
            ),
        ).toThrow(/does not support \$\{VAR:default\}/);
        vi.stubEnv("OTHER_KEY", "other-key");
        expect(() =>
            service.replacePlaceholders(
                { token: "${OTHER_KEY}" },
                "tenant-kms",
            ),
        ).toThrow(/OTHER_KEY\} is not available to tenants/);
        expect(
            service.replacePlaceholders(
                { url: "${PUBLIC_URL}/kms" },
                "tenant-kms",
            ),
        ).toEqual({ url: "https://issuer.example.com/kms" });
    });
});
