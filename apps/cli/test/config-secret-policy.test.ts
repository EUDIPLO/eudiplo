import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    type ConfigResourceKind,
    schemaUrl,
} from "@eudiplo/config-format/config-format.js";
import { describe, expect, it } from "vitest";
import { runCli } from "../src/runtime.js";
import type { CommandContext } from "../src/types.js";

const vaultSource = {
    vault: {
        address: "https://vault.example",
        auth: { method: "token" },
        mounts: { kv: { version: 2 } },
    },
};

describe("eudiplo config validate: secret references against the secret policy", () => {
    it("passes a reference to the tenant's own variables without a grant or a policy file", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeWebhook(cwd, "acme", "${env:EUDIPLO_ACME__SHOP_KEY}");

        const code = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(output.stdout).toContain("PASS acme");
        expect(code).toBe(0);
    });

    it("reports a reference outside the tenant's variables, with the backend's reason", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeWebhook(cwd, "acme", "${env:SHOP_KEY}");
        await writePolicy(cwd, {});

        const code = await runCli(
            ["config", "validate", "tenant", join(cwd, "acme")],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain("webhook-endpoints/shop.json");
        expect(output.stdout).toContain(
            "auth.config.value: ${env:SHOP_KEY} is refused: no grant of tenant 'acme' covers it; name a variable starting with EUDIPLO_ACME__, which is the tenant's own",
        );
    });

    it("refuses a reference to the variables of another prefix, even one that starts like the tenant's", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        // The prefix of a tenant acme-shop, not of acme.
        await writeWebhook(cwd, "acme", "${env:EUDIPLO_ACME_SHOP__KEY}");

        const code = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain(
            "${env:EUDIPLO_ACME_SHOP__KEY} is refused: no grant of tenant 'acme' covers it",
        );
    });

    it("reads a whole ${NAME} in a client secret as the reference ${env:NAME} and checks it", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeClient(cwd, "acme", "${SHOP_SECRET}");

        const refused = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(refused).toBe(1);
        expect(output.stdout).toContain(
            "${env:SHOP_SECRET} is refused: no grant of tenant 'acme' covers it; name a variable starting with EUDIPLO_ACME__",
        );

        // A reference is read when it is used: the variable need not be set.
        await writeClient(cwd, "acme", "${EUDIPLO_ACME__SHOP_SECRET}");
        output.stdout = "";
        const passed = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(output.stdout).toContain("PASS acme");
        expect(passed).toBe(0);
    });

    it("refuses ${NAME:default} in a secret field", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeWebhook(cwd, "acme", "${EUDIPLO_ACME__SHOP_KEY:fallback}");

        const code = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain(
            "${EUDIPLO_ACME__SHOP_KEY} in a secret field is read when it is used and has no default; set EUDIPLO_ACME__SHOP_KEY instead of a default, or write the value",
        );
        expect(output.stdout).not.toContain("fallback");
    });

    it("refuses a vault reference when the policy configures no vault source", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeWebhook(cwd, "acme", "${vault:kv/acme/shop#key}");
        await writePolicy(cwd, {});

        const code = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain(
            "the source 'vault' is not configured on this instance",
        );
    });

    it("checks vault references against the mounts and grants of the policy", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeWebhook(cwd, "acme", "${vault:kv/tenants/acme/shop#key}");
        await writePolicy(cwd, {
            sources: vaultSource,
            tenants: { "*": { vault: ["kv/tenants/{tenant}/"] } },
        });

        const code = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(output.stdout).toContain("PASS acme");
        expect(code).toBe(0);
    });

    it("keeps a secret of kms.json to its credentials, as the backend does", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeTenantKms(cwd, "acme", "${env:EUDIPLO_ACME__KMS_TOKEN}");
        await writeWebhook(cwd, "acme", "${env:EUDIPLO_ACME__KMS_TOKEN}");

        const code = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain(
            "${env:EUDIPLO_ACME__KMS_TOKEN} is refused: tenant 'acme' keeps it to the fields of KmsConfig, not WebhookEndpoint:auth.config.value",
        );
        expect(output.stdout).not.toContain("kms.json\n");
    });

    it("reports a malformed reference without its text", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeWebhook(cwd, "acme", "${env:not-a-name}");
        await writePolicy(cwd, {});

        const code = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain("a malformed env reference");
        expect(output.stdout).not.toContain("not-a-name");
    });

    it("checks the global kms.json against the instance grants", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeGlobalKms(cwd, "${env:OPERATOR_VAULT_TOKEN}");
        await writePolicy(cwd, { instance: { env: ["OTHER_*"] } });

        const refused = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(refused).toBe(1);
        expect(output.stdout).toContain("FAIL instance (global kms.json)");
        expect(output.stdout).toContain(
            "providers[0].vaultToken: ${env:OPERATOR_VAULT_TOKEN} is refused: no grant of the instance covers it",
        );
        expect(output.stdout).toContain("in the global kms.json.");

        await writePolicy(cwd, { instance: { env: ["OPERATOR_*"] } });
        output.stdout = "";
        const passed = await runCli(
            ["config", "validate", "tenants", cwd, "--format", "json"],
            context,
        );

        expect(passed).toBe(0);
        const report = JSON.parse(output.stdout);
        expect(report.instance).toEqual({ valid: true, errors: [] });
        expect(
            report.tenants.map((tenant: { id: string }) => tenant.id),
        ).toEqual(["acme"]);
    });

    it("checks references as an instance without a policy file does with --no-secret-policy", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeWebhook(cwd, "acme", "${vault:kv/tenants/acme/shop#key}");
        // Ignored: the instance has no policy file.
        await writePolicy(cwd, {
            sources: vaultSource,
            tenants: { "*": { vault: ["kv/tenants/{tenant}/"] } },
        });

        const refused = await runCli(
            ["config", "validate", "tenants", cwd, "--no-secret-policy"],
            context,
        );

        expect(refused).toBe(1);
        expect(output.stdout).toContain(
            "the source 'vault' is not configured on this instance",
        );

        // The tenant's own variables need no policy file.
        await writeWebhook(cwd, "acme", "${env:EUDIPLO_ACME__SHOP_KEY}");
        output.stdout = "";
        const passed = await runCli(
            ["config", "validate", "tenants", cwd, "--no-secret-policy"],
            context,
        );

        expect(output.stdout).toContain("PASS acme");
        expect(passed).toBe(0);
    });

    it.each([
        [
            "an env grant to a tenant",
            { tenants: { acme: { env: ["SHOP_*"] } } },
            "tenants.acme.env: a tenant's variables are those starting with EUDIPLO_<TENANT>__ and need no grant; rename the variables and remove this list",
        ],
        [
            "an instance grant inside a tenant's variables",
            { instance: { env: ["EUDIPLO_ACME__*"] } },
            "instance.env: 'EUDIPLO_ACME__*': lies inside the variables of a tenant (EUDIPLO_<TENANT>__), which that tenant can name; use a name outside them",
        ],
    ])(
        "stops on grants the backend refuses: %s",
        async (_name, policy, message) => {
            const { context, output, cwd } = await createContext();
            await writeTenant(cwd, "acme");
            await writePolicy(cwd, policy);

            const code = await runCli(
                ["config", "validate", "tenants", cwd],
                context,
            );

            expect(code).not.toBe(0);
            expect(output.stderr).toContain(message);
        },
    );
});

