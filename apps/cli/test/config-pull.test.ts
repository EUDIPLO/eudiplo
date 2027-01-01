import { createHash } from "node:crypto";
import {
    mkdir,
    mkdtemp,
    readFile,
    rm,
    symlink,
    writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
    type ConfigBundle,
    ConfigBundleCodec,
} from "@eudiplo/config-format/config-bundle.js";
import {
    type ConfigFile,
    type ConfigResourceKind,
    normalizeDocument,
    resourceId,
    schemaUrl,
} from "@eudiplo/config-format/config-format.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runPortabilityCommand } from "../src/commands/config/portability/action.js";
import { runCli } from "../src/runtime.js";
import type { CliConfig, CommandContext } from "../src/types.js";

const codec = new ConfigBundleCodec();
const config: CliConfig = {
    defaultInstance: "test",
    instances: { test: { target: "external", url: "https://example.test" } },
};
const logo = Buffer.from("new-png-bytes");
const sha256 = (value: Buffer) =>
    createHash("sha256").update(value).digest("hex");

interface Resource {
    kind: ConfigResourceKind;
    spec: Record<string, unknown>;
    ownership?: "unmanaged" | "file-managed" | "detached";
    generation?: number;
}

describe("config pull <tenant-folder>", () => {
    let cwd: string;
    let root: string;
    let output: { stdout: string; stderr: string };
    let context: CommandContext;
    let resources: Resource[];
    let requirements: ConfigBundle["manifest"]["requirements"];
    let answers: string[];
    let exportWarnings: ConfigBundle["manifest"]["warnings"];

    beforeEach(async () => {
        cwd = await mkdtemp(join(tmpdir(), "config-pull-"));
        root = join(cwd, "acme");
        await mkdir(join(root, "images"), { recursive: true });
        // The image of the instance, so that only documents differ.
        await writeFile(join(root, "images", "logo.png"), logo);
        output = { stdout: "", stderr: "" };
        answers = [];
        requirements = [];
        exportWarnings = [];
        resources = [
            {
                kind: "PresentationConfig",
                spec: { id: "age-check", description: "edited in the client" },
                ownership: "detached",
                generation: 4,
            },
            {
                kind: "PresentationConfig",
                spec: { id: "other", description: "instance" },
                ownership: "file-managed",
            },
        ];
        context = {
            cwd,
            installationMethod: "npm",
            env: { EUDIPLO_TOKEN: "test-token" },
            stdout: {
                write: (chunk: string) => {
                    output.stdout += chunk;
                    return true;
                },
            },
            stderr: {
                write: (chunk: string) => {
                    output.stderr += chunk;
                    return true;
                },
            },
            prompt: async () => answers.shift() ?? "",
            fetch: vi.fn(async (url: string | URL | Request) =>
                String(url).endsWith("/api/config-bundles/resources")
                    ? new Response(
                          JSON.stringify(
                              resources.map((resource) => ({
                                  kind: resource.kind,
                                  resourceId: idOf(resource),
                                  ownership: resource.ownership ?? "unmanaged",
                                  generation: resource.generation ?? 1,
                              })),
                          ),
                          { status: 200 },
                      )
                    : new Response(
                          new Uint8Array(
                              codec.encode(
                                  exported(
                                      resources,
                                      requirements,
                                      exportWarnings,
                                  ),
                              ),
                          ),
                          { status: 200 },
                      ),
            ),
        };
    });

    afterEach(async () => {
        await rm(cwd, { recursive: true, force: true });
    });

    const pull = (
        flags: Record<string, string | boolean> = {},
        ...names: string[]
    ) =>
        runPortabilityCommand(
            "pull",
            config,
            { positionals: ["acme", ...names], flags },
            context,
        );
    const put = async (file: string, value: unknown) => {
        await mkdir(dirname(join(root, file)), { recursive: true });
        await writeFile(
            join(root, file),
            typeof value === "string" || Buffer.isBuffer(value)
                ? value
                : `${JSON.stringify(value, null, 2)}\n`,
        );
    };
    const read = async (file: string) =>
        JSON.parse(await readFile(join(root, file), "utf8"));
    const local = (
        kind: ConfigResourceKind,
        spec: Record<string, unknown>,
        metadata?: Record<string, unknown>,
    ) => ({
        $schema: schemaUrl(kind),
        ...(metadata ? { metadata } : {}),
        spec,
    });

    it("shows and writes only the detached resources by default", async () => {
        await put(
            "presentation/age-check.json",
            local("PresentationConfig", {
                id: "age-check",
                description: "file",
            }),
        );
        const other = local("PresentationConfig", {
            id: "other",
            description: "file",
        });
        await put("presentation/other.json", other);

        expect(await pull({ yes: true })).toBe(0);

        expect(output.stdout).toContain(
            "presentation/age-check.json: changed (PresentationConfig/age-check, detached)",
        );
        expect(output.stdout).toContain(
            '  /spec/description: "file" -> "edited in the client"',
        );
        // The image is the one of the instance.
        expect(output.stdout).toContain("1 written, 0 skipped, 1 unchanged");
        expect(output.stdout).toContain("Detached resources stay detached.");
        expect(await read("presentation/age-check.json")).toEqual({
            $schema: schemaUrl("PresentationConfig"),
            // Raised to the stored generation, so the startup import does not
            // skip the file as stale.
            metadata: { generation: 4 },
            spec: { description: "edited in the client", id: "age-check" },
        });
        expect(await read("presentation/other.json")).toEqual(other);
    });

    it("takes a field the export writes as null for one the file leaves out", async () => {
        resources[0].spec = {
            id: "age-check",
            description: "file",
            redirectUri: null,
            dcql_query: { credentials: [{ id: "pid", meta: null }] },
        };
        resources[0].generation = 1;
        const file = local("PresentationConfig", {
            id: "age-check",
            description: "file",
            dcql_query: { credentials: [{ id: "pid" }] },
        });
        await put("presentation/age-check.json", file);

        expect(await pull({ check: true })).toBe(0);
        resources[1].spec = { id: "other", redirectUri: null };
        expect(await pull({ yes: true }, "PresentationConfig/other")).toBe(0);

        expect(await read("presentation/age-check.json")).toEqual(file);
        // A new file is what a folder export writes.
        expect((await read("presentation/other.json")).spec).toEqual({
            id: "other",
            redirectUri: null,
        });
    });

    it("keeps the key order of the file, so that only changed lines differ", async () => {
        resources[0].spec = {
            description: "edited in the client",
            id: "age-check",
            added: true,
            dcql_query: { credentials: [{ format: "dc+sd-jwt", id: "pid" }] },
        };
        resources[0].generation = 1;
        const text = (description: string, added: string) =>
            `{
  "$schema": "${schemaUrl("PresentationConfig")}",
  "spec": {
    "id": "age-check",
    "description": "${description}",
    "dcql_query": {
      "credentials": [
        {
          "id": "pid",
          "format": "dc+sd-jwt"
        }
      ]
    }${added}
  }
}
`;
        await put("presentation/age-check.json", text("file", ""));

        expect(await pull({ yes: true })).toBe(0);

        expect(
            await readFile(join(root, "presentation/age-check.json"), "utf8"),
        ).toBe(text("edited in the client", ',\n    "added": true'));
    });

    it("leaves a file that writes an unset field as null, as a folder export does", async () => {
        resources[0].spec = { id: "age-check", redirectUri: null };
        resources[0].generation = 1;
        const text = `${JSON.stringify(
            local("PresentationConfig", { id: "age-check", redirectUri: null }),
        )}\n`;
        await put("presentation/age-check.json", text);

        expect(await pull({ check: true })).toBe(0);
        expect(await pull({ yes: true })).toBe(0);

        expect(
            await readFile(join(root, "presentation/age-check.json"), "utf8"),
        ).toBe(text);
    });

    it("writes null for a field the file holds and the instance has unset, which clears it on import", async () => {
        resources[0].spec = { id: "age-check", redirectUri: null };
        await put(
            "presentation/age-check.json",
            local("PresentationConfig", {
                id: "age-check",
                redirectUri: "https://a.example",
            }),
        );

        expect(await pull({ yes: true })).toBe(0);

        expect(output.stdout).toContain(
            '  /spec/redirectUri: "https://a.example" -> null',
        );
        expect((await read("presentation/age-check.json")).spec).toEqual({
            id: "age-check",
            redirectUri: null,
        });
    });

    it("writes raised metadata before the spec of a file that had none", async () => {
        resources[0].spec = { id: "age-check", b: 1, a: 2 };
        await put(
            "presentation/age-check.json",
            local("PresentationConfig", { id: "age-check" }),
        );

        expect(await pull({ yes: true })).toBe(0);

        expect(
            await readFile(join(root, "presentation/age-check.json"), "utf8"),
        ).toBe(
            `${JSON.stringify(
                {
                    $schema: schemaUrl("PresentationConfig"),
                    metadata: { generation: 4 },
                    // New keys in code-point order after those of the file.
                    spec: { id: "age-check", a: 2, b: 1 },
                },
                null,
                2,
            )}\n`,
        );
    });

    it("says so when two long values differ only past what it shows", async () => {
        resources[0].spec = {
            id: "age-check",
            description: `${"x".repeat(500)}b`,
        };
        resources[0].generation = 1;
        await put(
            "presentation/age-check.json",
            local("PresentationConfig", {
                id: "age-check",
                description: `${"x".repeat(500)}a`,
            }),
        );

        expect(await pull({ check: true })).toBe(1);

        expect(output.stdout).toContain(
            "… (503 characters) (the values differ further on)\n",
        );
    });

    it("takes an object of unset fields only for one the file leaves out", async () => {
        resources[0].spec = {
            id: "age-check",
            display: { logo: null },
            claims: {},
        };
        resources[0].generation = 1;
        const file = local("PresentationConfig", {
            id: "age-check",
            claims: {},
        });
        await put("presentation/age-check.json", file);

        expect(await pull({ check: true })).toBe(0);
    });

    it("shortens a long value in the diff", async () => {
        resources[0].spec = { id: "age-check", description: "x".repeat(500) };
        await put(
            "presentation/age-check.json",
            local("PresentationConfig", {
                id: "age-check",
                description: "file",
            }),
        );

        expect(await pull({ check: true })).toBe(1);

        expect(output.stdout).toContain(
            `  /spec/description: "file" -> "${"x".repeat(119)}… (502 characters)`,
        );
    });

    it("finds the file of a resource by its ID, not by its name", async () => {
        await put(
            "presentation/checks.json",
            local("PresentationConfig", {
                id: "age-check",
                description: "file",
            }),
        );

        expect(await pull({ yes: true })).toBe(0);

        expect((await read("presentation/checks.json")).spec.description).toBe(
            "edited in the client",
        );
        await expect(read("presentation/age-check.json")).rejects.toThrow();
    });

    it("only reports with --check, and exits with 1 when a file differs", async () => {
        const file = local("PresentationConfig", {
            id: "age-check",
            description: "file",
        });
        await put("presentation/age-check.json", file);

        expect(await pull({ check: true })).toBe(1);

        expect(output.stdout).toContain("1 differ, 1 unchanged");
        expect(await read("presentation/age-check.json")).toEqual(file);
    });

    it("leaves a file that only orders its keys differently", async () => {
        const text = `${JSON.stringify(
            local(
                "PresentationConfig",
                { description: "edited in the client", id: "age-check" },
                { generation: 4 },
            ),
        )}\n`;
        await put("presentation/age-check.json", text);

        expect(await pull({ check: true })).toBe(0);
        expect(await pull({ yes: true })).toBe(0);

        expect(output.stdout).toContain("0 differ, 2 unchanged");
        expect(
            await readFile(join(root, "presentation/age-check.json"), "utf8"),
        ).toBe(text);
    });

    it("asks for each file and skips the ones not confirmed", async () => {
        resources[1].ownership = "detached";
        const first = local("PresentationConfig", {
            id: "age-check",
            description: "file",
        });
        await put("presentation/age-check.json", first);
        await put(
            "presentation/other.json",
            local("PresentationConfig", { id: "other", description: "file" }),
        );
        context.interactive = true;
        answers = ["n", "y"];

        expect(await pull()).toBe(0);

        expect(output.stdout).toContain("1 written, 1 skipped, 1 unchanged");
        expect(await read("presentation/age-check.json")).toEqual(first);
        expect((await read("presentation/other.json")).spec.description).toBe(
            "instance",
        );
    });

    it("shows the changes, then refuses to write without a terminal or --yes", async () => {
        const file = local("PresentationConfig", {
            id: "age-check",
            description: "file",
        });
        await put("presentation/age-check.json", file);

        await expect(pull()).rejects.toThrow(
            "config pull requires --yes in non-interactive mode.",
        );

        expect(output.stdout).toContain("/spec/description");
        expect(await read("presentation/age-check.json")).toEqual(file);
    });

    it("keeps the local value of a secret the instance does not export", async () => {
        resources = [
            {
                kind: "Client",
                spec: {
                    clientId: "portal",
                    roles: ["issuance:manage", "presentation:manage"],
                    secret: "${env:EUDIPLO_ACME__CLIENT_PORTAL_SECRET}",
                },
                ownership: "detached",
            },
        ];
        requirements = [
            {
                code: "CLIENT_SECRET_REQUIRED",
                resource: { kind: "Client", id: "portal" },
                path: "/spec/secret",
                reference: "${env:EUDIPLO_ACME__CLIENT_PORTAL_SECRET}",
                message: "Client secrets are one-way hashed.",
            },
        ];
        await put(
            "clients/portal.json",
            local("Client", {
                clientId: "portal",
                roles: ["issuance:manage"],
                secret: "${env:PORTAL_SECRET}",
            }),
        );

        expect(await pull({ yes: true })).toBe(0);

        expect(output.stdout).toContain(
            "  /spec/secret: local value kept; the instance does not export it",
        );
        expect(output.stdout).not.toContain("value(s) to supply");
        expect((await read("clients/portal.json")).spec).toEqual({
            clientId: "portal",
            roles: ["issuance:manage", "presentation:manage"],
            secret: "${env:PORTAL_SECRET}",
        });
    });

    it("lists the values a new file still needs", async () => {
        resources = [
            {
                kind: "Client",
                spec: {
                    clientId: "portal",
                    secret: "${env:EUDIPLO_ACME__CLIENT_PORTAL_SECRET}",
                },
            },
        ];
        requirements = [
            {
                code: "CLIENT_SECRET_REQUIRED",
                resource: { kind: "Client", id: "portal" },
                path: "/spec/secret",
                reference: "${env:EUDIPLO_ACME__CLIENT_PORTAL_SECRET}",
                message: "Client secrets are one-way hashed.",
            },
        ];

        expect(await pull({ yes: true, all: true })).toBe(0);

        expect(output.stdout).toContain(
            "clients/portal.json: new (Client/portal)",
        );
        expect(output.stdout).toContain(
            "  clients/portal.json /spec/secret: ${env:EUDIPLO_ACME__CLIENT_PORTAL_SECRET} (CLIENT_SECRET_REQUIRED)",
        );
    });

    it("never prints a changed secret value", async () => {
        resources = [
            {
                kind: "WebhookEndpoint",
                spec: {
                    id: "crm",
                    auth: { config: { value: "instance-secret" } },
                },
                ownership: "detached",
            },
        ];
        await put(
            "webhook-endpoints/crm.json",
            local("WebhookEndpoint", {
                id: "crm",
                auth: { config: { value: "file-secret" } },
            }),
        );

        expect(await pull({ check: true })).toBe(1);

        expect(output.stdout).toContain('"[redacted]" -> "[redacted]"\n');
        expect(output.stdout + output.stderr).not.toContain("-secret");
    });

    describe("placeholders", () => {
        beforeEach(async () => {
            resources[0].spec = {
                id: "age-check",
                description: "edited in the client",
                redirectUri: "https://shop.example/done",
            };
            await put(
                "presentation/age-check.json",
                local("PresentationConfig", {
                    id: "age-check",
                    description: "file",
                    redirectUri: "${SHOP_URL}/done",
                }),
            );
        });

        it("keeps one whose value, named in --allow-env, is what the instance holds", async () => {
            context.env.SHOP_URL = "https://shop.example";

            expect(await pull({ yes: true, "allow-env": "SHOP_URL" })).toBe(0);

            expect(output.stdout).not.toContain("redirectUri");
            expect(output.stderr).toBe("");
            expect((await read("presentation/age-check.json")).spec).toEqual({
                id: "age-check",
                description: "edited in the client",
                redirectUri: "${SHOP_URL}/done",
            });
        });

        it("replaces one it cannot compare, and says so", async () => {
            context.env.SHOP_URL = "https://shop.example";

            expect(await pull({ yes: true })).toBe(0);

            expect(output.stdout).toContain(
                '  /spec/redirectUri: "${SHOP_URL}/done" -> "https://shop.example/done"',
            );
            expect(output.stderr).toContain(
                "presentation/age-check.json /spec/redirectUri: the value of the instance replaces ${SHOP_URL}:",
            );
            expect(
                (await read("presentation/age-check.json")).spec.redirectUri,
            ).toBe("https://shop.example/done");
        });

        it("replaces one whose value gives something else, says so and never shows the value", async () => {
            context.env.SHOP_URL = "https://other-shop.example";

            expect(await pull({ yes: true, "allow-env": "SHOP_URL" })).toBe(0);

            expect(output.stderr).toContain(
                "presentation/age-check.json /spec/redirectUri: the value of the instance replaces ${SHOP_URL}:",
            );
            expect(output.stdout + output.stderr).not.toContain("other-shop");
            expect(
                (await read("presentation/age-check.json")).spec.redirectUri,
            ).toBe("https://shop.example/done");
        });
    });

    it("reads a whole ${NAME} in a secret field as the reference the instance holds", async () => {
        resources = [
            {
                kind: "WebhookEndpoint",
                spec: {
                    id: "crm",
                    url: "https://crm.example/hook",
                    auth: {
                        type: "apiKey",
                        config: { headerName: "x", value: "${env:CRM_TOKEN}" },
                    },
                },
                ownership: "detached",
            },
        ];
        const file = local("WebhookEndpoint", {
            id: "crm",
            url: "https://crm.example/hook",
            auth: {
                type: "apiKey",
                config: { headerName: "x", value: "${CRM_TOKEN}" },
            },
        });
        await put("webhook-endpoints/crm.json", file);

        expect(await pull({ check: true })).toBe(0);

        expect(await read("webhook-endpoints/crm.json")).toEqual(file);
    });

    it("redacts a secret value of the file that the instance no longer holds", async () => {
        resources = [
            {
                kind: "Secret",
                spec: { id: "crm", source: { type: "env", name: "CRM" } },
                ownership: "detached",
            },
        ];
        await put(
            "secrets/crm.json",
            local("Secret", {
                id: "crm",
                source: { type: "stored", value: "literal-secret" },
            }),
        );

        expect(await pull({ check: true })).toBe(1);

        expect(output.stdout).toContain(
            '  /spec/source/value: "[redacted]" -> (absent)',
        );
        expect(output.stdout + output.stderr).not.toContain("literal-secret");
    });

    it("never lowers the generation and keeps the other metadata of the file", async () => {
        await put(
            "presentation/age-check.json",
            local(
                "PresentationConfig",
                { id: "age-check", description: "file" },
                { generation: 7, ownership: "file-managed" },
            ),
        );

        expect(await pull({ yes: true })).toBe(0);

        expect((await read("presentation/age-check.json")).metadata).toEqual({
            generation: 7,
            ownership: "file-managed",
        });
    });

    it("leaves a bare kms.json that holds what the instance holds", async () => {
        const spec = { providers: [{ id: "main", type: "db" }] };
        resources = [{ kind: "KmsConfig", spec, ownership: "detached" }];
        const text = JSON.stringify(spec);
        await put("kms.json", text);

        expect(await pull({ yes: true })).toBe(0);

        expect(output.stdout).toContain("0 differ, 2 unchanged");
        expect(await readFile(join(root, "kms.json"), "utf8")).toBe(text);
    });

    it("masks a value from --allow-env that a changed value still holds", async () => {
        context.env.SHOP_URL = "https://shop.example";
        resources[0].spec = {
            id: "age-check",
            redirectUri: "https://shop.example/finished",
        };
        await put(
            "presentation/age-check.json",
            local("PresentationConfig", {
                id: "age-check",
                redirectUri: "${SHOP_URL}/done",
            }),
        );

        expect(await pull({ check: true, "allow-env": "SHOP_URL" })).toBe(1);

        expect(output.stdout).toContain(
            '  /spec/redirectUri: "${SHOP_URL}/done" -> "${SHOP_URL}/finished"',
        );
        expect(output.stdout + output.stderr).not.toContain("shop.example");
    });

    it("writes a changed bare kms.json as a document, without a version change in the diff", async () => {
        resources = [
            {
                kind: "KmsConfig",
                spec: { providers: [{ id: "main", type: "db" }] },
                ownership: "detached",
            },
        ];
        await put("kms.json", { providers: [{ id: "old", type: "db" }] });

        expect(await pull({ yes: true })).toBe(0);

        expect(output.stdout).toContain(
            '  /spec/providers/0/id: "old" -> "main"',
        );
        expect(output.stdout).not.toContain("$schema");
        expect(await read("kms.json")).toMatchObject({
            $schema: schemaUrl("KmsConfig"),
            spec: { providers: [{ id: "main", type: "db" }] },
        });
    });

    it("lists a value the export requires and the file does not have", async () => {
        resources = [
            {
                kind: "Client",
                spec: {
                    clientId: "portal",
                    secret: "${env:EUDIPLO_ACME__CLIENT_PORTAL_SECRET}",
                },
                ownership: "detached",
            },
        ];
        requirements = [
            {
                code: "CLIENT_SECRET_REQUIRED",
                resource: { kind: "Client", id: "portal" },
                path: "/spec/secret",
                reference: "${env:EUDIPLO_ACME__CLIENT_PORTAL_SECRET}",
                message: "Client secrets are one-way hashed.",
            },
        ];
        await put(
            "clients/portal.json",
            local("Client", { clientId: "portal" }),
        );

        expect(await pull({ yes: true })).toBe(0);

        expect(output.stdout).not.toContain("local value kept");
        expect(output.stdout).toContain(
            "  clients/portal.json /spec/secret: ${env:EUDIPLO_ACME__CLIENT_PORTAL_SECRET} (CLIENT_SECRET_REQUIRED)",
        );
        expect((await read("clients/portal.json")).spec.secret).toBe(
            "${env:EUDIPLO_ACME__CLIENT_PORTAL_SECRET}",
        );
    });

    it("prints the warnings of the export without control characters", async () => {
        exportWarnings = [
            { code: "ASSET_SKIPPED", message: "skipped\u001b[2J" },
        ] as ConfigBundle["manifest"]["warnings"];

        expect(await pull({ check: true })).toBe(1);

        expect(output.stderr).toContain("warning ASSET_SKIPPED: skipped?[2J");
    });

    it("refuses a folder with a link that leaves it, and writes nothing through it", async () => {
        await mkdir(join(cwd, "elsewhere"));
        await symlink(join(cwd, "elsewhere"), join(root, "presentation"));

        await expect(pull({ yes: true })).rejects.toThrow(
            "symbolic link points outside the configuration folder",
        );

        await expect(
            readFile(join(cwd, "elsewhere", "age-check.json")),
        ).rejects.toThrow();
    });

    it("does not replace a link at the path of a new file", async () => {
        const shared = local("PresentationConfig", { id: "age-check" });
        await put("shared/age-check.json", shared);
        await mkdir(join(root, "presentation"));
        await symlink(
            join(root, "shared", "age-check.json"),
            join(root, "presentation", "age-check.json"),
        );

        await expect(pull({ yes: true })).rejects.toThrow(
            "presentation/age-check.json exists, but is not a file that holds PresentationConfig/age-check.",
        );

        expect(await read("shared/age-check.json")).toEqual(shared);
    });

    it("does not write over a file that holds another resource", async () => {
        const other = local("PresentationConfig", { id: "something-else" });
        await put("presentation/age-check.json", other);

        await expect(pull({ yes: true })).rejects.toThrow(
            "presentation/age-check.json exists, but does not hold PresentationConfig/age-check. Fix",
        );

        expect(await read("presentation/age-check.json")).toEqual(other);
    });

    it("names the files it could not compare and pulls the rest", async () => {
        await put("presentation/broken.json", "{ not json");
        await put("presentation/bare.json", { id: "bare" });
        await put(
            "presentation/credential.json",
            local("CredentialConfig", { id: "pid" }),
        );
        await put(
            "presentation/age-check.json",
            local("PresentationConfig", {
                id: "age-check",
                description: "file",
            }),
        );
        await put(
            "presentation/copy.json",
            local("PresentationConfig", {
                id: "age-check",
                description: "copy",
            }),
        );

        expect(await pull({ yes: true })).toBe(0);

        expect(output.stderr).toContain(
            "presentation/broken.json: not compared: invalid JSON",
        );
        expect(output.stderr).toContain(
            "presentation/bare.json: not compared: no document envelope; run eudiplo config upgrade first",
        );
        expect(output.stderr).toContain(
            "presentation/credential.json: not compared: contains CredentialConfig, expected PresentationConfig",
        );
        expect(output.stderr).toContain(
            "presentation/copy.json: not compared: PresentationConfig/age-check is also in presentation/age-check.json",
        );
        expect(
            (await read("presentation/age-check.json")).spec.description,
        ).toBe("edited in the client");
        expect((await read("presentation/copy.json")).spec.description).toBe(
            "copy",
        );
    });

    it("writes an image the folder does not have", async () => {
        await rm(join(root, "images", "logo.png"));
        context.interactive = true;
        answers = ["n", "y"];
        await put(
            "presentation/age-check.json",
            local("PresentationConfig", {
                id: "age-check",
                description: "file",
            }),
        );

        expect(await pull()).toBe(0);

        expect(output.stdout).toContain("images/logo.png: new\n");
        expect(await readFile(join(root, "images/logo.png"))).toEqual(logo);
    });

    it("warns about a detached resource the export does not hold", async () => {
        const fetchExport = context.fetch;
        context.fetch = vi.fn(async (url: string | URL | Request) =>
            String(url).endsWith("/resources")
                ? new Response(
                      JSON.stringify([
                          {
                              kind: "TrustList",
                              resourceId: "gone",
                              ownership: "detached",
                          },
                      ]),
                  )
                : fetchExport(url),
        );

        expect(await pull({ check: true })).toBe(0);

        expect(output.stderr).toContain(
            "TrustList/gone: detached, but not part of the export",
        );
    });

    it("writes nothing when the ownership cannot be read", async () => {
        const fetchExport = context.fetch;
        const file = local("PresentationConfig", { id: "age-check" });
        await put("presentation/age-check.json", file);
        let answer = new Response("forbidden", { status: 403 });
        context.fetch = vi.fn(async (url: string | URL | Request) =>
            String(url).endsWith("/resources") ? answer : fetchExport(url),
        );

        await expect(pull({ yes: true })).rejects.toThrow(
            "EUDIPLO API returned 403: forbidden",
        );
        answer = new Response(JSON.stringify({ message: "not a list" }));
        await expect(pull({ yes: true })).rejects.toThrow(
            "The instance did not answer with the list of resource ownership.",
        );

        expect(await read("presentation/age-check.json")).toEqual(file);
    });

    it("takes the folder, resource names and options from the command line", async () => {
        await writeFile(
            join(cwd, "cli.json"),
            JSON.stringify({
                defaultInstance: "test",
                instances: config.instances,
            }),
        );
        context.env.EUDIPLO_CLI_CONFIG = join(cwd, "cli.json");
        context.env.SHOP_URL = "https://shop.example";
        resources[1].spec = {
            id: "other",
            redirectUri: "https://shop.example/x",
        };
        await put(
            "presentation/other.json",
            local("PresentationConfig", {
                id: "other",
                redirectUri: "${SHOP_URL}/y",
            }),
        );

        expect(
            await runCli(
                [
                    "config",
                    "pull",
                    "acme",
                    "PresentationConfig/other",
                    "--check",
                    "--allow-env",
                    "SHOP_URL",
                ],
                context,
            ),
        ).toBe(1);

        expect(output.stdout).toContain(
            "presentation/other.json: changed (PresentationConfig/other)\n",
        );
        expect(output.stdout).toContain("1 differ, 0 unchanged");
        expect(output.stderr).toContain("replaces ${SHOP_URL}:");
    });

    it("writes new resources and changed images with --all", async () => {
        await put("images/logo.png", "old");

        expect(await pull({ yes: true, all: true })).toBe(0);

        expect(output.stdout).toContain(
            "presentation/other.json: new (PresentationConfig/other)",
        );
        expect(output.stdout).toContain("images/logo.png: changed");
        expect(await read("presentation/other.json")).toEqual({
            $schema: schemaUrl("PresentationConfig"),
            metadata: { generation: 1, ownership: "file-managed" },
            spec: { description: "instance", id: "other" },
        });
        expect(await readFile(join(root, "images/logo.png"))).toEqual(logo);
    });

    it("pulls a named resource, whatever its ownership, and leaves images", async () => {
        await put("images/logo.png", "old");

        expect(await pull({ yes: true }, "PresentationConfig/other")).toBe(0);

        expect(output.stdout).toContain("1 written, 0 skipped, 0 unchanged");
        await expect(read("presentation/age-check.json")).rejects.toThrow();
        expect(await readFile(join(root, "images/logo.png"), "utf8")).toBe(
            "old",
        );
    });

    it("pulls a changed image together with the detached resources", async () => {
        await put("images/logo.png", "old");

        expect(await pull({ check: true })).toBe(1);

        expect(output.stdout).toContain("images/logo.png: changed");
    });

    it("never removes a local file the instance no longer has", async () => {
        const gone = local("PresentationConfig", { id: "gone" });
        await put("presentation/gone.json", gone);

        expect(await pull({ yes: true, all: true })).toBe(0);

        expect(await read("presentation/gone.json")).toEqual(gone);
    });

    it("says so when no resource is detached", async () => {
        resources[0].ownership = "file-managed";

        expect(await pull()).toBe(0);

        expect(output.stdout).toContain(
            "No detached resources. Use --all to compare every resource",
        );
    });

    it("refuses a resource the export does not hold", async () => {
        await expect(pull({}, "PresentationConfig/missing")).rejects.toThrow(
            "Not part of the export of tenant acme: PresentationConfig/missing",
        );
    });

    it("refuses --all together with resource names", async () => {
        await expect(
            pull({ all: true }, "PresentationConfig/other"),
        ).rejects.toThrow("Use either --all or resource names, not both.");
    });

    it("refuses the folder of another tenant", async () => {
        await mkdir(join(cwd, "other-tenant"));

        await expect(
            runPortabilityCommand(
                "pull",
                config,
                { positionals: ["other-tenant"], flags: { yes: true } },
                context,
            ),
        ).rejects.toThrow(
            "The folder is named other-tenant, but the token belongs to tenant acme.",
        );
    });

    it("refuses a folder that does not exist and points to the export", async () => {
        await rm(root, { recursive: true });

        await expect(pull({ yes: true })).rejects.toThrow(
            "To write a new folder, use eudiplo config export --output <dir>/.",
        );
    });

    it("does not write over a file it could not read", async () => {
        await put("presentation/age-check.json", "{ not json");

        await expect(pull({ yes: true })).rejects.toThrow(
            "presentation/age-check.json exists, but does not hold PresentationConfig/age-check (invalid JSON).",
        );

        expect(
            await readFile(join(root, "presentation/age-check.json"), "utf8"),
        ).toBe("{ not json");
    });
});

