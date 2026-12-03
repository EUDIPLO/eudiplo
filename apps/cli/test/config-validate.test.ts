import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
    bareConfigFileIssue,
    type ConfigResourceKind,
    schemaUrl,
} from "@eudiplo/config-format/config-format.js";
import { describe, expect, it } from "vitest";
import { runCli } from "../src/runtime.js";
import type { CommandContext } from "../src/types.js";

describe("eudiplo config validate tenant(s)", () => {
    it("validates a configured tenant through the tenant command", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenantInfo(join(cwd, "root"), { name: "Root Tenant" });

        const code = await runCli(
            ["config", "tenant", "validate", "root", "--config-directory", cwd],
            context,
        );

        expect(code).toBe(0);
        expect(output.stdout).toContain("PASS root");
    });

    it("validates all configured tenants when no tenant ID is given", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenantInfo(join(cwd, "root"), { name: "Root Tenant" });
        await mkdir(join(cwd, "partner-a"), { recursive: true });

        const code = await runCli(
            ["config", "tenant", "validate", "--config-directory", cwd],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain("PASS root");
        expect(output.stdout).toContain("FAIL partner-a");
    });

    it("reports usage when no path is given", async () => {
        const { context, output } = await createContext();

        const code = await runCli(["config", "validate", "tenant"], context);

        expect(code).toBe(1);
        expect(output.stderr).toContain(
            "Usage: eudiplo config validate tenant <path>",
        );
    });

    it("passes for a valid tenant directory and reports resource counts", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeResource(tenantDir, "clients", "root.json", {
            clientId: "root",
            roles: ["issuance:manage"],
        });

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir],
            context,
        );

        expect(code).toBe(0);
        expect(output.stdout).toContain("PASS root");
        expect(output.stdout).toContain("1 client config");
        expect(output.stdout).toContain("No errors found.");
    });

    it("validates versioned demo files through compatibility file schemas", async () => {
        const { context, output, cwd } = await createContext();

        const createCode = await runCli(
            [
                "config",
                "tenant",
                "create",
                "demo",
                "--config-directory",
                cwd,
                "--template",
                "demo",
                "--name",
                "Demo Tenant",
            ],
            context,
        );
        expect(createCode).toBe(0);

        output.stdout = "";
        const validateCode = await runCli(
            ["config", "validate", "tenant", join(cwd, "demo")],
            context,
        );

        expect(validateCode).toBe(0);
        expect(output.stdout).toContain("PASS demo");
        expect(output.stdout).toContain("4 key-chain");
        expect(output.stdout).toContain("1 issuance config");
        expect(output.stdout).toContain("2 presentation configs");
    });

    it("validates the canonical HAIP fixture envelopes", async () => {
        const { context, output } = await createContext();
        const haipDirectory = resolve(
            __dirname,
            "../../backend/test/fixtures/haip",
        );

        const code = await runCli(
            ["config", "validate", "tenant", haipDirectory],
            context,
        );

        expect(code).toBe(0);
        expect(output.stdout).toContain("PASS haip");
        expect(output.stdout).toContain("25 configuration file(s)");
        expect(output.stdout).toContain("1 attribute provider");
    });

    it("does not require an optional tenant KMS config file", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir],
            context,
        );

        expect(code).toBe(0);
        expect(output.stdout).toContain("PASS root");
    });

    it("warns about a registrar config file, which is no longer imported", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeFile(
            join(tenantDir, "registrar.json"),
            JSON.stringify({}),
            "utf8",
        );

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir],
            context,
        );

        expect(code).toBe(0);
        expect(output.stdout).toContain("PASS root");
        expect(output.stdout).toContain(
            "warning registrar.json: registrar.json is skipped",
        );
    });

    it.each([
        [{ access: "registrar-access" }, 0],
        [{ access: "" }, 1],
        [{ signing: "sign" }, 1],
    ])(
        "validates the optional key chain defaults file %j",
        async (spec, expected) => {
            const { context, output, cwd } = await createContext();
            const tenantDir = join(cwd, "root");
            await writeTenantInfo(tenantDir, { name: "Root Tenant" });
            await writeFile(
                join(tenantDir, "key-chain-defaults.json"),
                JSON.stringify(document("KeyChainDefaults", spec)),
                "utf8",
            );

            const code = await runCli(
                ["config", "validate", "tenant", tenantDir],
                context,
            );

            expect(code).toBe(expected);
            if (expected)
                expect(output.stdout).toContain("key-chain-defaults.json");
        },
    );

    it("ignores unknown directories that the backend does not import", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await mkdir(join(tenantDir, "unsupported"), { recursive: true });
        await writeFile(
            join(tenantDir, "unsupported", "broken.json"),
            '{"s":"leak" x}',
            "utf8",
        );

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir],
            context,
        );

        expect(code).toBe(0);
        expect(output.stdout).not.toContain("unsupported/broken.json");
    });

    it("fails when info.json is missing", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await mkdir(tenantDir, { recursive: true });

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain("FAIL root");
        expect(output.stdout).toContain(
            "Missing required tenant metadata file",
        );
    });

    it("collects schema errors with file and readable path", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeResource(tenantDir, "clients", "broken.json", {
            clientId: "broken",
            // roles is required and missing
        });

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain("FAIL root");
        expect(output.stdout).toContain("clients/broken.json");
        expect(output.stdout).toContain("roles");
    });

    it("refuses two display entries for one locale in a credential file", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeResource(tenantDir, "issuance/credentials", "pid.json", {
            id: "pid",
            config: {
                format: "dc+sd-jwt",
                display: [
                    { name: "PID", locale: "en-US" },
                    { name: "PID", locale: "en-us" },
                ],
            },
            fields: [],
        });

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain("issuance/credentials/pid.json");
        expect(output.stdout).toContain(
            "Locale en-us is already used by display entry 1",
        );
    });

    it("explains an unreadable display color in a credential file", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeResource(tenantDir, "issuance/credentials", "pid.json", {
            id: "pid",
            config: {
                format: "dc+sd-jwt",
                display: [{ name: "PID", locale: "en-US", text_color: "navy" }],
            },
            fields: [],
        });

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain(
            "Use a CSS Color Level 3 numerical value",
        );
        expect(output.stdout).not.toContain("^(?:");
    });

    it("reports invalid JSON with the tenant and filename", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await mkdir(join(tenantDir, "clients"), { recursive: true });
        await writeFile(
            join(tenantDir, "clients", "invalid.json"),
            '{"s":"leak" x}',
            "utf8",
        );

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain("clients/invalid.json");
        // Only the fixed text: the parser's message would quote the file.
        expect(output.stdout).toMatch(/Invalid JSON\s*$/m);
        expect(output.stdout).not.toContain("leak");
    });

    it("detects unresolved required placeholders without printing secret values", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeResource(tenantDir, "clients", "root.json", {
            clientId: "root",
            secret: "secret",
            description: "${EUDIPLO_ROOT__CLIENT_DESCRIPTION}",
            roles: ["issuance:manage"],
        });

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain(
            "Unresolved placeholder ${EUDIPLO_ROOT__CLIENT_DESCRIPTION}",
        );
    });

    it("resolves placeholders from the environment for validation", async () => {
        const { context, output, cwd } = await createContext();
        context.env.EUDIPLO_ROOT__CLIENT_DESCRIPTION = "super-secret-value";
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeResource(tenantDir, "clients", "root.json", {
            clientId: "root",
            secret: "secret",
            description: "${EUDIPLO_ROOT__CLIENT_DESCRIPTION}",
            roles: ["issuance:manage"],
        });

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir],
            context,
        );

        expect(code).toBe(0);
        expect(output.stdout).not.toContain("super-secret-value");
    });

    it("reads a whole ${NAME} in a client secret as a reference, which needs no value to validate", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeResource(tenantDir, "clients", "root.json", {
            clientId: "root",
            secret: "${EUDIPLO_ROOT__CLIENT_SECRET}",
            roles: ["issuance:manage"],
        });

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir],
            context,
        );

        expect(code).toBe(0);
        expect(output.stdout).not.toContain("Unresolved placeholder");
    });

    it("refuses ${NAME:default} in a client secret", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeResource(tenantDir, "clients", "root.json", {
            clientId: "root",
            secret: "${EUDIPLO_ROOT__CLIENT_SECRET:fallback-secret}",
            roles: ["issuance:manage"],
        });

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        const [tenant] = JSON.parse(output.stdout).tenants;
        expect(tenant.errors).toEqual([
            {
                file: "clients/root.json",
                path: "spec.secret",
                message:
                    "${EUDIPLO_ROOT__CLIENT_SECRET} in a secret field is read when it is used and has no default; set EUDIPLO_ROOT__CLIENT_SECRET instead of a default, or write the value",
            },
        ]);
        expect(output.stdout).not.toContain("fallback-secret");
    });

    it("reads $${ in a tenant file as text, not as a placeholder", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Hook $${UNSET}" });

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir],
            context,
        );

        expect(code).toBe(0);
        expect(output.stdout).not.toContain("Unresolved placeholder");
        expect(output.stdout).not.toContain("UNSET");
    });

    it("checks a value at its maximum length that contains $${ as the value", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        const description = `${"x".repeat(989)}$\${VARIABLE}`;
        const anchor = (text: string) => ({
            $schema: schemaUrl("FederationTrustAnchor"),
            metadata: { generation: 1 },
            spec: {
                id: "anchor",
                entityId: "https://anchor.example",
                description: text,
                jwks: { keys: [{ kty: "EC", kid: "anchor-key" }] },
            },
        });
        await writeResource(
            tenantDir,
            "federation-trust-anchors",
            "anchor.json",
            anchor(description),
        );

        expect(
            await runCli(["config", "validate", "tenant", tenantDir], context),
        ).toBe(0);

        output.stdout = "";
        await writeResource(
            tenantDir,
            "federation-trust-anchors",
            "anchor.json",
            anchor(`x${description}`),
        );
        expect(
            await runCli(["config", "validate", "tenant", tenantDir], context),
        ).toBe(1);
        expect(output.stdout).toContain("description");
    });

    it.each([
        ["info.json", "Tenant", { name: "Root Tenant" }],
        [
            "clients/root.json",
            "Client",
            { clientId: "root", roles: ["issuance:manage"] },
        ],
        ["key-chain-defaults.json", "KeyChainDefaults", { access: "access" }],
    ])(
        "refuses a bare %s with the message of the backend",
        async (file, kind, spec) => {
            const { context, output, cwd } = await createContext();
            const tenantDir = join(cwd, "root");
            await writeTenantInfo(tenantDir, { name: "Root Tenant" });
            await mkdir(join(tenantDir, "clients"), { recursive: true });
            await writeFile(
                join(tenantDir, file),
                JSON.stringify(spec),
                "utf8",
            );

            const code = await runCli(
                ["config", "validate", "tenant", tenantDir, "--format", "json"],
                context,
            );

            expect(code).toBe(1);
            const [tenant] = JSON.parse(output.stdout).tenants;
            expect(tenant.errors).toEqual([
                {
                    file,
                    message: bareConfigFileIssue(kind as ConfigResourceKind)
                        .message,
                },
            ]);
            expect(tenant.errors[0].message).toContain(
                "eudiplo config upgrade",
            );
        },
    );

    it("accepts a bare kms.json, which the backend writes itself", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeKms(tenantDir, "token");

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir],
            context,
        );

        expect(code).toBe(0);
        expect(output.stdout).toContain("PASS root");
    });

    it.each([
        [
            "provider algorithms, read as KmsConfig v2",
            { providers: [{ id: "db", type: "db", algorithms: ["ES384"] }] },
            0,
        ],
        [
            "a field no version allows",
            { providers: [{ id: "db", type: "db", unknownSetting: true }] },
            1,
        ],
    ])("checks a bare kms.json with %s", async (_, kms, expected) => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeFile(join(tenantDir, "kms.json"), JSON.stringify(kms));

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir, "--format", "json"],
            context,
        );

        expect(code).toBe(expected);
        const [tenant] = JSON.parse(output.stdout).tenants;
        if (!expected) expect(tenant.errors).toEqual([]);
        else {
            expect(tenant.errors.length).toBeGreaterThan(0);
            for (const error of tenant.errors) {
                expect(error.file).toBe("kms.json");
                expect(error.message).not.toContain("document envelope");
            }
        }
    });

    it("reads $${ in a kms.json as a $ and a placeholder, which has no escaped form", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeKms(tenantDir, "$${EUDIPLO_ROOT__UNSET}");

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain(
            "Unresolved placeholder ${EUDIPLO_ROOT__UNSET}",
        );
    });

    it("refuses the cloud credentials of the instance in a tenant file, with the backend's reason", async () => {
        const { context, output, cwd } = await createContext();
        // A value does not make the variable usable, nor does a default.
        context.env.AWS_SECRET_ACCESS_KEY = "instance-credential";
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeResource(tenantDir, "clients", "root.json", {
            clientId: "root",
            // In a secret field: the reference ${env:AWS_SECRET_ACCESS_KEY}.
            secret: "${AWS_SECRET_ACCESS_KEY}",
            description: "${AZURE_CLIENT_SECRET:none}",
            roles: ["issuance:manage"],
        });

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        const [tenant] = JSON.parse(output.stdout).tenants;
        expect(tenant.errors).toEqual([
            {
                file: "clients/root.json",
                message:
                    "${AZURE_CLIENT_SECRET} is not available to tenant 'root': its files may name only PUBLIC_URL and the variables starting with EUDIPLO_ROOT__. Rename the variable, for example to EUDIPLO_ROOT__AZURE_CLIENT_SECRET",
            },
        ]);
        expect(output.stdout).not.toContain("instance-credential");

        // The references of a file are checked once its placeholders pass.
        await writeResource(tenantDir, "clients", "root.json", {
            clientId: "root",
            secret: "${AWS_SECRET_ACCESS_KEY}",
            roles: ["issuance:manage"],
        });
        output.stdout = "";
        expect(
            await runCli(
                ["config", "validate", "tenant", tenantDir, "--format", "json"],
                context,
            ),
        ).toBe(1);
        expect(JSON.parse(output.stdout).tenants[0].errors).toEqual([
            {
                file: "clients/root.json",
                path: "secret",
                message: expect.stringContaining(
                    "${env:AWS_SECRET_ACCESS_KEY} is refused: no grant of tenant 'root' covers it; name a variable starting with EUDIPLO_ROOT__, which is the tenant's own",
                ),
            },
        ]);
        expect(output.stdout).not.toContain("instance-credential");
    });

    it("reports a refused variable without a value once, not also as unresolved", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "${AWS_SESSION_TOKEN}" });

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain(
            "${AWS_SESSION_TOKEN} is not available to tenant 'root'",
        );
        expect(output.stdout).not.toContain("Unresolved placeholder");
    });

    it("checks the variables of every tenant under a configuration root", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenantInfo(join(cwd, "root"), { name: "Root Tenant" });
        await writeResource(join(cwd, "root"), "clients", "x.json", {
            clientId: "x",
            description: "${AWS_ACCESS_KEY_ID}",
            roles: ["issuance:manage"],
        });

        const code = await runCli(
            ["config", "validate", "tenants", cwd, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        const [tenant] = JSON.parse(output.stdout).tenants;
        expect(tenant.errors[0].message).toContain(
            "${AWS_ACCESS_KEY_ID} is not available to tenant 'root'",
        );
    });

    it("fails both tenant folders whose IDs map to the same variable prefix", async () => {
        const { context, output, cwd } = await createContext();
        context.env.EUDIPLO_A_B__NAME = "Shop";
        await writeTenantInfo(join(cwd, "a-b"), {
            name: "${EUDIPLO_A_B__NAME}",
        });
        await writeTenantInfo(join(cwd, "a_b"), { name: "Other" });

        const code = await runCli(
            ["config", "validate", "tenants", cwd, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        const report = JSON.parse(output.stdout);
        expect(
            report.tenants.map((tenant: { id: string; valid: boolean }) => [
                tenant.id,
                tenant.valid,
            ]),
        ).toEqual([
            ["a-b", false],
            ["a_b", false],
        ]);
        const [first, second] = report.tenants;
        expect(first.errors).toEqual([
            {
                file: "a-b",
                message:
                    "The tenant IDs a-b and a_b map to the same variable prefix EUDIPLO_A_B__, so neither can name environment variables; rename one of the tenant folders",
            },
            {
                file: "info.json",
                message: expect.stringContaining(
                    "${EUDIPLO_A_B__NAME} is not available to tenant 'a-b', which has no variables of its own",
                ),
            },
        ]);
        expect(second.errors).toEqual([
            {
                file: "a_b",
                message:
                    "The tenant IDs a_b and a-b map to the same variable prefix EUDIPLO_A_B__, so neither can name environment variables; rename one of the tenant folders",
            },
        ]);
    });

    it("reads a relative --secret-policy path from the working directory", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeWebhook(tenantDir, "${vault:kv/tenants/root/shop#key}");
        const args = [
            "config",
            "validate",
            "tenant",
            "root",
            "--secret-policy",
            "p.json",
        ];

        await writeFile(join(cwd, "p.json"), JSON.stringify(VAULT_POLICY));
        expect(await runCli(args, context)).toBe(0);

        await writeFile(join(cwd, "p.json"), "{}");
        output.stdout = "";
        expect(await runCli(args, context)).toBe(1);
        expect(output.stdout).toContain(VAULT_REFUSED);
    });

    it("stops on a secret policy file that does not exist", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        const policy = join(cwd, "missing-policy.json");

        const code = await runCli(
            [
                "config",
                "validate",
                "tenant",
                tenantDir,
                "--secret-policy",
                policy,
            ],
            context,
        );

        expect(code).not.toBe(0);
        expect(output.stderr).toContain(
            `--secret-policy ${policy} cannot be read: ENOENT`,
        );
    });

    it("reads secret-policy.json of the configuration folder without --secret-policy", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeWebhook(tenantDir, "${vault:kv/tenants/root/shop#key}");
        const policy = join(cwd, "secret-policy.json");
        const runs = [
            ["config", "validate", "tenant", tenantDir],
            ["config", "validate", "tenants", cwd],
            ["config", "tenant", "validate", "--config-directory", cwd],
        ];

        await writeFile(policy, "{}");
        for (const args of runs) {
            output.stdout = "";
            expect(await runCli(args, context), args.join(" ")).toBe(1);
            expect(output.stdout).toContain(VAULT_REFUSED);
        }

        await writeFile(policy, JSON.stringify(VAULT_POLICY));
        for (const args of runs) {
            output.stdout = "";
            expect(await runCli(args, context), args.join(" ")).toBe(0);
            expect(output.stdout).not.toContain("vault");
        }

        expect(output.stderr).toContain(
            `Checking placeholders and secret references against the secret policy ${policy}`,
        );

        await writeFile(policy, "[]");
        output.stderr = "";
        expect(await runCli(runs[0], context)).not.toBe(0);
        expect(output.stderr).toContain(`Secret policy file ${policy}:`);

        await rm(policy);
        await mkdir(policy);
        output.stderr = "";
        expect(await runCli(runs[1], context)).not.toBe(0);
        expect(output.stderr).toContain(
            `Secret policy file ${policy} cannot be read: EISDIR`,
        );
    });

    it("prefers --secret-policy over secret-policy.json of the configuration folder", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeWebhook(tenantDir, "${vault:kv/tenants/root/shop#key}");
        await writeFile(join(cwd, "secret-policy.json"), "{}");
        const policyDir = await mkdtemp(join(tmpdir(), "eudiplo-cli-policy-"));
        const policy = join(policyDir, "other.json");
        await writeFile(policy, JSON.stringify(VAULT_POLICY));

        const code = await runCli(
            ["config", "validate", "tenants", cwd, "--secret-policy", policy],
            context,
        );

        expect(code).toBe(0);
        expect(output.stderr).not.toContain(
            "Checking placeholders and secret references against the secret policy",
        );
    });

    it("checks as an instance without a policy file with --no-secret-policy", async () => {
        const { context, output, cwd } = await createContext();
        context.env.SHOP_URL = "https://shop.example";
        context.env.PUBLIC_URL = "https://eudiplo.example";
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeResource(tenantDir, "clients", "root.json", {
            clientId: "root",
            secret: "secret",
            description: "${SHOP_URL} at ${PUBLIC_URL}",
            roles: ["issuance:manage"],
        });
        await writeWebhook(tenantDir, "${vault:kv/tenants/root/shop#key}");
        // Would allow the vault reference, and is not valid: neither may be
        // read.
        await writeFile(join(cwd, "secret-policy.json"), "[]");

        for (const args of [
            ["config", "validate", "tenant", tenantDir, "--no-secret-policy"],
            ["config", "validate", "tenants", cwd, "--no-secret-policy"],
            [
                "config",
                "tenant",
                "validate",
                "--config-directory",
                cwd,
                "--no-secret-policy",
            ],
        ]) {
            output.stdout = "";
            output.stderr = "";
            expect(await runCli(args, context), args.join(" ")).toBe(1);
            // The variables and references are still checked.
            expect(output.stdout).toContain(
                "${SHOP_URL} is not available to tenant 'root'",
            );
            expect(output.stdout).toContain(VAULT_REFUSED);
            expect(output.stdout).not.toContain("${PUBLIC_URL}");
            expect(output.stderr).not.toMatch(/secret policy/i);
        }

        // Given both, the last one wins.
        await writeResource(tenantDir, "clients", "root.json", {
            clientId: "root",
            secret: "secret",
            description: "${PUBLIC_URL}",
            roles: ["issuance:manage"],
        });
        const allowing = join(cwd, "allowing.json");
        await writeFile(allowing, JSON.stringify(VAULT_POLICY));
        const base = ["config", "validate", "tenants", cwd];
        output.stdout = "";
        expect(
            await runCli(
                [...base, "--secret-policy", allowing, "--no-secret-policy"],
                context,
            ),
        ).toBe(1);
        expect(output.stdout).toContain(VAULT_REFUSED);
        expect(
            await runCli(
                [...base, "--no-secret-policy", "--secret-policy", allowing],
                context,
            ),
        ).toBe(0);
    });

    it("checks every tenant under a root against --secret-policy, also through config tenant validate", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenantInfo(join(cwd, "root"), { name: "Root Tenant" });
        await writeWebhook(
            join(cwd, "root"),
            "${vault:kv/tenants/root/shop#key}",
        );
        // Outside the root, which holds only tenant folders.
        const policyDir = await mkdtemp(join(tmpdir(), "eudiplo-cli-policy-"));
        const policy = join(policyDir, "p.json");
        const runs = [
            ["config", "validate", "tenants", cwd, "--secret-policy", policy],
            [
                "config",
                "tenant",
                "validate",
                "--config-directory",
                cwd,
                "--secret-policy",
                policy,
            ],
            [
                "config",
                "tenant",
                "validate",
                "root",
                "--config-directory",
                cwd,
                "--secret-policy",
                policy,
            ],
        ];

        await writeFile(policy, "{}");
        for (const args of runs) {
            output.stdout = "";
            expect(await runCli(args, context), args.join(" ")).toBe(1);
            expect(output.stdout).toContain(VAULT_REFUSED);
        }

        await writeFile(policy, JSON.stringify(VAULT_POLICY));
        for (const args of runs) {
            output.stdout = "";
            expect(await runCli(args, context), args.join(" ")).toBe(0);
            expect(output.stdout).not.toContain("vault");
        }
    });

    it.each([
        ["a tenant kms.json", "kms.json"],
        ["any other file of a tenant folder", "clients/root.json"],
    ])(
        "refuses a variable outside the tenant's own in %s, with or without a policy, and takes the renamed one",
        async (_case, file) => {
            const { context, output, cwd } = await createContext();
            context.env.SHOP_VAULT_TOKEN = "vault-token-value";
            context.env.EUDIPLO_ROOT__SHOP_VAULT_TOKEN = "vault-token-value";
            const tenantDir = join(cwd, "root");
            await writeTenantInfo(tenantDir, { name: "Root Tenant" });
            const write = (variable: string) =>
                file === "kms.json"
                    ? writeKms(tenantDir, `\${${variable}}`)
                    : writeResource(tenantDir, "clients", "root.json", {
                          clientId: "root",
                          description: `\${${variable}}`,
                          roles: ["issuance:manage"],
                      });
            const policy = join(cwd, "secret-policy.json");

            await write("SHOP_VAULT_TOKEN");
            for (const extra of [[], ["--secret-policy", policy]]) {
                await writeFile(policy, "{}");
                output.stdout = "";
                const code = await runCli(
                    ["config", "validate", "tenant", tenantDir, ...extra],
                    context,
                );
                expect(code).toBe(1);
                expect(output.stdout).toContain(
                    `${file}\n    \${SHOP_VAULT_TOKEN} is not available to tenant 'root': its files may name only PUBLIC_URL and the variables starting with EUDIPLO_ROOT__. Rename the variable, for example to EUDIPLO_ROOT__SHOP_VAULT_TOKEN`,
                );
                expect(output.stdout).not.toContain("vault-token-value");
                await rm(policy);
            }

            await write("EUDIPLO_ROOT__SHOP_VAULT_TOKEN");
            output.stdout = "";
            expect(
                await runCli(
                    ["config", "validate", "tenant", tenantDir],
                    context,
                ),
            ).toBe(0);
            expect(output.stdout).not.toContain("warning");
            expect(output.stdout).not.toContain("vault-token-value");
        },
    );

    it("refuses the cloud credentials in a tenant kms.json too", async () => {
        const { context, output, cwd } = await createContext();
        context.env.AWS_SECRET_ACCESS_KEY = "instance-credential";
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeKms(tenantDir, "${AWS_SECRET_ACCESS_KEY}");

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain(
            "${AWS_SECRET_ACCESS_KEY} is not available to tenant 'root'",
        );
        expect(output.stdout).not.toContain("instance-credential");
    });

    it("neither warns nor refuses PUBLIC_URL, which every file can use", async () => {
        const { context, output, cwd } = await createContext();
        context.env.PUBLIC_URL = "https://issuer.example";
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeKms(tenantDir, "${PUBLIC_URL}");
        const policy = join(cwd, "secret-policy.json");
        await writeFile(policy, "{}");

        for (const extra of [[], ["--secret-policy", policy]]) {
            output.stdout = "";
            const code = await runCli(
                ["config", "validate", "tenant", tenantDir, ...extra],
                context,
            );
            expect(code).toBe(0);
            expect(output.stdout).not.toContain("PUBLIC_URL");
        }
    });

    it("checks the placeholders against the tenant's own prefix, not another tenant's", async () => {
        const { context, output, cwd } = await createContext();
        context.env.EUDIPLO_ACME__SHOP_URL = "https://shop.example";
        context.env.EUDIPLO_ACME__VAULT_TOKEN = "vault-token-value";
        context.env.EUDIPLO_ACME_SHOP__URL = "https://other.example";
        const tenantDir = join(cwd, "acme");
        await writeTenantInfo(tenantDir, { name: "Acme" });
        await writeKms(tenantDir, "${EUDIPLO_ACME__VAULT_TOKEN}");
        await writeResource(tenantDir, "clients", "acme.json", {
            clientId: "acme",
            secret: "secret",
            // The prefix of tenants acme-shop and beta, not of acme.
            description:
                "${EUDIPLO_ACME__SHOP_URL} ${EUDIPLO_ACME_SHOP__URL} ${EUDIPLO_BETA__URL:x}",
            roles: ["issuance:manage"],
        });

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        const [tenant] = JSON.parse(output.stdout).tenants;
        expect(tenant.warnings).toEqual([]);
        expect(
            tenant.errors.map(
                (error: { file: string; message: string }) =>
                    `${error.file}: ${error.message.split(":")[0]}`,
            ),
        ).toEqual([
            "clients/acme.json: ${EUDIPLO_ACME_SHOP__URL} is not available to tenant 'acme'",
            "clients/acme.json: ${EUDIPLO_BETA__URL} is not available to tenant 'acme'",
        ]);
        expect(output.stdout).not.toMatch(/https:|vault-token/);
    });

    it("refuses a variable the policy grants the instance", async () => {
        const { context, output, cwd } = await createContext();
        context.env.SHOP_VAULT_TOKEN = "vault-token-value";
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeKms(tenantDir, "${SHOP_VAULT_TOKEN}");
        const policy = join(cwd, "secret-policy.json");
        await writeFile(
            policy,
            JSON.stringify({ instance: { env: ["SHOP_*"] } }),
        );

        const code = await runCli(
            [
                "config",
                "validate",
                "tenant",
                tenantDir,
                "--secret-policy",
                policy,
            ],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain(
            "${SHOP_VAULT_TOKEN} is not available to tenant 'root'",
        );
    });

    it.each([
        ["no JSON", "{", "is no valid JSON"],
        [
            "a list instead of an object",
            "[]",
            "(root): Invalid input: expected object",
        ],
        [
            "templates, which were removed",
            JSON.stringify({ templates: { tenant: ["SHOP_URL"] } }),
            "templates: templates.tenant was removed: the files of a tenant folder may name PUBLIC_URL and the variables starting with EUDIPLO_<TENANT>__ without a grant; rename the variables and remove templates",
        ],
        [
            "templates as a list",
            JSON.stringify({ templates: [] }),
            "templates: templates.tenant was removed",
        ],
        [
            "an env grant to a tenant",
            JSON.stringify({ tenants: { root: { env: ["SHOP_*"] } } }),
            "tenants.root.env: a tenant's variables are those starting with EUDIPLO_<TENANT>__ and need no grant; rename the variables and remove this list",
        ],
        [
            "an env grant to every tenant",
            JSON.stringify({ tenants: { "*": { env: ["SHOP_*"] } } }),
            "tenants.*.env: a tenant's variables are those starting with EUDIPLO_<TENANT>__ and need no grant",
        ],
        [
            "an instance grant inside a tenant's variables",
            JSON.stringify({ instance: { env: ["EUDIPLO_ROOT__TOKEN"] } }),
            "instance.env: 'EUDIPLO_ROOT__TOKEN': lies inside the variables of a tenant (EUDIPLO_<TENANT>__), which that tenant can name; use a name outside them",
        ],
    ])("stops on a secret policy file with %s", async (_case, text, reason) => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        const policy = join(cwd, "secret-policy.json");
        await writeFile(policy, text);

        const code = await runCli(
            [
                "config",
                "validate",
                "tenant",
                tenantDir,
                "--secret-policy",
                policy,
            ],
            context,
        );

        expect(code).not.toBe(0);
        expect(output.stderr).toContain(reason);
    });

    it("validates every tenant under a configuration root and collects errors", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenantInfo(join(cwd, "root"), { name: "Root Tenant" });
        await writeResource(join(cwd, "root"), "clients", "root.json", {
            clientId: "root",
            roles: ["issuance:manage"],
        });
        await mkdir(join(cwd, "partner-a"), { recursive: true });

        const code = await runCli(
            ["config", "validate", "tenants", cwd],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain("PASS root");
        expect(output.stdout).toContain("FAIL partner-a");
        expect(output.stdout).toMatch(
            /Validation failed: \d+ error\(s\) in 1 tenant\(s\)\./,
        );
    });

    it("supports a machine-readable json report", async () => {
        const { context, output, cwd } = await createContext();
        await mkdir(join(cwd, "root"), { recursive: true });

        const code = await runCli(
            ["config", "validate", "tenants", cwd, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        const report = JSON.parse(output.stdout);
        expect(report.valid).toBe(false);
        expect(report.summary.tenants).toBe(1);
        expect(report.tenants[0].id).toBe("root");
        expect(report.tenants[0].errors[0]).toMatchObject({
            file: "info.json",
            message: expect.stringContaining("Missing required"),
        });
    });

    it("lists a skipped registrar config file in the json report", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeFile(join(tenantDir, "registrar.json"), "{}", "utf8");

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir, "--format", "json"],
            context,
        );

        expect(code).toBe(0);
        const report = JSON.parse(output.stdout);
        expect(report.valid).toBe(true);
        expect(report.tenants[0].warnings).toEqual([
            {
                file: "registrar.json",
                message: expect.stringMatching(/^registrar\.json is skipped/),
            },
        ]);
    });

    it("fails with a clear error when the configuration root does not exist", async () => {
        const { context, output, cwd } = await createContext();

        const code = await runCli(
            ["config", "validate", "tenants", join(cwd, "missing")],
            context,
        );

        expect(code).toBe(1);
        expect(output.stderr).toContain("Configuration root not found");
    });
});