describe("eudiplo config validate: reports with the global kms.json", () => {
    it("counts the global kms.json in the JSON summary and the text summary", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeWebhook(cwd, "acme", "${env:SHOP_KEY}");
        await writeGlobalKms(cwd, "${env:OPERATOR_VAULT_TOKEN}");
        await writePolicy(cwd, {});

        expect(
            await runCli(["config", "validate", "tenants", cwd], context),
        ).toBe(1);
        expect(output.stdout).toContain(
            "Validation failed: 2 error(s) in 1 tenant(s) and the global kms.json.",
        );

        await writeWebhook(cwd, "acme", "${env:EUDIPLO_ACME__KEY}");
        output.stdout = "";
        expect(
            await runCli(
                ["config", "validate", "tenants", cwd, "--format", "json"],
                context,
            ),
        ).toBe(1);
        const report = JSON.parse(output.stdout);
        expect(report.valid).toBe(false);
        expect(report.instance.errors).toHaveLength(1);
        expect(report.summary.errors).toBe(1);
    });

    it("reports a global kms.json that is no JSON without its text", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeFile(
            join(cwd, "kms.json"),
            '{"pin": "s3cr3t-value"',
            "utf8",
        );
        await writePolicy(cwd, {});

        const code = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain("FAIL instance (global kms.json)");
        expect(output.stdout).toContain("Invalid JSON");
        expect(output.stdout).not.toContain("s3cr3t-value");
    });
});

