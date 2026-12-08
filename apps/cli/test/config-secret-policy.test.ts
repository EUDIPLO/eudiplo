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

describe("eudiplo config validate: secret references against the secret policy", () => {
    it("passes a reference to the tenant's own variables without a grant or a policy file", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeClient(cwd, "acme", "${env:EUDIPLO_ACME__SHOP_KEY}");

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
        await writeClient(cwd, "acme", "${env:SHOP_KEY}");
        await writePolicy(cwd, {});

        const code = await runCli(
            ["config", "validate", "tenant", join(cwd, "acme")],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain("clients/shop.json");
        expect(output.stdout).toContain(
            "/spec/secret: ${env:SHOP_KEY} is refused: no grant of tenant 'acme' covers it; name a variable starting with EUDIPLO_ACME__, which is the tenant's own",
        );
    });

    it("refuses a reference to the variables of another prefix, even one that starts like the tenant's", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        // The prefix of a tenant acme-shop, not of acme.
        await writeClient(cwd, "acme", "${env:EUDIPLO_ACME_SHOP__KEY}");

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
        await writeClient(cwd, "acme", "${EUDIPLO_ACME__SHOP_KEY:fallback}");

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
        await writeClient(cwd, "acme", "${vault:kv/acme/shop#key}");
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

    it("checks vault references against SECRET_VAULT_MOUNTS and the tenant's own path", async () => {
        const { context, output, cwd } = await createContext();
        context.env.SECRET_VAULT_MOUNTS = "kv:2";
        await writeTenant(cwd, "acme");
        await writeClient(cwd, "acme", "${vault:kv/eudiplo/acme/shop#key}");
        await writePolicy(cwd, {});

        const passed = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(output.stdout).toContain("PASS acme");
        expect(passed).toBe(0);

        await writeClient(cwd, "acme", "${vault:kv/tenants/acme/shop#key}");
        output.stdout = "";
        const refused = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(refused).toBe(1);
        expect(output.stdout).toContain(
            "${vault:kv/tenants/acme/shop#key} is refused: no grant of tenant 'acme' covers it; name a secret below kv/eudiplo/acme/, which is the tenant's own",
        );
    });

    it("keeps a secret of kms.json to its credentials, as the backend does", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeTenantKms(cwd, "acme", "${env:EUDIPLO_ACME__KMS_TOKEN}");
        await writeClient(cwd, "acme", "${env:EUDIPLO_ACME__KMS_TOKEN}");

        const code = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain(
            "${env:EUDIPLO_ACME__KMS_TOKEN} is refused: tenant 'acme' keeps it to the fields of KmsConfig, not Client:secret",
        );
        expect(output.stdout).not.toContain("kms.json\n");
    });

    it("keeps the source of a secret document to the secret, as the backend does", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeJson(
            join(cwd, "acme", "secrets", "shop-key.json"),
            document("Secret", {
                id: "shop-key",
                uses: ["Client:secret"],
                destinations: ["https://shop.example"],
                source: { type: "env", name: "EUDIPLO_ACME__SHOP_KEY" },
            }),
        );
        await writeClient(cwd, "acme", "${env:EUDIPLO_ACME__SHOP_KEY}", "web");
        await writeClient(cwd, "acme", "${env:EUDIPLO_ACME__SHOP_KEY}");

        const code = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(code).toBe(1);
        const refusal =
            '${env:EUDIPLO_ACME__SHOP_KEY} is refused: it reads the source of the tenant\'s secret \'shop-key\', which a field can use only by naming the secret: { "secretRef": "shop-key" }';
        expect(output.stdout).toContain(`clients/web.json`);
        expect(output.stdout).toContain(`clients/shop.json`);
        expect(output.stdout.split(refusal)).toHaveLength(3);
    });

    it("keeps a Vault source of a secret document to the secret in every version, not the key next to it", async () => {
        const { context, output, cwd } = await createContext();
        context.env.SECRET_VAULT_MOUNTS = "kv:2";
        await writeTenant(cwd, "acme");
        await writeJson(
            join(cwd, "acme", "secrets", "crm.json"),
            document("Secret", {
                id: "crm",
                uses: ["Client:secret"],
                allowAnyDestination: true,
                source: {
                    type: "vault",
                    mount: "kv",
                    path: "eudiplo/acme/crm",
                    key: "token",
                },
            }),
        );
        await writeClient(cwd, "acme", "${vault:kv/eudiplo/acme/crm#token@2}");

        const refused = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(refused).toBe(1);
        expect(output.stdout).toContain(
            '${vault:kv/eudiplo/acme/crm#token@2} is refused: it reads the source of the tenant\'s secret \'crm\', which a field can use only by naming the secret: { "secretRef": "crm" }',
        );

        await writeClient(cwd, "acme", "${vault:kv/eudiplo/acme/crm#other}");
        output.stdout = "";
        const passed = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(output.stdout).toContain("PASS acme");
        expect(passed).toBe(0);
    });

    it("refuses a secret document that reads a source of kms.json, as the backend does", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeTenantKms(cwd, "acme", "${env:EUDIPLO_ACME__KMS_TOKEN}");
        await writeJson(
            join(cwd, "acme", "secrets", "kms.json"),
            document("Secret", {
                id: "kms",
                uses: ["KmsConfig:providers.*.vaultToken"],
                allowAnyDestination: true,
                source: { type: "env", name: "EUDIPLO_ACME__KMS_TOKEN" },
            }),
        );

        const code = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain("secrets/kms.json");
        expect(output.stdout).toContain(
            "keeps it to the fields of KmsConfig, not Secret:source",
        );
    });

    it("checks each tenant folder against its own secret documents only", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeTenant(cwd, "beta");
        await writeJson(
            join(cwd, "beta", "secrets", "shop-key.json"),
            document("Secret", {
                id: "shop-key",
                uses: ["Client:secret"],
                allowAnyDestination: true,
                source: { type: "env", name: "EUDIPLO_BETA__SHOP_KEY" },
            }),
        );
        await writeClient(cwd, "acme", "${env:EUDIPLO_ACME__SHOP_KEY}");

        const code = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(output.stdout).toContain("PASS acme");
        expect(output.stdout).toContain("PASS beta");
        expect(code).toBe(0);
    });

    it("refuses the tenant's own reference as a webhook's API key and points to a secret", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeWebhook(cwd, "acme", "${env:EUDIPLO_ACME__SHOP_KEY}");

        const code = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain("webhook-endpoints/shop.json");
        expect(output.stdout).toContain(
            "/spec/auth/config/value: ${env:EUDIPLO_ACME__SHOP_KEY} is refused: WebhookEndpoint:auth.config.value sends its value to an address the resource names, so it uses one of the tenant's own references only through a secret of the tenant",
        );
    });

    it("reports a malformed reference without its text", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeClient(cwd, "acme", "${env:not-a-name}");
        await writePolicy(cwd, {});

        const code = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain("a malformed env reference");
        expect(output.stdout).not.toContain("not-a-name");
    });

    it("names the path below spec in a global kms.json written as a document", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeJson(
            join(cwd, "kms.json"),
            document(
                "KmsConfig",
                vaultProvider("${vault:kv/operator/kms#token}"),
            ),
        );
        await writePolicy(cwd, {});

        expect(
            await runCli(["config", "validate", "tenants", cwd], context),
        ).toBe(1);
        expect(output.stdout).toContain(
            "/spec/providers/0/vaultToken: ${vault:kv/operator/kms#token} is refused",
        );
    });

    it("checks the global kms.json as the instance's, which may name any variable", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeGlobalKms(cwd, "${vault:kv/operator/kms#token}");
        await writePolicy(cwd, {});

        const refused = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(refused).toBe(1);
        expect(output.stdout).toContain("FAIL instance (global kms.json)");
        expect(output.stdout).toContain(
            "/providers/0/vaultToken: ${vault:kv/operator/kms#token} is refused: the source 'vault' is not configured on this instance",
        );
        expect(output.stdout).toContain("in the global kms.json.");

        await writeGlobalKms(cwd, "${env:OPERATOR_VAULT_TOKEN}");
        output.stdout = "";
        const passed = await runCli(
            ["config", "validate", "tenants", cwd, "--format", "json"],
            context,
        );

        expect(passed).toBe(0);
        const report = JSON.parse(output.stdout);
        expect(report.instance).toEqual({
            valid: true,
            errors: [],
            warnings: [],
        });
        expect(
            report.tenants.map((tenant: { id: string }) => tenant.id),
        ).toEqual(["acme"]);
    });

    it("checks references as an instance without a policy file does with --no-secret-policy", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeClient(cwd, "acme", "${vault:kv/tenants/acme/shop#key}");
        // Ignored: the instance has no policy file.
        await writePolicy(cwd, { sources: {} });

        const refused = await runCli(
            ["config", "validate", "tenants", cwd, "--no-secret-policy"],
            context,
        );

        expect(refused).toBe(1);
        expect(output.stdout).toContain(
            "the source 'vault' is not configured on this instance",
        );

        // The tenant's own variables need no policy file.
        await writeClient(cwd, "acme", "${env:EUDIPLO_ACME__SHOP_KEY}");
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
            "tenants.acme: env grants were removed: a tenant's variables are those starting with EUDIPLO_<TENANT>__ and need no grant",
        ],
        [
            "a vault grant to a tenant",
            { tenants: { acme: { vault: ["kv/acme/"] } } },
            "tenants.acme: vault grants were removed: a tenant's Vault secrets are those below <mount>/eudiplo/<tenant>/ and need no grant",
        ],
        [
            "instance grants",
            { instance: { env: ["OPERATOR_*"] } },
            "(root): instance was removed",
        ],
        [
            "sources",
            { sources: { vault: { address: "https://vault.example" } } },
            "(root): sources was removed: configure Vault with the SECRET_VAULT_* environment variables",
        ],
        [
            "a bound grant inside another tenant's variables",
            {
                tenants: {
                    acme: {
                        bound: [
                            {
                                ref: "${env:EUDIPLO_BETA__SHOP_KEY}",
                                fields: ["Client:secret"],
                                destinations: ["https://shop.example"],
                            },
                        ],
                    },
                },
            },
            "tenants.acme.bound.0.ref: lies inside the variables of a tenant (EUDIPLO_<TENANT>__), which that tenant can name; use a name outside them",
        ],
    ])(
        "stops on a policy the backend refuses: %s",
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
        await writeClient(cwd, "acme", "${env:SHOP_KEY}");
        // No Vault mount is listed (SECRET_VAULT_MOUNTS).
        await writeGlobalKms(cwd, "${vault:kv/operator/kms#token}");
        await writePolicy(cwd, {});

        expect(
            await runCli(["config", "validate", "tenants", cwd], context),
        ).toBe(1);
        expect(output.stdout).toContain(
            "Validation failed: 2 error(s) in 1 tenant(s) and the global kms.json.",
        );

        await writeClient(cwd, "acme", "${env:EUDIPLO_ACME__KEY}");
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
    it("suggests the renames and moves that make a folder's secrets the tenants' own", async () => {
        const { context, output, cwd } = await createContext();
        context.env.SECRET_VAULT_MOUNTS = "kv:2";
        await writeTenant(cwd, "acme", "${SHOP_NAME}");
        await writeClient(cwd, "acme", "${env:SHOP_KEY}", "web");
        // A whole ${NAME} in a secret field is the reference ${env:NAME}.
        await writeClient(cwd, "acme", "${CLIENT_SECRET}");
        await writeTenant(cwd, "beta");
        await writeClient(
            cwd,
            "beta",
            "${vault:kv/tenants/beta/shop#key}",
            "web",
        );
        await writeTenantKms(
            cwd,
            "beta",
            "${vault:kv/tenants/beta/shop#token}",
        );
        // The instance may name every key of a listed mount.
        await writeGlobalKms(cwd, "${vault:kv/operator/kms#token}");

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain(
            `Secret policy: ${join(cwd, "secret-policy.json")} (none; no bound grants)`,
        );
        expect(output.stdout).toContain(
            "Rename these variables to the tenant's own, which need no grant",
        );
        expect(output.stdout).toContain(
            "  CLIENT_SECRET -> EUDIPLO_ACME__CLIENT_SECRET  (acme/clients/shop.json)",
        );
        expect(output.stdout).toContain(
            "  SHOP_KEY -> EUDIPLO_ACME__SHOP_KEY  (acme/clients/web.json)",
        );
        expect(output.stdout).toContain(
            "  SHOP_NAME -> EUDIPLO_ACME__SHOP_NAME  (acme/info.json)",
        );
        expect(output.stdout).toContain(
            "Move these Vault secrets below the tenant's own path",
        );
        // One secret, two keys: moved once.
        expect(output.stdout).toContain(
            "  kv/tenants/beta/shop -> kv/eudiplo/beta/tenants/beta/shop  (beta/kms.json, beta/clients/web.json)",
        );
        expect(output.stdout).not.toContain("operator");
        expect(output.stdout).not.toContain("would still refuse");
        expect(existsSync(join(cwd, "secret-policy.json"))).toBe(false);

        // Renamed and moved, the folder passes.
        await writeTenant(cwd, "acme", "${EUDIPLO_ACME__SHOP_NAME}");
        await writeClient(cwd, "acme", "${env:EUDIPLO_ACME__SHOP_KEY}", "web");
        await writeClient(cwd, "acme", "${EUDIPLO_ACME__CLIENT_SECRET}");
        await writeClient(
            cwd,
            "beta",
            "${vault:kv/eudiplo/beta/tenants/beta/shop#key}",
            "web",
        );
        await writeTenantKms(
            cwd,
            "beta",
            "${vault:kv/eudiplo/beta/tenants/beta/shop#token}",
        );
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
            await runCli(["config", "secret-policy", "suggest", cwd], context),
        ).toBe(0);
        expect(output.stdout).toContain(
            "Every secret reference and variable of the folder is the tenant's own or covered by a bound grant.",
        );
    });

    it("reports renames, moves and problems in its JSON output", async () => {
        const { context, output, cwd } = await createContext();
        context.env.SECRET_VAULT_MOUNTS = "kv:2";
        await writeTenant(cwd, "acme", "${SHOP_NAME}");
        await writeClient(cwd, "acme", "${env:SHOP_KEY}", "web");
        await writeClient(cwd, "acme", "${vault:kv/shop#secret}");
        await writeTenant(cwd, "beta");
        await writeClient(cwd, "beta", "${env:SHOP_KEY}", "web");
        await writeClient(cwd, "beta", "${env:not-a-name}");

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        expect(JSON.parse(output.stdout)).toEqual({
            policy: join(cwd, "secret-policy.json"),
            exists: false,
            renames: [
                {
                    tenant: "acme",
                    variable: "SHOP_KEY",
                    rename: "EUDIPLO_ACME__SHOP_KEY",
                    files: ["acme/clients/web.json"],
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
                    files: ["beta/clients/web.json"],
                },
            ],
            moves: [
                {
                    tenant: "acme",
                    secret: "kv/shop",
                    move: "kv/eudiplo/acme/shop",
                    files: ["acme/clients/shop.json"],
                },
            ],
            problems: [
                {
                    file: "beta/clients/shop.json",
                    path: "/spec/secret",
                    message: expect.stringContaining(
                        "a malformed env reference",
                    ),
                },
            ],
        });
        expect(output.stdout).not.toContain("not-a-name");
    });

    it.each([
        ["--format", "json"],
        ["--format", "text"],
    ])("exits with 0 when nothing is left (%s %s)", async (...format) => {
        const { context, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeClient(cwd, "acme", "${env:EUDIPLO_ACME__SHOP_KEY}", "web");
        await writeGlobalKms(cwd, "${env:OPERATOR_VAULT_TOKEN}");

        expect(
            await runCli(
                ["config", "secret-policy", "suggest", cwd, ...format],
                context,
            ),
        ).toBe(0);
    });

    it("reports a webhook's API key as a problem and suggests no rename for it", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeWebhook(cwd, "acme", "${env:SHOP_KEY}");

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        const report = JSON.parse(output.stdout);
        // EUDIPLO_ACME__SHOP_KEY would be refused there too: only a secret helps.
        expect(report.renames).toEqual([]);
        expect(report.moves).toEqual([]);
        expect(report.problems).toEqual([
            {
                file: "acme/webhook-endpoints/shop.json",
                path: "/spec/auth/config/value",
                message:
                    '${env:SHOP_KEY} is refused: no grant of tenant \'acme\' covers it; name a secret of the tenant instead: { "secretRef": "<id>" }',
            },
        ]);
    });

    it("no longer takes --write", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd, "--write"],
            context,
        );

        expect(code).not.toBe(0);
        expect(output.stderr).toContain("unknown option '--write'");
        expect(existsSync(join(cwd, "secret-policy.json"))).toBe(false);
    });

    it("reports tenant folders whose IDs map to the same prefix and suggests no rename for them", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "a-b");
        await writeClient(cwd, "a-b", "${env:SHOP_KEY}");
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

    it("reports a Vault reference without SECRET_VAULT_MOUNTS as a problem, not a move", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "gamma");
        await writeClient(cwd, "gamma", "${vault:kv/gamma/shop#key}");

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).not.toContain("Move these");
        expect(output.stdout).toContain(
            "gamma/clients/shop.json /spec/secret: ${vault:kv/gamma/shop#key} is refused: the source 'vault' is not configured on this instance",
        );

        // Nor for a mount SECRET_VAULT_MOUNTS does not list.
        context.env.SECRET_VAULT_MOUNTS = "secret:2";
        output.stdout = "";
        expect(
            await runCli(["config", "secret-policy", "suggest", cwd], context),
        ).toBe(1);
        expect(output.stdout).toContain(
            "${vault:kv/gamma/shop#key} is refused: 'kv' is no KV mount this instance lists for references",
        );
    });

    it("stops on SECRET_VAULT_MOUNTS that lists no mount", async () => {
        const { context, output, cwd } = await createContext();
        context.env.SECRET_VAULT_MOUNTS = "kv";
        await writeTenant(cwd, "acme");

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd],
            context,
        );

        expect(code).not.toBe(0);
        expect(output.stderr).toContain(
            "SECRET_VAULT_MOUNTS: 'kv' is no KV mount",
        );
    });
});