const idOf = (resource: Resource): string =>
    resourceId({
        $schema: schemaUrl(resource.kind),
        spec: resource.spec,
    } as ConfigFile);

function exported(
    resources: Resource[],
    requirements: ConfigBundle["manifest"]["requirements"],
    warnings: ConfigBundle["manifest"]["warnings"],
): ConfigBundle {
    const documents = resources.map(
        (resource): ConfigFile => ({
            $schema: schemaUrl(resource.kind),
            metadata: {
                generation: resource.generation ?? 1,
                // The export writes a detached resource as unmanaged.
                ownership:
                    resource.ownership === "file-managed"
                        ? "file-managed"
                        : "unmanaged",
            } as ConfigFile["metadata"],
            spec: resource.spec,
        }),
    );
    return {
        manifest: {
            format: "eudiplo.config-bundle",
            formatVersion: 2,
            sourceVersion: "test",
            exportedAt: "2026-12-31T00:00:00.000Z",
            tenant: "acme",
            resources: documents.map((file) => {
                const { kind } = normalizeDocument(file);
                return {
                    kind,
                    id: resourceId(file),
                    $schema: file.$schema as string,
                    path: `${kind}/${resourceId(file)}.json`,
                    sha256: sha256(Buffer.from(JSON.stringify(file))),
                    ownership: "file-managed",
                    generation: 1,
                };
            }),
            assets: [
                {
                    path: "images/logo.png",
                    contentType: "image/png",
                    sha256: sha256(logo),
                },
            ],
            requirements,
            warnings,
        },
        documents,
        assets: [
            {
                path: "images/logo.png",
                contentType: "image/png",
                sha256: sha256(logo),
                data: logo.toString("base64"),
            },
        ],
    };
}