describe("eudiplo config secret-policy suggest", () => {
    it("suggests the grants and renames a folder needs and merges the grants with --write", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme", "${SHOP_NAME}");
        await writeWebhook(cwd, "acme", "${env:SHOP_KEY}");
        // A whole ${NAME} in a secret field is the reference ${env:NAME}.
        await writeClient(cwd, "acme", "${CLIENT_SECRET}");
        await writeTenant(cwd, "beta");
        await writeWebhook(cwd, "beta", "${vault:kv/tenants/beta/shop#key}");
        await writeGlobalKms(cwd, "${vault:kv/operator/kms#token}");
        const existing = { sources: vaultSource };
        await writePolicy(cwd, existing);

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd],
            context,
        );

        // The renames are left to the operator.
        expect(code).toBe(1);
        expect(output.stdout).toContain(
            "Rename these variables to the tenant's own, which need no grant",
        );
        expect(output.stdout).toContain(
            "  CLIENT_SECRET -> EUDIPLO_ACME__CLIENT_SECRET  (acme/clients/shop.json)",
        );
        expect(output.stdout).toContain(
            "  SHOP_KEY -> EUDIPLO_ACME__SHOP_KEY  (acme/webhook-endpoints/shop.json)",
        );
        expect(output.stdout).toContain(
            "  SHOP_NAME -> EUDIPLO_ACME__SHOP_NAME  (acme/info.json)",
        );
        expect(output.stdout).toContain(
            '+ tenants.beta.vault: "kv/tenants/beta/shop#key"',
        );
        expect(output.stdout).toContain(
            '+ instance.vault: "kv/operator/kms#token"  (kms.json)',
        );
        // No env grants for a tenant, and no templates.
        expect(output.stdout).not.toContain("+ tenants.acme");
        expect(output.stdout).not.toContain("templates");
        expect(output.stdout).toContain("Run with --write");
        expect(await readPolicy(cwd)).toEqual(existing);

        output.stdout = "";
        expect(
            await runCli(
                ["config", "secret-policy", "suggest", cwd, "--write"],
                context,
            ),
        ).toBe(1);
        expect(output.stdout).toContain("Added 2 entries");
        expect(await readPolicy(cwd)).toEqual({
            ...existing,
            tenants: { beta: { vault: ["kv/tenants/beta/shop#key"] } },
            instance: { vault: ["kv/operator/kms#token"] },
        });

        // With the variables renamed, the folder passes the policy it wrote.
        await writeTenant(cwd, "acme", "${EUDIPLO_ACME__SHOP_NAME}");
        await writeWebhook(cwd, "acme", "${env:EUDIPLO_ACME__SHOP_KEY}");
        await writeClient(cwd, "acme", "${EUDIPLO_ACME__CLIENT_SECRET}");
        context.env.EUDIPLO_ACME__SHOP_NAME = "Shop";
        output.stdout = "";
        const validated = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );
        expect(output.stdout).toContain("No errors found.");
        expect(validated).toBe(0);

        output.stdout = "";
        expect(
            await runCli(
                ["config", "secret-policy", "suggest", cwd, "--write"],
                context,
            ),
        ).toBe(0);
        expect(output.stdout).toContain("The policy already grants");
    });

    it("reports the renames in its JSON output", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme", "${SHOP_NAME}");
        await writeWebhook(cwd, "acme", "${env:SHOP_KEY}");
        await writeTenant(cwd, "beta");
        await writeWebhook(cwd, "beta", "${env:SHOP_KEY}");

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        const report = JSON.parse(output.stdout);
        expect(report.add).toEqual({ grants: [] });
        expect(report.renames).toEqual([
            {
                tenant: "acme",
                variable: "SHOP_KEY",
                rename: "EUDIPLO_ACME__SHOP_KEY",
                files: ["acme/webhook-endpoints/shop.json"],
            },
            {
                tenant: "acme",
                variable: "SHOP_NAME",
                rename: "EUDIPLO_ACME__SHOP_NAME",
                files: ["acme/info.json"],
            },
            {
                tenant: "beta",
                variable: "SHOP_KEY",
                rename: "EUDIPLO_BETA__SHOP_KEY",
                files: ["beta/webhook-endpoints/shop.json"],
            },
        ]);
        expect(report.problems).toEqual([]);
        expect(report.written).toBe(false);
    });

    it("creates secret-policy.json when the folder has none", async () => {
        const { context, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeWebhook(cwd, "acme", "${env:EUDIPLO_ACME__SHOP_KEY}");
        await writeGlobalKms(cwd, "${env:OPERATOR_VAULT_TOKEN}");

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd, "--write"],
            context,
        );

        expect(code).toBe(0);
        expect(await readPolicy(cwd)).toEqual({
            instance: { env: ["OPERATOR_VAULT_TOKEN"] },
        });
    });

    it("lists what grants cannot fix and exits with 1", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeWebhook(cwd, "acme", "${env:EUDIPLO_ACME__SHOP_KEY}");
        await writeTenant(cwd, "gamma");
        await writeWebhook(cwd, "gamma", "${vault:kv/gamma/shop#key}");
        await writeGlobalKms(cwd, "${env:OPERATOR_VAULT_TOKEN}");

        const code = await runCli(
            [
                "config",
                "secret-policy",
                "suggest",
                cwd,
                "--write",
                "--format",
                "json",
            ],
            context,
        );

        expect(code).toBe(1);
        const report = JSON.parse(output.stdout);
        // No vault grant without a vault source; the merged check reports it.
        expect(report.problems).toEqual([
            expect.objectContaining({
                file: "gamma/webhook-endpoints/shop.json",
                message: expect.stringContaining(
                    "the source 'vault' is not configured on this instance",
                ),
            }),
        ]);
        expect(
            report.add.grants.map(
                (grant: { scope: string; pattern: string }) =>
                    `${grant.scope}:${grant.pattern}`,
            ),
        ).toEqual(["instance:OPERATOR_VAULT_TOKEN"]);
        expect(report.written).toBe(true);
    });

    it("reports tenant folders whose IDs map to the same prefix and suggests no rename for them", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "a-b");
        await writeWebhook(cwd, "a-b", "${env:SHOP_KEY}");
        await writeTenant(cwd, "a_b");

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        const report = JSON.parse(output.stdout);
        expect(report.renames).toEqual([]);
        expect(report.problems).toContainEqual({
            file: "a-b, a_b",
            message:
                "the tenant IDs a-b and a_b map to the same variable prefix EUDIPLO_A_B__, so neither can name environment variables; rename a tenant folder",
        });
    });

    it("reports the vault source a reference needs", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "gamma");
        await writeWebhook(cwd, "gamma", "${vault:kv/gamma/shop#key}");

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain(
            "gamma/webhook-endpoints/shop.json auth.config.value: ${vault:kv/gamma/shop#key} is refused: the source 'vault' is not configured on this instance",
        );
    });
});