describe("eudiplo config secret-policy suggest: what it leaves to the operator", () => {
    it("suggests the tenant's own variable for a cloud credential of the instance", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme", "${AWS_ACCESS_KEY_ID}");
        await writeClient(cwd, "acme", "${AWS_SECRET_ACCESS_KEY}");

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain(
            "  AWS_ACCESS_KEY_ID -> EUDIPLO_ACME__AWS_ACCESS_KEY_ID  (acme/info.json)",
        );
        expect(output.stdout).toContain(
            "  AWS_SECRET_ACCESS_KEY -> EUDIPLO_ACME__AWS_SECRET_ACCESS_KEY  (acme/clients/shop.json)",
        );
    });

    it("suggests no move for a secret below the tenants' Vault secrets", async () => {
        const { context, output, cwd } = await createContext();
        context.env.SECRET_VAULT_MOUNTS = "kv:2";
        await writeTenant(cwd, "acme");
        await writeClient(cwd, "acme", "${vault:kv/eudiplo/beta/shop#key}");

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        const report = JSON.parse(output.stdout);
        expect(report.moves).toEqual([]);
        expect(report.problems).toEqual([
            {
                file: "acme/clients/shop.json",
                path: "/spec/secret",
                message:
                    "${vault:kv/eudiplo/beta/shop#key} is refused: no grant of tenant 'acme' covers it; name a secret below kv/eudiplo/acme/, which is the tenant's own",
            },
        ]);
    });

    it("keeps a bound secret and reports the field its grant does not list", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeWebhook(cwd, "acme", "${env:SHOP_KEY}");
        await writeClient(cwd, "acme", "${env:SHOP_KEY}");
        await writePolicy(cwd, {
            tenants: {
                acme: {
                    bound: [
                        {
                            ref: "${env:SHOP_KEY}",
                            fields: ["WebhookEndpoint:auth.config.value"],
                            destinations: ["https://shop.example"],
                        },
                    ],
                },
            },
        });

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        const report = JSON.parse(output.stdout);
        expect(report.exists).toBe(true);
        expect(report.renames).toEqual([]);
        expect(report.problems).toEqual([
            {
                file: "acme/clients/shop.json",
                path: "/spec/secret",
                message:
                    "${env:SHOP_KEY} is refused: tenant 'acme' may use it only in WebhookEndpoint:auth.config.value, not in Client:secret",
            },
        ]);
    });

    it("suggests names among the tenant's keys for a key chain's d", async () => {
        const { context, output, cwd } = await createContext();
        context.env.SECRET_VAULT_MOUNTS = "kv:2";
        await writeTenant(cwd, "acme");
        // Another field may name these; d may not.
        await writeClient(cwd, "acme", "${EUDIPLO_ACME__ROOT}");
        await writeKeyChain(cwd, "acme", "root", "${EUDIPLO_ACME__ROOT}");
        await writeKeyChain(cwd, "acme", "status", "${env:STATUS_D}");
        await writeKeyChain(
            cwd,
            "acme",
            "own",
            "${vault:kv/eudiplo/acme/signing#d}",
        );
        await writeKeyChain(cwd, "acme", "plain", "${vault:kv/signing#d}");
        // Already among the keys.
        await writeKeyChain(cwd, "acme", "kept", "${EUDIPLO_ACME__KEY_ROOT}");
        // A bound grant does not let d name a secret outside the keys.
        await writePolicy(cwd, {
            tenants: {
                acme: {
                    bound: [
                        {
                            ref: "${env:STATUS_D}",
                            fields: ["Client:secret"],
                            destinations: ["https://shop.example"],
                        },
                    ],
                },
            },
        });

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        const report = JSON.parse(output.stdout);
        expect(report.renames).toEqual([
            {
                tenant: "acme",
                variable: "EUDIPLO_ACME__ROOT",
                rename: "EUDIPLO_ACME__KEY_ROOT",
                files: ["acme/key-chains/root.json"],
            },
            {
                tenant: "acme",
                variable: "STATUS_D",
                rename: "EUDIPLO_ACME__KEY_STATUS_D",
                files: ["acme/key-chains/status.json"],
            },
        ]);
        expect(report.moves).toEqual([
            {
                tenant: "acme",
                secret: "kv/eudiplo/acme/signing",
                move: "kv/eudiplo/acme/keys/signing",
                files: ["acme/key-chains/own.json"],
            },
            {
                tenant: "acme",
                secret: "kv/signing",
                move: "kv/eudiplo/acme/keys/signing",
                files: ["acme/key-chains/plain.json"],
            },
        ]);
        expect(report.problems).toEqual([]);

        // Renamed and moved, the folder passes.
        await writeKeyChain(cwd, "acme", "root", "${EUDIPLO_ACME__KEY_ROOT}");
        await writeKeyChain(
            cwd,
            "acme",
            "status",
            "${env:EUDIPLO_ACME__KEY_STATUS_D}",
        );
        await writeKeyChain(
            cwd,
            "acme",
            "own",
            "${vault:kv/eudiplo/acme/keys/signing#d}",
        );
        await writeKeyChain(
            cwd,
            "acme",
            "plain",
            "${vault:kv/eudiplo/acme/keys/signing#d}",
        );
        output.stdout = "";
        expect(
            await runCli(["config", "secret-policy", "suggest", cwd], context),
        ).toBe(0);
    });

    it("reports another field that names the tenant's keys, with no rename", async () => {
        const { context, output, cwd } = await createContext();
        context.env.SECRET_VAULT_MOUNTS = "kv:2";
        await writeTenant(cwd, "acme");
        await writeClient(cwd, "acme", "${EUDIPLO_ACME__KEY_ROOT}", "web");
        await writeClient(cwd, "acme", "${vault:kv/eudiplo/acme/keys/root#d}");
        // d of another tenant's Vault secrets: no move.
        await writeKeyChain(
            cwd,
            "acme",
            "root",
            "${vault:kv/eudiplo/beta/keys/root#d}",
        );

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        const report = JSON.parse(output.stdout);
        expect(report.renames).toEqual([]);
        expect(report.moves).toEqual([]);
        expect(report.problems).toEqual([
            {
                file: "acme/clients/shop.json",
                path: "/spec/secret",
                message:
                    "${vault:kv/eudiplo/acme/keys/root#d} is refused: tenant 'acme' keeps it to the private keys of key chains (KeyChain:keySource.*.d), not Client:secret",
            },
            {
                file: "acme/clients/web.json",
                path: "/spec/secret",
                message:
                    "${env:EUDIPLO_ACME__KEY_ROOT} is refused: tenant 'acme' keeps it to the private keys of key chains (KeyChain:keySource.*.d), not Client:secret",
            },
            {
                file: "acme/key-chains/root.json",
                path: "/spec/keySource/jwk/d",
                message:
                    "${vault:kv/eudiplo/beta/keys/root#d} is refused: a key chain's private key is kept among the tenant's keys: name a secret below kv/eudiplo/acme/keys/",
            },
        ]);
    });

    it("reports a placeholder that names the tenant's keys, with no rename", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeJson(
            join(cwd, "acme", "clients", "shop.json"),
            document("WebhookEndpoint", {
                id: "shop",
                name: "Shop",
                url: "https://shop.example/hook?key=${EUDIPLO_ACME__KEY_ROOT}",
                auth: { type: "none" },
            }),
        );

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        const report = JSON.parse(output.stdout);
        expect(report.renames).toEqual([]);
        expect(report.problems).toEqual([
            {
                file: "acme/clients/shop.json",
                message:
                    "${EUDIPLO_ACME__KEY_ROOT} is a private key of tenant 'acme': only a key chain's keySource.jwk.d or keySource.activeJwk.d may name it, as a secret reference, since a placeholder in another field would copy the key into its value",
            },
        ]);
    });

    it("reports a default in a secret field", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "acme");
        await writeTenantKms(cwd, "acme", "${EUDIPLO_ACME__TOKEN:fallback}");

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        expect(JSON.parse(output.stdout).problems).toEqual([
            {
                file: "acme/kms.json",
                path: "/providers/0/vaultToken",
                message: expect.stringContaining(
                    "${EUDIPLO_ACME__TOKEN} in a secret field is read when it is used and has no default",
                ),
            },
        ]);
        expect(output.stdout).not.toContain("fallback");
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
        await writeClient(cwd, "acme", "${env:EUDIPLO_ACME__KMS_TOKEN}");

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).not.toContain("->");
        expect(output.stdout).toContain(
            "acme/clients/shop.json /spec/secret: ${env:EUDIPLO_ACME__KMS_TOKEN} is refused: tenant 'acme' keeps it to the fields of KmsConfig",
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
            "acme/kms.json /providers/0/id: the identifiers of a tenant kms.json cannot hold a placeholder",
        );
    });

    it("skips folders that are no tenant IDs", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenant(cwd, "Not_A_Tenant");
        await writeClient(cwd, "Not_A_Tenant", "${env:SHOP_KEY}");

        const code = await runCli(
            ["config", "secret-policy", "suggest", cwd],
            context,
        );

        expect(code).toBe(0);
        expect(output.stdout).toContain("Every secret reference");
    });

    it.each([
        [
            { templates: [] },
            "(root): templates.tenant was removed: the files of a tenant folder may name PUBLIC_URL and the variables starting with EUDIPLO_<TENANT>__",
        ],
        [{ instance: { env: ["OPERATOR_*"] } }, "(root): instance was removed"],
        [
            { sources: { vault: {} } },
            "(root): sources was removed: configure Vault with the SECRET_VAULT_* environment variables",
        ],
        [
            { tenants: { acme: { env: ["ACME_*"] } } },
            "tenants.acme: env grants were removed",
        ],
        [
            { tenants: { acme: { vault: ["kv/acme/"] } } },
            "tenants.acme: vault grants were removed",
        ],
    ])(
        "stops on an existing policy the backend refuses, without changing it: %j",
        async (policy, message) => {
            const { context, output, cwd } = await createContext();
            await writeTenant(cwd, "acme");
            await writeClient(cwd, "acme", "${env:EUDIPLO_ACME__SHOP_KEY}");
            await writePolicy(cwd, policy);

            const code = await runCli(
                ["config", "secret-policy", "suggest", cwd],
                context,
            );

            expect(code).not.toBe(0);
            expect(output.stderr).toContain(
                `Secret policy file ${join(cwd, "secret-policy.json")}: ${message}`,
            );
            expect(await readPolicy(cwd)).toEqual(policy);
        },
    );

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
    clientId = "shop",
): Promise<void> {
    await writeJson(
        join(root, tenantId, "clients", `${clientId}.json`),
        document("Client", {
            clientId,
            secret,
            roles: ["issuance:manage"],
        }),
    );
}

/** A key chain whose private key `d` is `d`. */
async function writeKeyChain(
    root: string,
    tenantId: string,
    id: string,
    d: string,
): Promise<void> {
    await writeJson(
        join(root, tenantId, "key-chains", `${id}.json`),
        document("KeyChain", {
            id,
            usageType: "statusList",
            keySource: {
                type: "private-jwk",
                jwk: {
                    crv: "P-256",
                    kty: "EC",
                    x: "sSdNHYiCOK0E8lNE9rUQLUN3MbVeDnxjRwVwRiI9BqY",
                    y: "xRP83r38x_MYGsteGhUW25Q0XVXA-ZRXlP38a8URPDg",
                    alg: "ES256",
                    d,
                },
            },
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
