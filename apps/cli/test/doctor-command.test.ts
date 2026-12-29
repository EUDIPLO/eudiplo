import { EventEmitter } from "node:events";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import packageJson from "../package.json" with { type: "json" };
import { runDoctorCommand } from "../src/commands/doctor/action.js";
import { runCli } from "../src/runtime.js";
import { drivers } from "../src/services/deployment-drivers.js";
import { formatChecks, formatSummary } from "../src/services/diagnostics.js";
import type { CliConfig, CommandContext, DoctorCheck } from "../src/types.js";

/** What the real drivers find: executables on disk and tool output. */
const tools = vi.hoisted(() => ({
    installed: undefined as string[] | undefined,
    /** Returns stdout, or undefined to let the command fail. */
    reply: undefined as ((args: string[]) => string | undefined) | undefined,
}));

// Hide or provide a container runtime, whatever this machine has installed.
vi.mock("node:fs/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:fs/promises")>();
    return {
        ...actual,
        access: async (path: string, mode?: number) => {
            const tool = /[\\/](docker|podman)(\.\w+)?$/.exec(
                String(path),
            )?.[1];
            if (!tool || !tools.installed) return actual.access(path, mode);
            if (!tools.installed.includes(tool)) throw new Error("ENOENT");
        },
    };
});

// Exercise the real driver checks without ever running kubectl or a runtime.
vi.mock("node:child_process", () => ({
    spawn: (_command: string, args: string[]) => {
        const child = Object.assign(new EventEmitter(), {
            stdout: new EventEmitter(),
            stderr: new EventEmitter(),
        });
        setImmediate(() => {
            if (tools.reply) {
                const stdout = tools.reply(args);
                child.stdout.emit("data", stdout ?? "");
                child.emit("close", stdout === undefined ? 1 : 0);
                return;
            }
            const allowed = args[0] === "auth" && args[3] === "pods";
            child.stdout.emit(
                "data",
                allowed ? "yes\n" : "may not get canary-output\n",
            );
            child.stderr.emit("data", "canary-stderr\n");
            child.emit("close", allowed || args[1] === "namespace" ? 0 : 1);
        });
        return child;
    },
}));

const validCertificate = async () => ({
    subject: "eudiplo.example.com",
    issuer: "Example CA",
    validTo: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
});

function createContext(status: (path: string) => number) {
    const output = { stdout: "", stderr: "" };
    const context: CommandContext = {
        cwd: "/",
        installationMethod: "npm",
        env: {},
        readCertificate: validCertificate,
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
        fetch: async (input) => {
            const url = input instanceof URL ? input : new URL(String(input));
            return new Response("{}", { status: status(url.pathname) });
        },
    };
    return { context, output };
}

const healthy = () => 200;

const config: CliConfig = {
    defaultInstance: "production",
    instances: {
        production: {
            target: "external",
            url: "https://eudiplo.example.com",
        },
        staging: {
            target: "external",
            url: "http://staging.example.com",
        },
    },
};

function parsed(flags: Record<string, string | boolean>) {
    return { command: "doctor", positionals: [], flags };
}

describe("eudiplo doctor", () => {
    it("reports a summary line for the selected instance", async () => {
        const { context, output } = createContext(healthy);

        expect(await runDoctorCommand(config, parsed({}), context)).toBe(0);

        expect(output.stdout).toContain("Doctor for production (external)");
        expect(output.stdout).toContain("PASS API reachability");
        expect(output.stdout).toMatch(/\d+ passed, \d+ warning\(s\)/);
        expect(output.stdout).not.toContain("Doctor for staging");
    });

    it("runs every configured instance with --all", async () => {
        const { context, output } = createContext(healthy);

        expect(
            await runDoctorCommand(config, parsed({ all: true }), context),
        ).toBe(0);

        expect(output.stdout).toContain("Doctor for production (external)");
        expect(output.stdout).toContain("Doctor for staging (external)");
    });

    it("keeps exit code 0 for warnings, and fails them under --strict", async () => {
        // The staging instance is plain HTTP, which warns.
        const plain = createContext(healthy);
        expect(
            await runDoctorCommand(
                config,
                parsed({ instance: "staging" }),
                plain.context,
            ),
        ).toBe(0);
        expect(plain.output.stdout).toContain("WARN public URL");
        expect(plain.output.stdout).toContain("SKIP TLS certificate");

        const strict = createContext(healthy);
        expect(
            await runDoctorCommand(
                config,
                parsed({ instance: "staging", strict: true }),
                strict.context,
            ),
        ).toBe(1);
    });

    it("fails when a required endpoint is down", async () => {
        const { context, output } = createContext((path) =>
            path === "/health" ? 503 : 200,
        );

        expect(await runDoctorCommand(config, parsed({}), context)).toBe(1);
        expect(output.stdout).toContain("FAIL health endpoint");
    });

    it("aggregates failures across instances with --all", async () => {
        const { context } = createContext((path) =>
            path === "/health" ? 503 : 200,
        );

        expect(
            await runDoctorCommand(config, parsed({ all: true }), context),
        ).toBe(1);
    });
});