describe("eudiplo config secret-policy suggest: what it leaves to the operator", () => {
    it("suggests the tenant's own variable, not a grant, for a cloud credential of the instance", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme", "${AWS_ACCESS_KEY_ID}");
        await writeWebhook(cwd, "acme", "${AWS_SECRET_ACCESS_KEY}");

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd, "--write"],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).not.toContain("+ tenants.acme");
        expect(output.stdout).toContain(
            "  AWS_ACCESS_KEY_ID -> EUDIPLO_ACME__AWS_ACCESS_KEY_ID  (acme/info.json)",
        );
        expect(output.stdout).toContain(
            "  AWS_SECRET_ACCESS_KEY -> EUDIPLO_ACME__AWS_SECRET_ACCESS_KEY  (acme/webhook-endpoints/shop.json)",
        );
        expect(existsSync(join(cwd, "secret-policy.json"))).toBe(false);
    });

    it("suggests no tenant grant for a secret of the instance", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeWebhook(cwd, "acme", "${vault:kv/operator/token#key}");
        await writeTenant(cwd, "beta");
        await writeWebhook(cwd, "beta", "${vault:kv/operator/pin#key}");
        await writeGlobalKms(cwd, "${vault:kv/operator/token#key}");
        await writePolicy(cwd, {
            sources: vaultSource,
            instance: { vault: ["kv/operator/"] },
        });

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        const report = JSON.parse(output.stdout);
        expect(report.add.grants).toEqual([]);
        expect(
            report.problems.map(
                (problem: { file: string; message: string }) =>
                    `${problem.file}: ${problem.message.split(";")[0]}`,
            ),
        ).toEqual([
            "acme/webhook-endpoints/shop.json: ${vault:kv/operator/token#key} is a secret of the instance",
            "beta/webhook-endpoints/shop.json: ${vault:kv/operator/pin#key} is a secret of the instance",
        ]);
    });

    it("suggests no tenant grant for a secret the global kms.json names", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeWebhook(cwd, "acme", "${vault:kv/operator/kms#token}");
        await writeGlobalKms(cwd, "${vault:kv/operator/kms#token}");
        await writePolicy(cwd, { sources: vaultSource });

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        const report = JSON.parse(output.stdout);
        expect(
            report.add.grants.map(
                (grant: { scope: string; pattern: string }) =>
                    `${grant.scope}:${grant.pattern}`,
            ),
        ).toEqual(["instance:kv/operator/kms#token"]);
        expect(report.problems).toEqual([
            expect.objectContaining({
                file: "acme/webhook-endpoints/shop.json",
                message: expect.stringContaining(
                    "${vault:kv/operator/kms#token} is a secret of the instance",
                ),
            }),
        ]);
    });

    it("checks only the references of the global kms.json, not its placeholders", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeGlobalKms(cwd, "${UNSET_VAULT_TOKEN}");
        await writePolicy(cwd, {});

        const code = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(output.stdout).toContain("PASS instance (global kms.json)");
        expect(code).toBe(0);
    });

    it("reports a secret that the tenant's kms.json keeps to its credentials", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeTenantKms(cwd, "acme", "${env:EUDIPLO_ACME__KMS_TOKEN}");
        await writeWebhook(cwd, "acme", "${env:EUDIPLO_ACME__KMS_TOKEN}");

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd],
            context,
        );

        expect(code).toBe(1);
        // The tenant's own variable needs no grant.
        expect(output.stdout).not.toContain("+ tenants.acme");
        expect(output.stdout).toContain(
            "acme/webhook-endpoints/shop.json auth.config.value: ${env:EUDIPLO_ACME__KMS_TOKEN} is refused: tenant 'acme' keeps it to the fields of KmsConfig",
        );
    });

    it("suggests no rename for a placeholder in a kms.json identifier", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeJson(join(cwd, "acme", "kms.json"), {
            providers: [{ id: "${KMS_ID}", type: "db" }],
        });

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).not.toContain("KMS_ID ->");
        expect(output.stdout).toContain(
            "acme/kms.json providers[0].id: the identifiers of a tenant kms.json cannot hold a placeholder",
        );
    });

    it("skips folders that are no tenant IDs", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "Not_A_Tenant");
        await writeWebhook(cwd, "Not_A_Tenant", "${env:SHOP_KEY}");

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd, "--write"],
            context,
        );

        expect(code).toBe(0);
        expect(output.stdout).toContain("The policy already grants");
        expect(existsSync(join(cwd, "secret-policy.json"))).toBe(false);
    });

    it.each([[{ templates: [] }], [{ templates: { tenant: ["SHOP_*"] } }]])(
        "stops on an existing policy the backend refuses, without changing it: %j",
        async (policy) => {
            const { context, output, cwd } = await createContext();
            await writeTenant(cwd, "acme");
            await writeWebhook(cwd, "acme", "${env:EUDIPLO_ACME__SHOP_KEY}");
            await writePolicy(cwd, policy);

            const code = await runCli(
                ["config", "secret-policy", "suggest", cwd, "--write"],
                context,
            );

            expect(code).not.toBe(0);
            expect(output.stderr).toContain(
                `Secret policy file ${join(cwd, "secret-policy.json")}: templates: templates.tenant was removed: the files of a tenant folder may name PUBLIC_URL and the variables starting with EUDIPLO_<TENANT>__ without a grant; rename the variables and remove templates`,
            );
            expect(await readPolicy(cwd)).toEqual(policy);
        },
    );

    it("stops on an existing env grant to a tenant, without changing it", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeWebhook(cwd, "acme", "${env:ACME_SHOP_KEY}");
        const policy = { tenants: { acme: { env: ["ACME_*"] } } };
        await writePolicy(cwd, policy);

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd, "--write"],
            context,
        );

        expect(code).not.toBe(0);
        expect(output.stderr).toContain(
            "tenants.acme.env: a tenant's variables are those starting with EUDIPLO_<TENANT>__ and need no grant",
        );
        expect(await readPolicy(cwd)).toEqual(policy);
    });

    it("reports a folder file that is no JSON without its text", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await mkdir(join(cwd, "acme", "clients"), { recursive: true });
        await writeFile(
            join(cwd, "acme", "clients", "broken.json"),
            '{"secret": "s3cr3t-value"',
            "utf8",
        );

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        expect(JSON.parse(output.stdout).problems).toEqual([
            {
                file: "acme/clients/broken.json",
                message: "Invalid JSON; run eudiplo config validate",
            },
        ]);
        expect(output.stdout).not.toContain("s3cr3t-value");
    });
});