/** The kind of the files of each folder the tests write. */
const FOLDER_KINDS: Record<string, ConfigResourceKind> = {
    clients: "Client",
    "issuance/credentials": "CredentialConfig",
    "federation-trust-anchors": "FederationTrustAnchor",
    "webhook-endpoints": "WebhookEndpoint",
};

/** A policy that lets tenant root name its Vault secrets under kv/tenants/root/. */
const VAULT_POLICY = {
    sources: {
        vault: {
            address: "https://vault.example",
            auth: { method: "token" },
            mounts: { kv: { version: 2 } },
        },
    },
    tenants: { "*": { vault: ["kv/tenants/{tenant}/"] } },
};

/** Why a Vault reference is refused by an instance without that source. */
const VAULT_REFUSED = "the source 'vault' is not configured on this instance";

async function writeWebhook(tenantDir: string, value: string): Promise<void> {
    await writeResource(tenantDir, "webhook-endpoints", "shop.json", {
        id: "shop",
        name: "Shop",
        url: "https://shop.example/hook",
        auth: {
            type: "apiKey",
            config: { headerName: "x-api-key", value },
        },
    });
}

/** A spec as a document of the current version; a document unchanged. */
function document(kind: ConfigResourceKind, payload: unknown): unknown {
    return payload && typeof payload === "object" && "$schema" in payload
        ? payload
        : {
              $schema: schemaUrl(kind),
              metadata: { generation: 1 },
              spec: payload,
          };
}

