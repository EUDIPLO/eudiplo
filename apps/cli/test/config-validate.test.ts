import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
    bareConfigFileIssue,
    type ConfigResourceKind,
    schemaUrl,
} from "@eudiplo/config-format/config-format.js";
import { invalidDestinationsMessage } from "@eudiplo/config-format/secret-destinations.js";
import {
    TENANT_FOLDER_IMAGES,
    TENANT_FOLDER_RESOURCES,
} from "@eudiplo/config-format/tenant-folder.js";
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

    it("creates a tenant folder with a directory for every resource kind, secrets included", async () => {
        const { context, cwd } = await createContext();

        expect(
            await runCli(
                [
                    "config",
                    "tenant",
                    "create",
                    "acme",
                    "--config-directory",
                    cwd,
                ],
                context,
            ),
        ).toBe(0);

        const tenantDir = join(cwd, "acme");
        const directories = TENANT_FOLDER_RESOURCES.flatMap((resource) =>
            "directory" in resource ? [resource.directory] : [],
        );
        expect(directories).toEqual(
            expect.arrayContaining([
                "secrets",
                "issuance/policies",
                "federation-trust-anchors",
            ]),
        );
        for (const directory of [...directories, TENANT_FOLDER_IMAGES])
            expect(
                (await stat(join(tenantDir, directory))).isDirectory(),
                directory,
            ).toBe(true);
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

    it("passes for a valid secret document and counts it as a secret", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "acme");
        await writeTenantInfo(tenantDir, { name: "Acme" });
        await writeResource(tenantDir, "secrets", "crm.json", CRM_SECRET);

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir],
            context,
        );

        expect(output.stdout).toContain("PASS acme");
        expect(output.stdout).toContain("1 secret");
        expect(code).toBe(0);
    });

    it("reports a secret document with a path in destinations or another tenant's variable, with its file and path", async () => {
        const { context, output, cwd } = await createContext();
        context.env.EUDIPLO_BETA__CRM = "crm-key-value";
        const tenantDir = join(cwd, "acme");
        await writeTenantInfo(tenantDir, { name: "Acme" });
        await writeResource(tenantDir, "secrets", "crm.json", {
            ...CRM_SECRET,
            destinations: ["https://crm.example", "https://crm.example/api"],
        });
        await writeResource(tenantDir, "secrets", "erp.json", {
            ...CRM_SECRET,
            id: "erp",
            source: { type: "stored", value: "${EUDIPLO_BETA__CRM}" },
        });

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        const [tenant] = JSON.parse(output.stdout).tenants;
        expect(
            tenant.errors.map(
                (error: { file: string; path: string }) =>
                    `${error.file} ${error.path}`,
            ),
        ).toEqual([
            "secrets/crm.json /spec/destinations/1",
            "secrets/erp.json /spec/source/value",
        ]);
        expect(tenant.errors[0].message).toBe(
            invalidDestinationsMessage(["https://crm.example/api"]),
        );
        expect(output.stdout).not.toContain("crm-key-value");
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

    it("writes every error path as a JSON pointer from the root of the file", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeResource(tenantDir, "clients", "broken.json", {
            clientId: "broken",
            description: 42,
            // roles is required and missing
        });

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        const [tenant] = JSON.parse(output.stdout).tenants;
        // As the backend's plan reports them: a missing property at the
        // object that lacks it.
        expect(
            tenant.errors.map((error: { path: string }) => error.path).sort(),
        ).toEqual(["/spec", "/spec/description"]);
    });

    it("writes the paths of a bare kms.json as the file has them, without /spec", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeFile(
            join(tenantDir, "kms.json"),
            JSON.stringify({ providers: [{ id: 42, type: "vault" }] }),
            "utf8",
        );

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        const [tenant] = JSON.parse(output.stdout).tenants;
        const paths = tenant.errors.map(
            (error: { path: string }) => error.path,
        );
        expect(paths).toContain("/providers/0/id");
        for (const path of paths) expect(path).toMatch(/^\/providers(\/|$)/);

        // A property missing at the root of the file is reported at "/".
        await writeFile(join(tenantDir, "kms.json"), "{}", "utf8");
        output.stdout = "";
        expect(
            await runCli(
                ["config", "validate", "tenant", tenantDir, "--format", "json"],
                context,
            ),
        ).toBe(1);
        expect(
            JSON.parse(output.stdout).tenants[0].errors.map(
                (error: { path: string }) => error.path,
            ),
        ).toEqual(["/"]);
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
                path: "/spec/secret",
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

    it("refuses tenants in a tenant kms.json", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeFile(
            join(tenantDir, "kms.json"),
            JSON.stringify({
                providers: [
                    {
                        id: "own",
                        type: "vault",
                        vaultUrl: "https://vault.example",
                        vaultToken: "token",
                        tenants: ["root"],
                    },
                ],
            }),
        );

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        const [tenant] = JSON.parse(output.stdout).tenants;
        expect(tenant.errors).toEqual([
            {
                file: "kms.json",
                path: "/spec/providers/0/tenants",
                message: expect.stringContaining(
                    "tenants is a setting of the global kms.json",
                ),
            },
        ]);
    });

    it("reports providers of a tenant kms.json that use the backend's host or AWS identity", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeFile(
            join(tenantDir, "kms.json"),
            JSON.stringify({
                providers: [
                    {
                        id: "hsm",
                        type: "pkcs11",
                        library: "/usr/lib/softhsm/libsofthsm2.so",
                        slot: "0",
                        pin: "1234",
                    },
                    {
                        id: "signer",
                        type: "http",
                        baseUrl: "https://signer.example",
                        auth: {
                            type: "mtls",
                            certFile: "/etc/certs/a.crt",
                            keyFile: "/etc/certs/a.key",
                        },
                    },
                    { id: "aws", type: "aws-kms", region: "eu-central-1" },
                    {
                        id: "aws-own",
                        type: "aws-kms",
                        region: "eu-central-1",
                        accessKeyId: "AKIA",
                        secretAccessKey: "secret",
                    },
                ],
            }),
        );

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir, "--format", "json"],
            context,
        );

        expect(code).toBe(1);
        const [tenant] = JSON.parse(output.stdout).tenants;
        expect(tenant.errors).toEqual([
            {
                file: "kms.json",
                path: "/spec/providers/0/type",
                message: expect.stringMatching(
                    /^providers\[0\] \('hsm'\) is a pkcs11 provider: .*global kms\.json/,
                ),
            },
            {
                file: "kms.json",
                path: "/spec/providers/1/auth/type",
                message: expect.stringContaining("('signer') uses mTLS"),
            },
            {
                file: "kms.json",
                path: "/spec/providers/2/accessKeyId",
                message: expect.stringContaining(
                    "('aws') needs accessKeyId and secretAccessKey",
                ),
            },
        ]);
    });

    it("accepts these providers in the global kms.json", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenantInfo(join(cwd, "root"), { name: "Root Tenant" });
        await writeFile(
            join(cwd, "kms.json"),
            JSON.stringify({
                providers: [
                    { id: "db", type: "db" },
                    {
                        id: "hsm",
                        type: "pkcs11",
                        library: "/usr/lib/softhsm/libsofthsm2.so",
                        slot: "0",
                        pin: "1234",
                        tenants: ["root"],
                    },
                    { id: "aws", type: "aws-kms", region: "eu-central-1" },
                ],
            }),
        );

        const code = await runCli(
            ["config", "validate", "tenants", cwd, "--format", "json"],
            context,
        );

        const { instance } = JSON.parse(output.stdout);
        expect(instance.errors).toEqual([]);
        expect(code, output.stdout + output.stderr).toBe(0);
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
                path: "/spec/secret",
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
        await writeWebhook(tenantDir, "${env:SHOP_KEY}");
        const args = [
            "config",
            "validate",
            "tenant",
            "root",
            "--secret-policy",
            "p.json",
        ];

        await writeFile(join(cwd, "p.json"), JSON.stringify(BOUND_POLICY));
        expect(await runCli(args, context)).toBe(0);

        await writeFile(join(cwd, "p.json"), "{}");
        output.stdout = "";
        expect(await runCli(args, context)).toBe(1);
        expect(output.stdout).toContain(GRANT_REFUSED);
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
        await writeWebhook(tenantDir, "${env:SHOP_KEY}");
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
            expect(output.stdout).toContain(GRANT_REFUSED);
        }

        await writeFile(policy, JSON.stringify(BOUND_POLICY));
        for (const args of runs) {
            output.stdout = "";
            expect(await runCli(args, context), args.join(" ")).toBe(0);
            expect(output.stdout).not.toContain("SHOP_KEY");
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
        await writeWebhook(tenantDir, "${env:SHOP_KEY}");
        await writeFile(join(cwd, "secret-policy.json"), "{}");
        const policyDir = await mkdtemp(join(tmpdir(), "eudiplo-cli-policy-"));
        const policy = join(policyDir, "other.json");
        await writeFile(policy, JSON.stringify(BOUND_POLICY));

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
        await writeWebhook(tenantDir, "${env:SHOP_KEY}");
        // Would not grant the reference, and is not valid: neither may be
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
            expect(output.stdout).toContain(GRANT_REFUSED);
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
        await writeFile(allowing, JSON.stringify(BOUND_POLICY));
        const base = ["config", "validate", "tenants", cwd];
        output.stdout = "";
        expect(
            await runCli(
                [...base, "--secret-policy", allowing, "--no-secret-policy"],
                context,
            ),
        ).toBe(1);
        expect(output.stdout).toContain(GRANT_REFUSED);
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
        await writeWebhook(join(cwd, "root"), "${env:SHOP_KEY}");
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
            expect(output.stdout).toContain(GRANT_REFUSED);
        }

        await writeFile(policy, JSON.stringify(BOUND_POLICY));
        for (const args of runs) {
            output.stdout = "";
            expect(await runCli(args, context), args.join(" ")).toBe(0);
            expect(output.stdout).not.toContain("SHOP_KEY");
        }
    });

    it.each([
        [
            "a tenant kms.json credential, which is a secret reference",
            "kms.json",
            "kms.json\n    /providers/0/vaultToken: ${env:SHOP_VAULT_TOKEN} is refused: no grant of tenant 'root' covers it; name a variable starting with EUDIPLO_ROOT__, which is the tenant's own",
        ],
        [
            "any other file of a tenant folder",
            "clients/root.json",
            "clients/root.json\n    ${SHOP_VAULT_TOKEN} is not available to tenant 'root': its files may name only PUBLIC_URL and the variables starting with EUDIPLO_ROOT__. Rename the variable, for example to EUDIPLO_ROOT__SHOP_VAULT_TOKEN",
        ],
    ])(
        "refuses a variable outside the tenant's own in %s, with or without a policy, and takes the renamed one",
        async (_case, file, message) => {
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
                expect(output.stdout).toContain(message);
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
            "${env:AWS_SECRET_ACCESS_KEY} is refused: no grant of tenant 'root' covers it",
        );
        expect(output.stdout).not.toContain("instance-credential");
    });

    it("neither warns nor refuses PUBLIC_URL, which every file can use outside secret fields", async () => {
        const { context, output, cwd } = await createContext();
        context.env.PUBLIC_URL = "https://issuer.example";
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeFile(
            join(tenantDir, "kms.json"),
            JSON.stringify({
                providers: [
                    {
                        id: "vault",
                        type: "vault",
                        vaultUrl: "${PUBLIC_URL}",
                        vaultToken: "${EUDIPLO_ROOT__VAULT_TOKEN}",
                    },
                ],
            }),
        );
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

    it("refuses a bound secret in a field its grant does not list", async () => {
        const { context, output, cwd } = await createContext();
        context.env.SHOP_KEY = "shop-key-value";
        const tenantDir = join(cwd, "root");
        await writeTenantInfo(tenantDir, { name: "Root Tenant" });
        await writeKms(tenantDir, "${SHOP_KEY}");
        const policy = join(cwd, "secret-policy.json");
        await writeFile(policy, JSON.stringify(BOUND_POLICY));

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
            "/providers/0/vaultToken: ${env:SHOP_KEY} is refused: tenant 'root' may use it only in WebhookEndpoint:auth.config.value, not in KmsConfig:providers.*.vaultToken",
        );
        expect(output.stdout).not.toContain("shop-key-value");
    });

    it.each([
        ["no JSON", "{", "the file is no valid JSON"],
        ["a list instead of an object", "[]", "the file is no JSON object"],
        [
            "templates, which were removed",
            JSON.stringify({ templates: { tenant: ["SHOP_URL"] } }),
            "(root): templates.tenant was removed: the files of a tenant folder may name PUBLIC_URL and the variables starting with EUDIPLO_<TENANT>__",
        ],
        [
            "templates as a list",
            JSON.stringify({ templates: [] }),
            "(root): templates.tenant was removed",
        ],
        [
            "instance grants, which were removed",
            JSON.stringify({ instance: { env: ["SHOP_*"] } }),
            "(root): instance was removed: the operator's global files may name every variable that is no setting of EUDIPLO, and every key of a listed Vault mount, outside the tenants' references",
        ],
        [
            "sources, which were removed",
            JSON.stringify({
                sources: { vault: { address: "https://vault.example" } },
            }),
            "(root): sources was removed: configure Vault with the SECRET_VAULT_* environment variables",
        ],
        [
            "an env grant to a tenant",
            JSON.stringify({ tenants: { root: { env: ["SHOP_*"] } } }),
            "tenants.root: env grants were removed: a tenant's variables are those starting with EUDIPLO_<TENANT>__ and need no grant",
        ],
        [
            "an env grant to every tenant",
            JSON.stringify({ tenants: { "*": { env: ["SHOP_*"] } } }),
            "tenants.*: env grants were removed",
        ],
        [
            "a vault grant to a tenant",
            JSON.stringify({ tenants: { acme: { vault: ["kv/acme/"] } } }),
            "tenants.acme: vault grants were removed: a tenant's Vault secrets are those below <mount>/eudiplo/<tenant>/ and need no grant",
        ],
        [
            "a bound grant inside a tenant's variables",
            JSON.stringify({
                tenants: {
                    root: {
                        bound: [
                            {
                                ref: "${env:EUDIPLO_ROOT__TOKEN}",
                                fields: ["WebhookEndpoint:auth.config.value"],
                                destinations: ["https://shop.example"],
                            },
                        ],
                    },
                },
            }),
            "tenants.root.bound.0.ref: lies inside the variables of a tenant (EUDIPLO_<TENANT>__), which that tenant can name; use a name outside them",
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

    it("reads a whole ${NAME} in a key chain's d, a kms.json credential and the publication key of info.json as references", async () => {
        const { context, output, cwd } = await createContext();
        // Read when they are used, so they need no value; a placeholder
        // would.
        const tenantDir = join(cwd, "acme");
        await writeTenantInfo(tenantDir, {
            name: "Acme",
            statusListPublication: {
                type: "s3",
                endpoint: "https://s3.eu-central-1.amazonaws.com",
                region: "eu-central-1",
                bucket: "status",
                accessKeyId: "AKIAEXAMPLE",
                secretAccessKey: "${EUDIPLO_ACME__STATUS_SECRET}",
                publicBaseUrl: "https://status.example.com",
            },
        });
        await writeKms(tenantDir, "${EUDIPLO_ACME__VAULT_TOKEN}");
        await writeResource(tenantDir, "key-chains", "status.json", {
            id: "status",
            usageType: "statusList",
            keySource: {
                type: "private-jwk",
                jwk: { ...STATUS_JWK, d: "${EUDIPLO_ACME__KEY_D}" },
            },
        });

        const read = await runCli(
            ["config", "validate", "tenant", tenantDir, "--format", "json"],
            context,
        );

        // The publication key sends its value out, so it takes the tenant's
        // own reference only through a secret of the tenant: the refusal
        // shows that the placeholder is read as ${env:…}.
        expect(
            JSON.parse(output.stdout).tenants[0].errors.map(
                (error: { file: string; path: string; message: string }) =>
                    `${error.file} ${error.path}: ${error.message}`,
            ),
        ).toEqual([
            expect.stringMatching(
                /^info\.json \/spec\/statusListPublication\/secretAccessKey: \$\{env:EUDIPLO_ACME__STATUS_SECRET\} is refused: .*only through a secret of the tenant/,
            ),
        ]);
        expect(read).toBe(1);

        // Outside the tenant's own variables, each is refused as a reference.
        await writeTenantInfo(tenantDir, {
            name: "Acme",
            statusListPublication: {
                type: "s3",
                endpoint: "https://s3.eu-central-1.amazonaws.com",
                region: "eu-central-1",
                bucket: "status",
                accessKeyId: "AKIAEXAMPLE",
                secretAccessKey: "${STATUS_SECRET}",
                publicBaseUrl: "https://status.example.com",
            },
        });
        await writeKms(tenantDir, "${VAULT_TOKEN}");
        await writeResource(tenantDir, "key-chains", "status.json", {
            id: "status",
            usageType: "statusList",
            keySource: {
                type: "private-jwk",
                jwk: { ...STATUS_JWK, d: "${KEY_D}" },
            },
        });
        output.stdout = "";
        const refused = await runCli(
            ["config", "validate", "tenant", tenantDir, "--format", "json"],
            context,
        );

        expect(refused).toBe(1);
        expect(
            JSON.parse(output.stdout).tenants[0].errors.map(
                (error: { file: string; path: string; message: string }) =>
                    `${error.file} ${error.path}: ${error.message.split(";")[0]}`,
            ),
        ).toEqual([
            "info.json /spec/statusListPublication/secretAccessKey: ${env:STATUS_SECRET} is refused: no grant of tenant 'acme' covers it",
            "kms.json /providers/0/vaultToken: ${env:VAULT_TOKEN} is refused: no grant of tenant 'acme' covers it",
            "key-chains/status.json /spec/keySource/jwk/d: ${env:KEY_D} is refused: a key chain's private key is kept among the tenant's keys: name a variable starting with EUDIPLO_ACME__KEY_",
        ]);
    });

    it("keeps EUDIPLO_<TENANT>__KEY_… and <mount>/eudiplo/<tenant>/keys/ to a key chain's d, and d to them", async () => {
        const { context, output, cwd } = await createContext();
        context.env.SECRET_VAULT_MOUNTS = "kv:2";
        const tenantDir = join(cwd, "acme");
        await writeTenantInfo(tenantDir, { name: "Acme" });
        const writeKey = (d: string) =>
            writeResource(tenantDir, "key-chains", "status.json", {
                id: "status",
                usageType: "statusList",
                keySource: {
                    type: "private-jwk",
                    jwk: { ...STATUS_JWK, d },
                },
            });
        const run = async () => {
            output.stdout = "";
            return runCli(["config", "validate", "tenant", tenantDir], context);
        };

        // d may name the tenant's keys.
        for (const d of [
            "${EUDIPLO_ACME__KEY_ROOT}",
            "${env:EUDIPLO_ACME__KEY_ROOT}",
            "${vault:kv/eudiplo/acme/keys/root#d}",
        ]) {
            await writeKey(d);
            expect(await run(), d).toBe(0);
        }

        // d may name nothing else of the tenant's own, with where keys go.
        for (const [d, reference, hint] of [
            [
                "${EUDIPLO_ACME__ROOT}",
                "${env:EUDIPLO_ACME__ROOT}",
                "name a variable starting with EUDIPLO_ACME__KEY_",
            ],
            [
                "${vault:kv/eudiplo/acme/root#d}",
                "${vault:kv/eudiplo/acme/root#d}",
                "name a secret below kv/eudiplo/acme/keys/",
            ],
        ]) {
            await writeKey(d);
            expect(await run(), d).toBe(1);
            expect(output.stdout).toContain(
                `${reference} is refused: a key chain's private key is kept among the tenant's keys: ${hint}`,
            );
        }
        await rm(join(tenantDir, "key-chains"), { recursive: true });

        // No other field may name the tenant's keys.
        for (const value of [
            "${EUDIPLO_ACME__KEY_ROOT}",
            "${vault:kv/eudiplo/acme/keys/root#d}",
        ]) {
            await writeWebhook(tenantDir, value);
            expect(await run(), value).toBe(1);
            expect(output.stdout).toContain(
                "is refused: tenant 'acme' keeps it to the private keys of key chains (KeyChain:keySource.*.d), not WebhookEndpoint:auth.config.value",
            );
        }
    });

    it("refuses a default in a key chain's d and a kms.json credential", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "acme");
        await writeTenantInfo(tenantDir, { name: "Acme" });
        await writeKms(tenantDir, "${EUDIPLO_ACME__VAULT_TOKEN:fallback}");
        await writeResource(tenantDir, "key-chains", "status.json", {
            id: "status",
            usageType: "statusList",
            keySource: {
                type: "private-jwk",
                jwk: { ...STATUS_JWK, d: "${EUDIPLO_ACME__KEY_D:fallback}" },
            },
        });

        const code = await runCli(
            ["config", "validate", "tenant", tenantDir],
            context,
        );

        expect(code).toBe(1);
        expect(output.stdout).toContain(
            "/providers/0/vaultToken: ${EUDIPLO_ACME__VAULT_TOKEN} in a secret field is read when it is used and has no default",
        );
        expect(output.stdout).toContain(
            "/spec/keySource/jwk/d: ${EUDIPLO_ACME__KEY_D} in a secret field is read when it is used and has no default",
        );
        expect(output.stdout).not.toContain("fallback");
    });

    it("accepts a tenant's Vault secrets below <mount>/eudiplo/<tenant>/ of SECRET_VAULT_MOUNTS and refuses others", async () => {
        const { context, output, cwd } = await createContext();
        const tenantDir = join(cwd, "acme");
        await writeTenantInfo(tenantDir, { name: "Acme" });
        await writeClient(tenantDir, "${vault:kv/eudiplo/acme/shop#key}");
        await writeKms(tenantDir, "${vault:kv/eudiplo/acme/kms#token}");
        const run = async () => {
            output.stdout = "";
            return runCli(["config", "validate", "tenant", tenantDir], context);
        };

        // Without SECRET_VAULT_MOUNTS the CLI knows no Vault mount.
        expect(await run()).toBe(1);
        expect(output.stdout).toContain(
            "${vault:kv/eudiplo/acme/shop#key} is refused: the source 'vault' is not configured on this instance",
        );

        context.env.SECRET_VAULT_MOUNTS = "kv:2";
        expect(await run()).toBe(0);

        for (const [reference, reason] of [
            [
                "${vault:kv/shop#key}",
                "no grant of tenant 'acme' covers it; name a secret below kv/eudiplo/acme/, which is the tenant's own",
            ],
            [
                "${vault:kv/eudiplo/beta/shop#key}",
                "no grant of tenant 'acme' covers it",
            ],
            [
                "${vault:other/eudiplo/acme/shop#key}",
                "'other' is no KV mount this instance lists for references",
            ],
        ]) {
            await writeClient(tenantDir, reference);
            expect(await run(), reference).toBe(1);
            expect(output.stdout).toContain(
                `${reference} is refused: ${reason}`,
            );
        }

        context.env.SECRET_VAULT_MOUNTS = "kv";
        output.stderr = "";
        expect(await run()).not.toBe(0);
        expect(output.stderr).toContain(
            "SECRET_VAULT_MOUNTS: 'kv' is no KV mount; write <mount>:<version>",
        );
    });

    it("accepts tenants in the global kms.json and warns about one without a folder", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenantInfo(join(cwd, "acme"), { name: "Acme" });
        const hsm = {
            id: "hsm",
            type: "vault",
            vaultUrl: "https://vault.example",
            vaultToken: "${OPERATOR_VAULT_TOKEN}",
            tenants: ["acme", "missing"],
        };
        const write = (spec: unknown) =>
            writeFile(join(cwd, "kms.json"), JSON.stringify(spec));
        const run = async () => {
            output.stdout = "";
            const code = await runCli(
                ["config", "validate", "tenants", cwd, "--format", "json"],
                context,
            );
            const { instance } = JSON.parse(output.stdout);
            return { code, instance };
        };

        await write({ providers: [{ id: "db", type: "db" }, hsm] });
        const accepted = await run();
        expect(accepted.code).toBe(0);
        expect(accepted.instance.errors).toEqual([]);
        expect(accepted.instance.warnings).toEqual([
            {
                file: "kms.json",
                message: expect.stringContaining(
                    "providers[1] ('hsm').tenants names 'missing', which is no tenant folder",
                ),
            },
        ]);

        await write({ providers: [{ ...hsm, tenants: ["Acme"] }] });
        const invalidId = await run();
        expect(invalidId.code).toBe(1);
        expect(invalidId.instance.errors).toEqual([
            expect.objectContaining({
                path: "/providers/0/tenants",
                message: expect.stringContaining(
                    "tenants must be a non-empty list of tenant IDs",
                ),
            }),
        ]);

        await write({ defaultProvider: "hsm", providers: [hsm] });
        const refused = await run();
        expect(refused.code).toBe(1);
        expect(refused.instance.errors).toEqual([
            {
                file: "kms.json",
                path: "/providers/0/tenants",
                message: expect.stringContaining(
                    "('hsm') is the default provider and must be usable by every tenant",
                ),
            },
        ]);
    });

    it("accepts a credential that names a secret in a tenant kms.json and refuses it in the global one", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenantInfo(join(cwd, "acme"), { name: "Acme" });
        const named = {
            providers: [
                {
                    id: "vault",
                    type: "vault",
                    vaultUrl: "https://vault.example",
                    vaultToken: { secretRef: "vault-token" },
                },
            ],
        };
        // A bare file, read as KmsConfig v3.
        await writeFile(join(cwd, "acme", "kms.json"), JSON.stringify(named));
        const run = async () => {
            output.stdout = "";
            const code = await runCli(
                ["config", "validate", "tenants", cwd, "--format", "json"],
                context,
            );
            return { code, report: JSON.parse(output.stdout) };
        };

        const tenantOnly = await run();
        expect(tenantOnly.code).toBe(0);
        expect(tenantOnly.report.tenants[0].errors).toEqual([]);

        await writeFile(join(cwd, "kms.json"), JSON.stringify(named));
        const global = await run();
        expect(global.code).toBe(1);
        expect(global.report.tenants[0].errors).toEqual([]);
        expect(global.report.instance.errors).toEqual([
            {
                file: "kms.json",
                path: "/providers/0/vaultToken",
                message: expect.stringContaining(
                    "names the secret 'vault-token' of a tenant, which only a tenant's own KMS provider can do",
                ),
            },
        ]);
    });

    it("checks the global kms.json with or without a policy file, as the instance's", async () => {
        const { context, output, cwd } = await createContext();
        await writeTenantInfo(join(cwd, "acme"), { name: "Acme" });
        // The instance may name any variable, also as a whole ${NAME}.
        await writeKms(cwd, "${OPERATOR_VAULT_TOKEN}");

        expect(
            await runCli(["config", "validate", "tenants", cwd], context),
        ).toBe(0);
        expect(output.stdout).toContain("PASS instance (global kms.json)");

        await writeKms(cwd, "${vault:kv/operator/kms#token}");
        output.stdout = "";
        expect(
            await runCli(
                ["config", "validate", "tenants", cwd, "--no-secret-policy"],
                context,
            ),
        ).toBe(1);
        expect(output.stdout).toContain(
            "/providers/0/vaultToken: ${vault:kv/operator/kms#token} is refused: the source 'vault' is not configured on this instance",
        );

        context.env.SECRET_VAULT_MOUNTS = "kv:2";
        output.stdout = "";
        expect(
            await runCli(["config", "validate", "tenants", cwd], context),
        ).toBe(0);

        await writeKms(cwd, "${OPERATOR_VAULT_TOKEN:fallback}");
        output.stdout = "";
        expect(
            await runCli(["config", "validate", "tenants", cwd], context),
        ).toBe(1);
        expect(output.stdout).toContain(
            "/providers/0/vaultToken: ${OPERATOR_VAULT_TOKEN} in a secret field is read when it is used and has no default",
        );
        expect(output.stdout).not.toContain("fallback");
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
/** The public part of the demo status list key; `d` is set per test. */
const STATUS_JWK = {
    crv: "P-256",
    kty: "EC",
    x: "sSdNHYiCOK0E8lNE9rUQLUN3MbVeDnxjRwVwRiI9BqY",
    y: "xRP83r38x_MYGsteGhUW25Q0XVXA-ZRXlP38a8URPDg",
    alg: "ES256",
};

const FOLDER_KINDS: Record<string, ConfigResourceKind> = {
    clients: "Client",
    "issuance/credentials": "CredentialConfig",
    "federation-trust-anchors": "FederationTrustAnchor",
    "webhook-endpoints": "WebhookEndpoint",
    "key-chains": "KeyChain",
    secrets: "Secret",
};

const CRM_SECRET = {
    id: "crm",
    uses: ["WebhookEndpoint:auth.config.value"],
    destinations: ["https://crm.example"],
    source: { type: "stored", value: "crm-api-key" },
};

/** A bound grant of an operator secret to tenant root's webhook API key. */
const BOUND_POLICY = {
    tenants: {
        root: {
            bound: [
                {
                    ref: "${env:SHOP_KEY}",
                    fields: ["WebhookEndpoint:auth.config.value"],
                    destinations: ["https://shop.example"],
                },
            ],
        },
    },
};
const GRANT_REFUSED =
    "${env:SHOP_KEY} is refused: no grant of tenant 'root' covers it";

/** A client of the built-in authorization server whose secret is `secret`. */
async function writeClient(tenantDir: string, secret: string): Promise<void> {
    await writeResource(tenantDir, "clients", "shop.json", {
        clientId: "shop",
        secret,
        roles: ["issuance:manage"],
    });
}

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