async function writeJson(path: string, payload: unknown): Promise<void> {
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, JSON.stringify(payload, null, 2), "utf8");
}

const document = (kind: ConfigResourceKind, spec: unknown) => ({
    $schema: schemaUrl(kind),
    metadata: { generation: 1 },
    spec,
});

async function writeTenant(
    root: string,
    tenantId: string,
    name = "Tenant",
): Promise<void> {
    await writeJson(
        join(root, tenantId, "info.json"),
        document("Tenant", { name }),
    );
}

async function writeWebhook(
    root: string,
    tenantId: string,
    value: string,
): Promise<void> {
    await writeJson(
        join(root, tenantId, "webhook-endpoints", "shop.json"),
        document("WebhookEndpoint", {
            id: "shop",
            name: "Shop",
            url: "https://shop.example/hook",
            auth: {
                type: "apiKey",
                config: { headerName: "x-api-key", value },
            },
        }),
    );
}

async function writeClient(
    root: string,
    tenantId: string,
    secret: string,
): Promise<void> {
    await writeJson(
        join(root, tenantId, "clients", "shop.json"),
        document("Client", {
            clientId: "shop",
            secret,
            roles: ["issuance:manage"],
        }),
    );
}

const vaultProvider = (vaultToken: string) => ({
    providers: [
        {
            id: "vault",
            type: "vault",
            vaultUrl: "https://vault.example",
            vaultToken,
        },
    ],
});