async function writeTenantInfo(
    tenantDir: string,
    payload: unknown,
): Promise<void> {
    await mkdir(tenantDir, { recursive: true });
    await writeFile(
        join(tenantDir, "info.json"),
        JSON.stringify(document("Tenant", payload), null, 2),
        "utf8",
    );
}

async function writeKms(tenantDir: string, vaultToken: string): Promise<void> {
    await writeFile(
        join(tenantDir, "kms.json"),
        JSON.stringify({
            providers: [
                {
                    id: "vault",
                    type: "vault",
                    vaultUrl: "https://vault.example",
                    vaultToken,
                },
            ],
        }),
        "utf8",
    );
}

async function writeResource(
    tenantDir: string,
    subfolder: string,
    fileName: string,
    payload: unknown,
): Promise<void> {
    const directory = join(tenantDir, subfolder);
    await mkdir(directory, { recursive: true });
    await writeFile(
        join(directory, fileName),
        JSON.stringify(document(FOLDER_KINDS[subfolder], payload), null, 2),
        "utf8",
    );
}

async function createContext(): Promise<{
    context: CommandContext;
    output: { stdout: string; stderr: string };
    cwd: string;
}> {
    const cwd = await mkdtemp(join(tmpdir(), "eudiplo-cli-config-validate-"));
    const output = { stdout: "", stderr: "" };
    const context: CommandContext = {
        cwd,
        installationMethod: "npm",
        env: {
            PATH: process.env.PATH,
        },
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