async function doctorCli(registry: CliConfig | string = config) {
    const cwd = await mkdtemp(join(tmpdir(), "eudiplo-doctor-"));
    onTestFinished(() => rm(cwd, { recursive: true, force: true }));
    const path = join(cwd, "config.json");
    const contents =
        typeof registry === "string" ? registry : JSON.stringify(registry);
    await writeFile(path, contents);
    const { context, output } = createContext(healthy);
    context.cwd = cwd;
    context.env.EUDIPLO_CLI_CONFIG = path;
    const fetch = vi.fn(context.fetch);
    const readCertificate = vi.fn(validCertificate);
    context.fetch = fetch;
    context.readCertificate = readCertificate;
    const diagnostics = vi
        .spyOn(drivers.external, "diagnostics")
        .mockResolvedValue([]);

    async function run(...args: string[]) {
        const code = await runCli(["doctor", ...args], context);
        expect(await readFile(path, "utf8")).toBe(contents);
        expect(await readdir(cwd)).toEqual(["config.json"]);
        return { code, ...output };
    }

    async function json(code: number, ...args: string[]) {
        const result = await run("--format", "json", ...args);
        expect(result.code).toBe(code);
        expect(result.stderr).toBe("");
        expect(result.stdout).not.toContain("canary");
        const report = JSON.parse(result.stdout);
        expect(report.failed).toBe(code === 1);
        return report;
    }

    return { context, output, run, json, fetch, readCertificate, diagnostics };
}