async function writeTenantKms(
    root: string,
    tenantId: string,
    vaultToken: string,
): Promise<void> {
    await writeJson(
        join(root, tenantId, "kms.json"),
        vaultProvider(vaultToken),
    );
}

async function writeGlobalKms(root: string, vaultToken: string): Promise<void> {
    await writeJson(join(root, "kms.json"), vaultProvider(vaultToken));
}

async function writePolicy(root: string, policy: unknown): Promise<void> {
    await writeJson(join(root, "secret-policy.json"), policy);
}

async function readPolicy(root: string): Promise<unknown> {
    return JSON.parse(await readFile(join(root, "secret-policy.json"), "utf8"));
}

async function createContext(): Promise<{
    context: CommandContext;
    output: { stdout: string; stderr: string };
    cwd: string;
}> {
    const cwd = await mkdtemp(join(tmpdir(), "eudiplo-cli-secret-policy-"));
    const output = { stdout: "", stderr: "" };
    const context: CommandContext = {
        cwd,
        installationMethod: "npm",
        env: { PATH: process.env.PATH },
        stdout: {
            write(chunk: string | Uint8Array) {
                output.stdout += String(chunk);
                return true;
            },
        },
        stderr: {
            write(chunk: string | Uint8Array) {
                output.stderr += String(chunk);
                return true;
            },
        },
        fetch,
    };
    return { context, output, cwd };
}