describe("doctor output formats", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        tools.installed = undefined;
        tools.reply = undefined;
    });

    it("advertises a local text default in both forms of help", async () => {
        const { context, output, diagnostics } = await doctorCli();
        expect(await runCli(["doctor", "-h"], context)).toBe(0);
        const help = output.stdout;
        expect(help).toContain("--format <text|json>");
        expect(help).toContain('default: "text"');
        output.stdout = "";
        expect(await runCli(["help", "doctor"], context)).toBe(0);
        expect(output.stdout).toBe(help);
        output.stdout = "";
        expect(await runCli(["--help"], context)).toBe(0);
        expect(output.stdout).not.toContain("--format");
        expect(output.stderr).toBe("");
        expect(diagnostics).not.toHaveBeenCalled();
    });

    const staging = config.instances.staging;
    const text = `WARN public URL: http://staging.example.com/ does not use HTTPS
PASS API reachability: http://staging.example.com/api/docs returned HTTP 200
PASS health endpoint: http://staging.example.com/health returned HTTP 200
SKIP TLS certificate: http://staging.example.com does not use HTTPS, so there is no certificate to check.
WARN authentication configuration: Set EUDIPLO_CLIENT_ID and EUDIPLO_CLIENT_SECRET when commands need authenticated API access.
SKIP version compatibility: Needs authentication: EUDIPLO_CLIENT_ID and EUDIPLO_CLIENT_SECRET are not set.
SKIP KMS providers: Needs authentication: EUDIPLO_CLIENT_ID and EUDIPLO_CLIENT_SECRET are not set.
SKIP client connectivity: No client URL configured for this instance.
2 passed, 2 warning(s), 0 failure(s), 4 skipped\n`;

    it.each([
        { mode: "default", args: [] },
        { mode: "explicit", args: ["--format", "text"] },
    ])("preserves the exact --all text output ($mode)", async ({ args }) => {
        const { run } = await doctorCli({
            instances: { staging, another: staging },
        });
        expect(await run("--all", ...args)).toEqual({
            code: 0,
            stdout: `Doctor for staging (external)\n${text}\nDoctor for another (external)\n${text}`,
            stderr: "",
        });
    });

    it.each([false, true])(
        "reports the default instance with warnings (strict %s)",
        async (strict) => {
            const cli = await doctorCli({
                ...config,
                defaultInstance: "staging",
            });
            const report = strict
                ? await cli.json(1, "--strict")
                : await cli.json(0);
            expect(report).toEqual({
                failed: strict,
                instances: [
                    {
                        name: "staging",
                        target: "external",
                        checks: expect.any(Array),
                        summary: { pass: 2, warn: 2, fail: 0, skip: 4 },
                    },
                ],
            });
            const { checks, summary } = report.instances[0];
            expect(`${formatChecks(checks)}\n${formatSummary(summary)}\n`).toBe(
                text,
            );
            expect(checks[0]).toEqual({
                name: "public URL",
                status: "warn",
                message: "http://staging.example.com/ does not use HTTPS",
            });
            expect(cli.fetch).toHaveBeenCalledTimes(2);
            expect(cli.readCertificate).not.toHaveBeenCalled();
            expect(cli.diagnostics).toHaveBeenCalledTimes(1);
        },
    );

    const credentials = {
        EUDIPLO_CLIENT_ID: "canary-id",
        EUDIPLO_CLIENT_SECRET: "canary-secret",
    };

    const api = {
        url: "https://canary-user:canary-password@api.example.com/proxy/canary-token",
        clientUrl:
            "https://canary-client:canary-pass@client.example.com/console/canary-path?key=canary-query",
    };

    it("runs each selected check once and allows skips under --strict", async () => {
        const { json, context, fetch, readCertificate } = await doctorCli({
            defaultInstance: "staging",
            instances: {
                staging,
                local: {
                    target: "compose",
                    ...api,
                    projectDirectory: join(tmpdir(), "canary-project"),
                    envFile: "canary-env",
                },
            },
        });
        const driver = vi
            .spyOn(drivers.compose, "diagnostics")
            .mockImplementation(async (_, ctx) => {
                ctx.stdout.write("canary-noise");
                ctx.stderr.write("canary-stderr");
                return [
                    {
                        name: "container runtime",
                        status: "pass",
                        message: "docker found at /home/canary-host/docker",
                    },
                    {
                        name: "compose provider",
                        status: "pass",
                        message: "canary-stdout",
                        extra: "canary-extra",
                    },
                ];
            });
        readCertificate.mockResolvedValue({
            ...(await validCertificate()),
            issuer: "canary-issuer",
        });
        Object.assign(context.env, credentials);
        fetch
            .mockResolvedValueOnce(new Response())
            .mockResolvedValueOnce(new Response())
            .mockResolvedValueOnce(
                Response.json({ access_token: "canary-token" }),
            )
            .mockResolvedValueOnce(
                Response.json({
                    version: packageJson.version,
                    extra: "canary-payload",
                }),
            )
            .mockResolvedValueOnce(
                new Response("canary-body", { status: 403 }),
            );

        const { instances } = await json(0, "--instance", "local", "--strict");
        expect(instances).toMatchObject([
            {
                name: "local",
                target: "compose",
                summary: { pass: 9, warn: 0, fail: 0, skip: 1 },
            },
        ]);
        const { checks } = instances[0];
        expect(checks[0].message).toBe("https://api.example.com/ uses HTTPS");
        expect(checks[1].message).toBe(
            "https://api.example.com/api/docs returned HTTP 200",
        );
        expect(checks[2].message).toBe(
            "https://api.example.com/health returned HTTP 200",
        );
        expect(checks[3].message).toMatch(
            /^Valid until \S+ \(\d+ day\(s\) left\)\.$/,
        );
        expect(checks[6].message).toContain("HTTP 403");
        expect(checks[7].message).toBe(
            "https://client.example.com/ returned HTTP 200",
        );
        expect(checks.at(-1)).toEqual({
            name: "compose provider",
            status: "pass",
            message: expect.any(String),
        });
        expect(driver).toHaveBeenCalledTimes(1);
        expect(readCertificate).toHaveBeenCalledTimes(1);
        expect(
            fetch.mock.calls.map(([url, init]) => [
                init?.method,
                new URL(String(url)).pathname,
            ]),
        ).toEqual([
            ["GET", "/proxy/canary-token/api/docs"],
            ["GET", "/proxy/canary-token/health"],
            ["POST", "/proxy/canary-token/api/oauth2/token"],
            ["GET", "/proxy/canary-token/api/version"],
            ["GET", "/proxy/canary-token/api/key-chain/providers/health"],
            ["GET", "/console/canary-path"],
        ]);
        expect(String(fetch.mock.calls.at(-1)?.[0])).toContain(
            "key=canary-query",
        );
    });

    const proxyUrl = "http://127.0.0.1:8080/proxy/canary-token";

    async function failedProxyChecks() {
        const cli = await doctorCli({
            defaultInstance: "local",
            instances: {
                local: {
                    target: "external",
                    url: proxyUrl,
                    clientUrl: proxyUrl,
                },
            },
        });
        Object.assign(cli.context.env, credentials);
        cli.fetch
            .mockRejectedValueOnce(new Error("canary-docs"))
            .mockResolvedValueOnce(new Response(null, { status: 503 }))
            .mockResolvedValueOnce(
                Response.json({ access_token: "canary-bearer" }),
            )
            .mockResolvedValueOnce(new Response(null, { status: 500 }))
            .mockRejectedValueOnce(new Error("canary-provider"))
            .mockRejectedValueOnce(new Error("canary-client"));
        return cli;
    }

    it("keeps the proxy prefix on failed requests but out of JSON", async () => {
        const cli = await failedProxyChecks();
        const { instances } = await cli.json(1);
        expect(cli.fetch.mock.calls.map(([input]) => String(input))).toEqual([
            `${proxyUrl}/api/docs`,
            `${proxyUrl}/health`,
            `${proxyUrl}/api/oauth2/token`,
            `${proxyUrl}/api/version`,
            `${proxyUrl}/api/key-chain/providers/health`,
            `${proxyUrl}/`,
        ]);
        const { checks } = instances[0];
        expect(checks[1].message).toBe(
            "http://127.0.0.1:8080/api/docs could not be reached.",
        );
        expect(checks[2].message).toBe(
            "http://127.0.0.1:8080/health returned HTTP 503",
        );
        expect(checks[5].message).toContain("HTTP 500");
        expect(checks[6].message).toContain("could not be reached");
        expect(checks[7].message).toBe(
            "http://127.0.0.1:8080/ could not be reached.",
        );
    });

    it("preserves the full proxy paths and errors in text", async () => {
        const cli = await failedProxyChecks();
        expect(await cli.run("--format", "text")).toEqual({
            code: 1,
            stderr: "",
            stdout: `Doctor for local (external)
WARN public URL: ${proxyUrl} does not use HTTPS
FAIL API reachability: ${proxyUrl}/api/docs could not be reached: canary-docs
FAIL health endpoint: ${proxyUrl}/health returned HTTP 503
SKIP TLS certificate: http://127.0.0.1:8080 does not use HTTPS, so there is no certificate to check.
PASS authentication configuration: Client credentials are available in environment variables.
FAIL version compatibility: The backend version could not be read: /proxy/canary-token/api/version returned HTTP 500
FAIL KMS providers: Provider health could not be read: /proxy/canary-token/api/key-chain/providers/health could not be reached: canary-provider
FAIL client connectivity: ${proxyUrl}/ could not be reached: canary-client
1 passed, 1 warning(s), 5 failure(s), 1 skipped\n`,
        });
    });

    it("omits unparseable public and client URLs when called without config loading", async () => {
        const { context, output } = createContext(healthy);
        const local = {
            ...staging,
            url: "/canary-api",
            clientUrl: "/canary-client",
        };
        expect(
            await runDoctorCommand(
                { instances: { local } },
                parsed({ all: true, format: "json" }),
                context,
            ),
        ).toBe(1);
        expect(output.stdout).not.toContain("canary");
        expect(JSON.parse(output.stdout).instances[0].summary.fail).toBe(2);
    });

    it("does not copy arbitrary version or provider fields into a failure report", async () => {
        const { json, context, fetch } = await doctorCli();
        Object.assign(context.env, credentials);
        const provider = {
            providerId: "canary-id",
            type: "canary-type",
            ok: false,
            error: "canary-secret",
        };
        fetch
            .mockResolvedValueOnce(new Response())
            .mockResolvedValueOnce(new Response("canary-body", { status: 503 }))
            .mockResolvedValueOnce(
                Response.json({ access_token: "canary-token" }),
            )
            .mockResolvedValueOnce(Response.json({ version: "canary-token" }))
            .mockResolvedValueOnce(Response.json([provider]));
        const { instances } = await json(1);
        const { checks, summary } = instances[0];
        expect(checks[2].message).toContain("HTTP 503");
        expect(checks[5].message).toBe(
            `CLI ${packageJson.version} and backend (unknown) cannot be compared as versions.`,
        );
        expect(checks[6].message).toBe("1/1 provider(s) unhealthy");
        expect(summary).toEqual({ pass: 4, warn: 1, fail: 2, skip: 1 });
    });

    it("reports only the numeric version and the count of healthy providers", async () => {
        const { json, context, fetch } = await doctorCli();
        Object.assign(context.env, credentials);
        fetch
            .mockResolvedValueOnce(new Response())
            .mockResolvedValueOnce(new Response())
            .mockResolvedValueOnce(
                Response.json({ access_token: "canary-token" }),
            )
            .mockResolvedValueOnce(
                Response.json({ version: `${packageJson.version}-canary` }),
            )
            .mockResolvedValueOnce(
                Response.json([
                    {
                        providerId: "canary-id",
                        type: "canary-type",
                        ok: true,
                        latencyMs: 4,
                    },
                ]),
            );
        const { checks } = (await json(0)).instances[0];
        expect(checks[5].message).toBe(
            `CLI ${packageJson.version} matches backend ${packageJson.version}.`,
        );
        expect(checks[6].message).toBe("1 provider(s) healthy");
    });

    const omitted = "Driver details omitted.";
    const container = (status: string) =>
        JSON.stringify({
            Names: "canary-container",
            State: "running",
            Status: status,
        });

    it.each([
        {
            name: "container runtime",
            status: "warn",
            message:
                "Docker or Podman was not found in a supported install location.",
            installed: [],
        },
        {
            name: "container runtime",
            status: "pass",
            message: omitted,
        },
        {
            name: "service containers",
            status: "skip",
            message:
                "This instance has no Compose project name, so its containers cannot be identified.",
            projectName: undefined,
        },
        {
            name: "service containers",
            status: "pass",
            message: "1 container(s) running.",
            ps: container("Up 2 minutes (healthy)"),
        },
        {
            name: "service containers",
            status: "warn",
            message: omitted,
            ps: "",
        },
        {
            name: "service containers",
            status: "fail",
            message: omitted,
            ps: container("Up 2 minutes (unhealthy)"),
        },
    ])(
        "reports the Compose check $name ($status) as: $message",
        async ({
            name,
            status,
            message,
            installed = ["docker"],
            ps = "",
            ...instance
        }) => {
            const cli = await doctorCli({
                defaultInstance: "local",
                instances: {
                    local: {
                        ...staging,
                        target: "compose",
                        projectDirectory: join(tmpdir(), "canary-project"),
                        projectName: "canary-project",
                        ...instance,
                    },
                },
            });
            tools.installed = installed;
            tools.reply = (args) => (args[0] === "ps" ? ps : "canary-version");
            const { checks } = (await cli.json(status === "fail" ? 1 : 0))
                .instances[0];
            expect(
                checks.filter((check: DoctorCheck) => check.name === name),
            ).toEqual([{ name, status, message }]);
        },
    );

    const slices = (ready: boolean) =>
        JSON.stringify({
            items: [
                {
                    metadata: { name: "canary-service" },
                    endpoints: [{ conditions: { ready } }],
                },
            ],
        });

    it.each([
        {
            name: "kubectl",
            status: "fail",
            message: "kubectl was not found on PATH.",
            kubectl: "missing-kubectl",
        },
        { name: "kubectl", status: "pass", message: omitted },
        {
            name: "service endpoints",
            status: "pass",
            message: "all services have ready addresses",
            endpoints: slices(true),
        },
        {
            name: "service endpoints",
            status: "fail",
            message: omitted,
            endpoints: slices(false),
        },
        {
            name: "service endpoints",
            status: "warn",
            message: "endpoints could not be parsed.",
            endpoints: "canary-output",
        },
    ])(
        "reports the Kubernetes check $name ($status) as: $message",
        async ({
            name,
            status,
            message,
            kubectl = "config.json",
            endpoints = slices(true),
        }) => {
            const cli = await doctorCli({
                defaultInstance: "cluster",
                instances: {
                    cluster: {
                        ...staging,
                        target: "kubernetes",
                        context: "canary-context",
                        namespace: "canary-namespace",
                        workloads: { backend: "deployment/canary-workload" },
                    },
                },
            });
            // The resolver only needs an existing file.
            cli.context.env.EUDIPLO_KUBECTL = join(cli.context.cwd, kubectl);
            tools.reply = (args) => {
                if (args[0] === "auth") return "yes\n";
                if (args[1] === "endpointslices") return endpoints;
                return JSON.stringify({
                    spec: { replicas: 1 },
                    status: { readyReplicas: 1 },
                });
            };
            const { checks } = (await cli.json(status === "fail" ? 1 : 0))
                .instances[0];
            expect(
                checks.filter((check: DoctorCheck) => check.name === name),
            ).toEqual([{ name, status, message }]);
        },
    );

    // Scripts select checks by name, so these names are a documented contract.
    it.each([
        {
            target: "compose" as const,
            settings: {
                projectDirectory: join(tmpdir(), "canary-project"),
                projectName: "canary-project",
                composeFiles: ["canary-one.yml", "canary-two.yml"],
            },
            names: [
                "container runtime",
                "compose provider",
                "service containers",
                "config folder owner",
                "compose file",
                "compose file",
            ],
        },
        {
            target: "kubernetes" as const,
            settings: {
                context: "canary-context",
                namespace: "canary-namespace",
                workloads: {
                    backend: "deployment/canary-backend",
                    client: "deployment/canary-client",
                },
            },
            names: [
                "kubectl",
                "cluster scope",
                "namespace",
                "permissions",
                "permissions",
                "permissions",
                "permissions",
                "workload",
                "workload",
                "pods",
                "service endpoints",
            ],
        },
    ])(
        "keeps the documented $target check names",
        async ({ target, settings, names }) => {
            const cli = await doctorCli({
                defaultInstance: "local",
                instances: { local: { ...staging, target, ...settings } },
            });
            cli.context.env.EUDIPLO_KUBECTL =
                cli.context.env.EUDIPLO_CLI_CONFIG;
            tools.installed = ["docker"];
            tools.reply = (args) => (args[0] === "auth" ? "yes" : "");
            const { checks } = (await cli.json(0)).instances[0];
            expect(
                checks.slice(8).map(({ name }: DoctorCheck) => name),
            ).toEqual(names);
        },
    );

    it.each([
        {
            reason: "no container runtime and no Compose files",
            target: "compose" as const,
            code: 0,
            kubectl: "config.json",
            names: ["container runtime", "config folder owner"],
        },
        {
            reason: "no kubectl",
            target: "kubernetes" as const,
            code: 1,
            kubectl: "missing-kubectl",
            names: ["kubectl"],
        },
        {
            reason: "an unreadable namespace",
            target: "kubernetes" as const,
            code: 1,
            kubectl: "config.json",
            names: ["kubectl", "cluster scope", "namespace"],
        },
    ])(
        "leaves out the checks that cannot run with $reason",
        async ({ target, code, kubectl, names }) => {
            const cli = await doctorCli({
                defaultInstance: "local",
                instances: {
                    local: {
                        ...staging,
                        target,
                        ...(target === "kubernetes" && {
                            context: "canary-context",
                            namespace: "canary-namespace",
                            workloads: {
                                backend: "deployment/canary-workload",
                            },
                        }),
                    },
                },
            });
            cli.context.env.EUDIPLO_KUBECTL = join(cli.context.cwd, kubectl);
            tools.installed = [];
            tools.reply = () => undefined;
            const { checks } = (await cli.json(code)).instances[0];
            expect(
                checks.slice(8).map(({ name }: DoctorCheck) => name),
            ).toEqual(names);
        },
    );

    it("uses Object.keys order for --all even with numeric instance names", async () => {
        // A literal file preserves the order that JSON.stringify would normalize.
        const entry = JSON.stringify(staging);
        const cli = await doctorCli(
            `{"instances":{"z":${entry},"10":${entry},"02":${entry},"2":${entry},"a":${entry}}}`,
        );
        const { instances } = await cli.json(0, "--all");
        expect(instances.map(({ name }: { name: string }) => name)).toEqual([
            "2",
            "10",
            "z",
            "02",
            "a",
        ]);
    });

    it("reports the checked Kubernetes permissions without scope or tool output", async () => {
        const cli = await doctorCli({
            defaultInstance: "cluster",
            instances: {
                cluster: {
                    ...staging,
                    target: "kubernetes",
                    context: "canary-context",
                    namespace: "canary-namespace",
                    workloads: { backend: "deployment/canary-workload" },
                },
            },
        });
        // The resolver only needs an existing file. The spawn stub handles every call.
        cli.context.env.EUDIPLO_KUBECTL = cli.context.env.EUDIPLO_CLI_CONFIG;
        const { instances } = await cli.json(1);
        const checks: DoctorCheck[] = instances[0].checks;
        expect(checks.filter(({ name }) => name === "permissions")).toEqual([
            { name: "permissions", status: "pass", message: "may get pods" },
            {
                name: "permissions",
                status: "fail",
                message: "may not get deployments",
            },
            {
                name: "permissions",
                status: "fail",
                message: "may not get pods/log",
            },
            {
                name: "permissions",
                status: "fail",
                message: "may not patch deployments",
            },
        ]);

        cli.output.stdout = "";
        const text = await cli.run("--format", "text");
        expect(text.stdout).toContain(
            "FAIL permissions: may not get pods/log in namespace canary-namespace. Grant it with a Role binding covering get on pods/log.\n",
        );
        expect(text.stdout).toContain(
            "WARN pods: pods could not be listed: canary-stderr\n",
        );
    });

    it("keeps an earlier failure and instance order when --all overrides --instance", async () => {
        const cli = await doctorCli({
            instances: {
                z: {
                    ...config.instances.production,
                    target: "kubernetes",
                    context: "canary-context",
                    namespace: "demo",
                    workloads: { backend: "deployment/demo" },
                },
                a: staging,
            },
        });
        const kubernetes = vi
            .spyOn(drivers.kubernetes, "diagnostics")
            .mockResolvedValue([
                {
                    name: "permissions",
                    status: "pass",
                    message: "canary-output",
                    reportMessage: "may get pods",
                },
                {
                    name: "permissions",
                    status: "fail",
                    message: "may not get pods/log in namespace canary-output",
                },
                {
                    name: "namespace",
                    status: "fail",
                    message: "test could not be read: canary-stderr",
                },
            ]);
        const report = await cli.json(1, "--all", "--instance", "missing");
        expect(report).toMatchObject({
            failed: true,
            instances: [
                { name: "z", summary: { pass: 5, warn: 1, fail: 2, skip: 3 } },
                { name: "a", summary: { pass: 2, warn: 2, fail: 0, skip: 4 } },
            ],
        });
        expect(report.instances[0].checks.at(-3).message).toBe("may get pods");
        expect(report.instances[0].checks.at(-2).message).toBe(
            "Driver details omitted.",
        );
        expect(kubernetes).toHaveBeenCalledTimes(1);
        expect(cli.diagnostics).toHaveBeenCalledTimes(1);
        expect(cli.fetch).toHaveBeenCalledTimes(4);
        expect(cli.readCertificate).toHaveBeenCalledTimes(1);
    });

    it.each(["token", "malformed JSON", "authenticated GET"])(
        "omits untrusted error details on a failed %s",
        async (failure) => {
            const cli = await doctorCli({
                defaultInstance: "test",
                instances: {
                    test: {
                        target: "external",
                        ...api,
                        url: "https:canary-user:canary-pass@api.example.com/?key=canary-query",
                    },
                },
            });
            Object.assign(cli.context.env, credentials);
            cli.readCertificate.mockRejectedValue(new Error("canary-tls"));
            cli.fetch.mockImplementation(async (url, init) => {
                if (init?.method === "POST") {
                    if (failure === "malformed JSON")
                        return new Response("canary-json");
                    if (failure === "authenticated GET")
                        return Response.json({ access_token: "canary-token" });
                }
                const auth = new Headers(init?.headers).get("authorization");
                throw new Error(`${url} ${init?.body} ${auth} canary-error`);
            });
            const { instances } = await cli.json(1);
            expect(instances[0].summary).toEqual({
                pass: 2,
                warn: 0,
                fail: 6,
                skip: 0,
            });
            expect(cli.fetch).toHaveBeenCalledTimes(
                failure === "authenticated GET" ? 6 : 4,
            );
        },
    );

    it("leaves stdout empty on a later driver exception", async () => {
        const { run, diagnostics, fetch } = await doctorCli();
        diagnostics
            .mockResolvedValueOnce([])
            .mockRejectedValueOnce(new Error("canary-driver"));
        const result = await run("--all", "--format", "json");
        expect(result.code).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe(
            "Could not run diagnostics for staging. Run it with --format text for details.\n",
        );
        expect(result.stderr).not.toContain("canary");
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it("does not create a missing config or print a local path on a read error", async () => {
        const { run, context, output, diagnostics } = await doctorCli();
        const args = ["--all", "--format", "json"];
        context.env.EUDIPLO_CLI_CONFIG = join(context.cwd, "missing.json");
        expect(await run(...args)).toEqual({
            code: 1,
            stdout: "",
            stderr: "No instances are configured.\n",
        });
        output.stderr = "";
        context.env.EUDIPLO_CLI_CONFIG = join(
            context.cwd,
            "config.json",
            "canary-path",
        );
        const result = await run(...args);
        expect(result.code).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).not.toContain("canary");
        expect(result.stderr).not.toContain(context.cwd);
        expect(diagnostics).not.toHaveBeenCalled();
    });

    const rejected =
        "https://canary-user:canary-password@localhost/proxy/canary-token";
    it.each([
        {
            error: "Instance target must be compose, external or kubernetes.",
            registry: {
                instances: { local: { ...staging, target: rejected } },
            },
            text: `Instance local has unsupported target ${rejected}.`,
        },
        {
            error: "defaultInstance must name a configured instance.",
            registry: { instances: { staging }, defaultInstance: rejected },
            text: `Default instance ${rejected} is not defined in instances.`,
        },
        {
            error: "Instance clientUrl must be an absolute HTTP(S) URL.",
            registry: {
                instances: {
                    [rejected]: { ...staging, clientUrl: "canary-invalid" },
                },
            },
            text: `Instance ${rejected} clientUrl must be an absolute HTTP(S) URL.`,
        },
        {
            error: "Instance workload must be a string.",
            registry: {
                instances: {
                    local: { ...staging, workloads: { [rejected]: false } },
                },
            },
            text: `Instance local workload ${rejected} must be a string.`,
        },
    ])(
        "omits rejected values from JSON-mode config errors ($error)",
        async ({ error, registry, text }) => {
            const cli = await doctorCli(JSON.stringify(registry));
            expect(await cli.run("--format=json")).toEqual({
                code: 1,
                stdout: "",
                stderr: `${error}\n`,
            });
            expect(cli.fetch).not.toHaveBeenCalled();
            expect(cli.diagnostics).not.toHaveBeenCalled();

            cli.output.stderr = "";
            expect(await cli.run()).toEqual({
                code: 1,
                stdout: "",
                stderr: `${text}\n`,
            });
        },
    );

    const jsonArgs = ["--format=json"];
    it.each<[string[], string, (CliConfig | string)?]>([
        [["--format", "yaml"], "Allowed choices are text, json."],
        [["--format"], "argument missing"],
        [[...jsonArgs, "--instance", ""], "--instance must not be empty."],
        [[...jsonArgs, "--instance", "missing"], "Unknown instance: missing"],
        [jsonArgs, "No instance selected.", { instances: { staging } }],
        [
            [...jsonArgs, "--all"],
            "No instances are configured.",
            { instances: {} },
        ],
        [jsonArgs, "Invalid JSON", "canary-json"],
        [
            jsonArgs,
            "must be an absolute HTTP(S) URL.",
            { instances: { staging: { ...staging, url: "canary-invalid" } } },
        ],
    ])("rejects %j before diagnostics (%s)", async (args, error, registry) => {
        const cli = await doctorCli(registry);
        const result = await cli.run(...args);
        expect(result.code).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain(error);
        expect(result.stderr).not.toContain("canary");
        expect(cli.diagnostics).not.toHaveBeenCalled();
        expect(cli.fetch).not.toHaveBeenCalled();
        expect(cli.readCertificate).not.toHaveBeenCalled();
    });
});
