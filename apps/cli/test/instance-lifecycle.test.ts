import {
    chmod,
    link,
    lstat,
    mkdir,
    mkdtemp,
    readdir,
    readFile,
    stat,
    symlink,
    writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "../src/runtime.js";
import {
    loadConfig,
    removeInstance,
    renameInstance,
    saveConfig,
    updateInstance,
} from "../src/services/cli-config.js";
import { describeRequestError, redactUrl } from "../src/services/url.js";
import type { CliConfig, CommandContext } from "../src/types.js";

const production = {
    target: "external" as const,
    url: "https://eudiplo.example.com",
};
const staging = {
    target: "external" as const,
    url: "https://staging.example.com",
    clientUrl: "https://client.staging.example.com",
};

describe("eudiplo instance lifecycle", () => {
    describe("list", () => {
        it("marks the default and the deployment target", async () => {
            const { context, output } = await createContext({
                defaultInstance: "staging",
                instances: {
                    production,
                    staging,
                    local: { target: "compose", url: "http://localhost:3000" },
                },
            });

            expect(await runCli(["instance", "list"], context)).toBe(0);
            expect(output.stdout).toBe(
                [
                    "Configured instances:",
                    "- local: compose http://localhost:3000",
                    "- production: external https://eudiplo.example.com",
                    "- staging (default): external https://staging.example.com",
                    "",
                ].join("\n"),
            );
        });

        it("prints the sorted registry as JSON without additional config fields", async () => {
            const { context, output, configPath } = await createContext({
                defaultInstance: "staging",
                instances: {
                    production,
                    staging,
                    cred: {
                        target: "external",
                        url: "https://admin:s3cret@cred.example.com",
                        clientUrl: "https://token@client.example.com",
                    },
                    local: { target: "compose", url: "http://localhost:3000" },
                },
            });
            const before = await readFile(configPath, "utf8");
            expect(
                await runCli(["instance", "list", "--format", "json"], context),
            ).toBe(0);
            expect(output.stderr).toBe("");
            expect(JSON.parse(output.stdout)).toEqual({
                defaultInstance: "staging",
                instances: [
                    {
                        name: "cred",
                        target: "external",
                        url: "https://***@cred.example.com/",
                    },
                    {
                        name: "local",
                        target: "compose",
                        url: "http://localhost:3000",
                    },
                    {
                        name: "production",
                        target: "external",
                        url: production.url,
                    },
                    { name: "staging", target: "external", url: staging.url },
                ],
            });
            expect(output.stdout).not.toContain("admin");
            expect(output.stdout).not.toContain("s3cret");
            expect(output.stdout).not.toContain("client.example.com");
            expect(await readFile(configPath, "utf8")).toBe(before);
        });

        it("gives the ls alias identical JSON", async () => {
            const { context, output } = await createContext({
                defaultInstance: "staging",
                instances: { staging },
            });
            expect(
                await runCli(["instance", "list", "--format", "json"], context),
            ).toBe(0);
            const list = output.stdout;
            output.stdout = "";
            expect(
                await runCli(["instance", "ls", "--format", "json"], context),
            ).toBe(0);
            expect(output.stdout).toBe(list);
            expect(output.stderr).toBe("");
        });

        it.each([undefined, { instances: {} }])(
            "prints an empty JSON registry and preserves text",
            async (config) => {
                const { context, output, configPath } =
                    await createContext(config);
                expect(
                    await runCli(
                        ["instance", "list", "--format", "json"],
                        context,
                    ),
                ).toBe(0);
                expect(JSON.parse(output.stdout)).toEqual({
                    defaultInstance: null,
                    instances: [],
                });
                expect(output.stderr).toBe("");
                output.stdout = "";
                expect(await runCli(["instance", "ls"], context)).toBe(0);
                expect(output.stdout).toBe("No configured instances.\n");
                if (config === undefined)
                    await expect(stat(configPath)).rejects.toMatchObject({
                        code: "ENOENT",
                    });
            },
        );

        it("reports an unset default as null even when instances exist", async () => {
            const { context, output } = await createContext({
                instances: { production },
            });
            expect(
                await runCli(["instance", "list", "--format", "json"], context),
            ).toBe(0);
            expect(JSON.parse(output.stdout)).toEqual({
                defaultInstance: null,
                instances: [
                    {
                        name: "production",
                        target: "external",
                        url: production.url,
                    },
                ],
            });
            expect(output.stderr).toBe("");
        });

        it("preserves explicit text output byte for byte", async () => {
            const { context, output } = await createContext({
                defaultInstance: "staging",
                instances: { staging, production },
            });
            expect(await runCli(["instance", "list"], context)).toBe(0);
            const text = output.stdout;
            output.stdout = "";
            expect(
                await runCli(["instance", "ls", "--format", "text"], context),
            ).toBe(0);
            expect(output.stdout).toBe(text);
            expect(output.stderr).toBe("");
        });

        it("rejects unknown formats without loading an invalid config", async () => {
            const { context, output } = await createContext({
                instances: { broken: { target: "external", url: "not-a-url" } },
            });
            expect(
                await runCli(["instance", "ls", "--format", "yaml"], context),
            ).toBe(1);
            expect(output.stdout).toBe("");
            expect(output.stderr).toContain("Allowed choices are text, json.");
            expect(output.stderr).not.toContain("absolute HTTP");
        });

        it("shows format choices and default without loading the config", async () => {
            const { context, output } = await createContext({
                instances: { broken: { target: "external", url: "not-a-url" } },
            });
            expect(await runCli(["instance", "list", "--help"], context)).toBe(
                0,
            );
            expect(output.stdout).toContain("--format <text|json>");
            expect(output.stdout).toContain('default: "text"');
            expect(output.stderr).toBe("");
        });

        it("keeps configuration errors and exit codes unchanged for JSON", async () => {
            const { context, output } = await createContext({
                instances: { broken: { target: "external", url: "not-a-url" } },
            });
            expect(await runCli(["instance", "list"], context)).toBe(1);
            const error = output.stderr;
            expect(output.stdout).toBe("");
            expect(error).toContain(
                "Instance broken url must be an absolute HTTP(S) URL.",
            );
            output.stderr = "";
            expect(
                await runCli(["instance", "list", "--format", "json"], context),
            ).toBe(1);
            expect(output.stdout).toBe("");
            expect(output.stderr).toBe(error);
        });

        it("keeps an instance named __proto__ in JSON", async () => {
            const { context, output } = await createContext();
            expect(
                await runCli(
                    ["instance", "add", "__proto__", "--url", production.url],
                    context,
                ),
            ).toBe(0);
            output.stdout = "";
            expect(
                await runCli(["instance", "ls", "--format", "json"], context),
            ).toBe(0);
            expect(JSON.parse(output.stdout)).toEqual({
                defaultInstance: "__proto__",
                instances: [
                    {
                        name: "__proto__",
                        target: "external",
                        url: production.url,
                    },
                ],
            });
            expect(output.stderr).toBe("");
        });

        it("never prints credentials embedded in URLs", async () => {
            const { context, output } = await createContext({
                defaultInstance: "production",
                instances: {
                    production: {
                        target: "external",
                        url: "https://admin:s3cret@eudiplo.example.com",
                        clientUrl: "https://token@client.example.com/app",
                    },
                    // The URL parser accepts user info without "//".
                    legacy: {
                        target: "external",
                        url: "https:admin:s3cret@legacy.example.com",
                    },
                },
            });

            expect(await runCli(["instance", "ls"], context)).toBe(0);
            expect(await runCli(["instance", "show"], context)).toBe(0);
            expect(await runCli(["config", "validate"], context)).toBe(0);
            expect(output.stdout).not.toContain("admin");
            expect(output.stdout).not.toContain("s3cret");
            expect(output.stdout).not.toContain("token");
            expect(output.stdout).toContain(
                "API URL: https://***@eudiplo.example.com",
            );
            expect(output.stdout).toContain(
                "Client URL: https://***@client.example.com/app",
            );
            expect(output.stdout).toContain(
                "- legacy: external https://***@legacy.example.com/",
            );
        });

        it("never prints credentials in doctor or status output", async () => {
            const config = {
                defaultInstance: "production",
                instances: {
                    production: {
                        target: "external" as const,
                        url: "https://admin:s3cret@eudiplo.example.com",
                        clientUrl: "https:token:t0ken@client.example.com",
                    },
                },
            };
            // Like Node's fetch: refuse URLs with user info, repeating the URL.
            const refusing: typeof fetch = async (input) => {
                throw new TypeError(
                    `Request cannot be constructed from a URL that includes credentials: ${String(input)}`,
                );
            };
            const answering: typeof fetch = async () =>
                new Response("{}", { status: 200 });

            // Issues a token, then refuses the authenticated calls.
            const tokenOnly: typeof fetch = async (input) => {
                if (String(input).endsWith("/api/oauth2/token")) {
                    return new Response('{"access_token":"x"}', {
                        status: 200,
                    });
                }
                return refusing(input);
            };

            for (const fakeFetch of [refusing, answering, tokenOnly]) {
                // With client credentials set, doctor also requests a token
                // and calls authenticated endpoints.
                const { context, output } = await createContext(config, {
                    fetch: fakeFetch,
                    env: {
                        EUDIPLO_CLIENT_ID: "root",
                        EUDIPLO_CLIENT_SECRET: "client-secret",
                    },
                });
                await runCli(["doctor"], context);
                await runCli(["status"], context);
                await runCli(["status", "--format", "json"], context);
                const printed = output.stdout + output.stderr;

                expect(printed).not.toContain("admin");
                expect(printed).not.toContain("s3cret");
                expect(printed).not.toContain("t0ken");
                expect(printed).not.toContain("client-secret");
                expect(printed).toContain("https://***@eudiplo.example.com/");
            }
        });
    });

    describe("show", () => {
        it("rejects unknown names, including Object members", async () => {
            const { context, output } = await createContext({
                defaultInstance: "production",
                instances: { production },
            });

            for (const name of ["missing", "constructor", "__proto__"]) {
                output.stderr = "";
                expect(await runCli(["instance", "show", name], context)).toBe(
                    1,
                );
                expect(output.stderr).toContain(`Unknown instance: ${name}`);
            }
        });

        it("rejects Object members passed to --instance", async () => {
            const { context, output } = await createContext({
                defaultInstance: "production",
                instances: { production },
            });

            expect(
                await runCli(["status", "--instance", "toString"], context),
            ).toBe(1);
            expect(output.stderr).toContain("Unknown instance: toString");
        });
    });

    describe("add", () => {
        it("rejects non-HTTP(S) URLs before writing the config", async () => {
            const { context, output, configPath } = await createContext({
                defaultInstance: "production",
                instances: { production },
            });
            const before = await readFile(configPath, "utf8");

            expect(
                await runCli(
                    ["instance", "add", "bad", "--url", "ftp://example.com"],
                    context,
                ),
            ).toBe(1);
            expect(output.stderr).toContain(
                "--url must be an absolute HTTP(S) URL.",
            );
            expect(
                await runCli(
                    [
                        "instance",
                        "add",
                        "bad",
                        "--url",
                        "https://eudiplo.example.com",
                        "--client-url",
                        "not a url",
                    ],
                    context,
                ),
            ).toBe(1);
            expect(output.stderr).toContain(
                "--client-url must be an absolute HTTP(S) URL.",
            );
            expect(await readFile(configPath, "utf8")).toBe(before);

            // The registry still loads, so other commands keep working.
            expect(await runCli(["instance", "ls"], context)).toBe(0);
        });

        it("reports an empty --url instead of ignoring it", async () => {
            const { context, output, configPath } = await createContext({
                defaultInstance: "production",
                instances: { production },
            });
            const before = await readFile(configPath, "utf8");

            expect(
                await runCli(
                    ["instance", "add", "staging", "--url", ""],
                    context,
                ),
            ).toBe(1);
            expect(output.stderr).toContain(
                "--url must be an absolute HTTP(S) URL.",
            );
            expect(await readFile(configPath, "utf8")).toBe(before);
        });

        it("treats an empty --client-url as no client URL, as before", async () => {
            const { context, configPath } = await createContext({
                defaultInstance: "production",
                instances: { production },
            });

            expect(
                await runCli(
                    [
                        "instance",
                        "add",
                        "staging",
                        "--url",
                        staging.url,
                        "--client-url",
                        "",
                    ],
                    context,
                ),
            ).toBe(0);
            expect((await readConfig(configPath)).instances.staging).toEqual({
                target: "external",
                url: staging.url,
            });
        });

        it("warns that credentials in a URL are stored in plain text", async () => {
            const { context, output, configPath } = await createContext();

            expect(
                await runCli(
                    [
                        "instance",
                        "add",
                        "legacy",
                        "--url",
                        "https://admin:s3cret@legacy.example.com",
                    ],
                    context,
                ),
            ).toBe(0);
            expect(output.stderr).toContain(
                "Warning: --url contains credentials.",
            );
            expect(output.stderr).not.toContain("s3cret");
            expect((await readConfig(configPath)).instances.legacy.url).toBe(
                "https://admin:s3cret@legacy.example.com",
            );

            expect(
                await runCli(
                    [
                        "instance",
                        "update",
                        "legacy",
                        "--client-url",
                        "https://u:p@client.example.com",
                    ],
                    context,
                ),
            ).toBe(0);
            expect(output.stderr).toContain(
                "Warning: --client-url contains credentials.",
            );
        });

        it("makes the first instance the default, as before", async () => {
            const { context, configPath } = await createContext();

            expect(
                await runCli(
                    ["instance", "add", "only", "--url", production.url],
                    context,
                ),
            ).toBe(0);
            expect(await readConfig(configPath)).toEqual({
                defaultInstance: "only",
                instances: { only: production },
            });
        });
    });

    describe("names like Object members", () => {
        it("keeps an instance renamed to __proto__", async () => {
            const { context, output, configPath } = await createContext({
                defaultInstance: "production",
                instances: { production, staging },
            });

            expect(
                await runCli(
                    ["instance", "rename", "staging", "__proto__"],
                    context,
                ),
            ).toBe(0);
            const saved = await readFile(configPath, "utf8");
            expect(Object.keys(JSON.parse(saved).instances)).toEqual([
                "production",
                "__proto__",
            ]);

            output.stdout = "";
            expect(await runCli(["instance", "ls"], context)).toBe(0);
            expect(output.stdout).toContain(
                "- __proto__: external https://staging.example.com",
            );
            expect(
                await runCli(["instance", "use", "__proto__"], context),
            ).toBe(0);
            expect(await runCli(["instance", "show"], context)).toBe(0);
            expect(output.stdout).toContain("Instance __proto__ (default)");
            expect(
                await runCli(
                    ["instance", "rename", "__proto__", "staging"],
                    context,
                ),
            ).toBe(0);
            expect(await readConfig(configPath)).toEqual({
                defaultInstance: "staging",
                instances: { production, staging },
            });
        });

        it("adds and loads an instance named __proto__", async () => {
            const { context, configPath } = await createContext();

            expect(
                await runCli(
                    ["instance", "add", "__proto__", "--url", production.url],
                    context,
                ),
            ).toBe(0);
            const loaded = await loadConfig(configPath);
            expect(loaded.defaultInstance).toBe("__proto__");
            expect(Object.hasOwn(loaded.instances, "__proto__")).toBe(true);
            expect(Object.getPrototypeOf(loaded.instances)).toBe(
                Object.prototype,
            );
        });
    });

    describe("update", () => {
        it("changes the API and client URLs and keeps other fields", async () => {
            const kubernetes = {
                target: "kubernetes" as const,
                url: "https://k8s.example.com",
                context: "prod",
                namespace: "eudiplo",
                workloads: { backend: "deployment/eudiplo" },
                readOnly: true,
            };
            const { context, output, configPath } = await createContext({
                defaultInstance: "cluster",
                instances: { cluster: kubernetes },
            });

            expect(
                await runCli(
                    [
                        "instance",
                        "update",
                        "cluster",
                        "--url",
                        "https://k8s2.example.com",
                        "--client-url",
                        "https://client.k8s.example.com",
                    ],
                    context,
                ),
            ).toBe(0);
            expect(output.stdout).toBe("Updated instance cluster.\n");
            expect(await readConfig(configPath)).toEqual({
                defaultInstance: "cluster",
                instances: {
                    cluster: {
                        ...kubernetes,
                        url: "https://k8s2.example.com",
                        clientUrl: "https://client.k8s.example.com",
                    },
                },
            });
        });

        it("removes the client URL with --no-client-url", async () => {
            const { context, configPath } = await createContext({
                defaultInstance: "staging",
                instances: { staging },
            });

            expect(
                await runCli(
                    ["instance", "update", "staging", "--no-client-url"],
                    context,
                ),
            ).toBe(0);
            expect((await readConfig(configPath)).instances.staging).toEqual({
                target: "external",
                url: staging.url,
            });
        });

        it("validates URLs like instance add", async () => {
            const { context, output, configPath } = await createContext({
                defaultInstance: "staging",
                instances: { staging },
            });
            const before = await readFile(configPath, "utf8");

            expect(
                await runCli(
                    ["instance", "update", "staging", "--url", "file:///etc"],
                    context,
                ),
            ).toBe(1);
            expect(output.stderr).toContain(
                "--url must be an absolute HTTP(S) URL.",
            );
            expect(await readFile(configPath, "utf8")).toBe(before);
        });

        it("reports an empty URL as invalid instead of missing", async () => {
            const { context, output, configPath } = await createContext({
                defaultInstance: "staging",
                instances: { staging },
            });
            const before = await readFile(configPath, "utf8");

            expect(
                await runCli(
                    ["instance", "update", "staging", "--url", ""],
                    context,
                ),
            ).toBe(1);
            expect(output.stderr).toContain(
                "--url must be an absolute HTTP(S) URL.",
            );
            expect(output.stderr).not.toContain("Nothing to update");
            expect(
                await runCli(
                    ["instance", "update", "staging", "--client-url", ""],
                    context,
                ),
            ).toBe(1);
            expect(output.stderr).toContain(
                "--client-url must be an absolute HTTP(S) URL.",
            );
            expect(await readFile(configPath, "utf8")).toBe(before);
        });

        it("requires a change and a known instance", async () => {
            const { context, output } = await createContext({
                defaultInstance: "staging",
                instances: { staging },
            });

            expect(
                await runCli(["instance", "update", "staging"], context),
            ).toBe(1);
            expect(output.stderr).toContain("Nothing to update.");
            expect(
                await runCli(
                    ["instance", "update", "missing", "--url", staging.url],
                    context,
                ),
            ).toBe(1);
            expect(output.stderr).toContain("Unknown instance: missing");
        });
    });

    describe("rename", () => {
        it("moves the default along with the instance", async () => {
            const { context, output, configPath } = await createContext({
                defaultInstance: "prod",
                instances: { prod: production, staging },
            });

            expect(
                await runCli(
                    ["instance", "rename", "prod", "production"],
                    context,
                ),
            ).toBe(0);
            expect(output.stdout).toContain(
                "Renamed instance prod to production.",
            );
            expect(output.stdout).toContain(
                "Default instance is now production.",
            );
            const config = await readConfig(configPath);
            expect(config).toEqual({
                defaultInstance: "production",
                instances: { production, staging },
            });
            // The renamed entry keeps its place in the file.
            expect(Object.keys(config.instances)).toEqual([
                "production",
                "staging",
            ]);
        });

        it("keeps the default when renaming another instance", async () => {
            const { context, output, configPath } = await createContext({
                defaultInstance: "production",
                instances: { production, stage: staging },
            });

            expect(
                await runCli(
                    ["instance", "rename", "stage", "staging"],
                    context,
                ),
            ).toBe(0);
            expect(output.stdout).not.toContain("Default instance is now");
            expect(await readConfig(configPath)).toEqual({
                defaultInstance: "production",
                instances: { production, staging },
            });
        });

        it("refuses an empty or unchanged name", async () => {
            const { context, output, configPath } = await createContext({
                defaultInstance: "production",
                instances: { production },
            });
            const before = await readFile(configPath, "utf8");

            expect(
                await runCli(["instance", "rename", "production", ""], context),
            ).toBe(1);
            expect(output.stderr).toContain(
                "New instance name must not be empty.",
            );
            expect(
                await runCli(
                    ["instance", "rename", "production", "production"],
                    context,
                ),
            ).toBe(1);
            expect(output.stderr).toContain(
                "Instance production already has that name.",
            );
            expect(await readFile(configPath, "utf8")).toBe(before);
        });

        it("refuses to overwrite or rename unknown instances", async () => {
            const { context, output, configPath } = await createContext({
                defaultInstance: "production",
                instances: { production, staging },
            });
            const before = await readFile(configPath, "utf8");

            expect(
                await runCli(
                    ["instance", "rename", "staging", "production"],
                    context,
                ),
            ).toBe(1);
            expect(output.stderr).toContain(
                "Instance production already exists.",
            );
            expect(
                await runCli(["instance", "rename", "missing", "x"], context),
            ).toBe(1);
            expect(output.stderr).toContain("Unknown instance: missing");
            expect(await readFile(configPath, "utf8")).toBe(before);
        });
    });

    describe("remove", () => {
        it("removes the default when another default is given", async () => {
            const { context, output, configPath } = await createContext({
                defaultInstance: "production",
                instances: { production, staging },
            });

            expect(
                await runCli(
                    [
                        "instance",
                        "remove",
                        "production",
                        "--default",
                        "staging",
                    ],
                    context,
                ),
            ).toBe(0);
            expect(output.stdout).toContain(
                "Unregistered instance production.",
            );
            expect(output.stdout).toContain("Default instance set to staging.");
            expect(await readConfig(configPath)).toEqual({
                defaultInstance: "staging",
                instances: { staging },
            });
        });

        it("never leaves a dangling default", async () => {
            const { context, output, configPath } = await createContext({
                defaultInstance: "production",
                instances: { production, staging },
            });
            const before = await readFile(configPath, "utf8");

            expect(
                await runCli(["instance", "remove", "production"], context),
            ).toBe(1);
            expect(output.stderr).toContain("pass --default <name>");
            expect(
                await runCli(
                    ["instance", "rm", "production", "--default", "production"],
                    context,
                ),
            ).toBe(1);
            expect(output.stderr).toContain(
                "Cannot make production the default while removing it.",
            );
            expect(
                await runCli(
                    ["instance", "rm", "production", "--default", ""],
                    context,
                ),
            ).toBe(1);
            expect(output.stderr).toContain("--default must name an instance.");
            expect(
                await runCli(
                    ["instance", "rm", "production", "--default", "missing"],
                    context,
                ),
            ).toBe(1);
            expect(output.stderr).toContain("Unknown instance: missing");
            expect(await readFile(configPath, "utf8")).toBe(before);
        });

        it("refuses --default when another instance is removed", async () => {
            const { context, output, configPath } = await createContext({
                defaultInstance: "production",
                instances: {
                    production,
                    staging,
                    old: { target: "external", url: "https://old.example.com" },
                },
            });
            const before = await readFile(configPath, "utf8");

            expect(
                await runCli(
                    ["instance", "rm", "old", "--default", "staging"],
                    context,
                ),
            ).toBe(1);
            expect(output.stderr).toContain(
                "--default only applies when removing the default instance (production).",
            );
            expect(output.stderr).toContain("eudiplo instance use <name>");
            expect(await readFile(configPath, "utf8")).toBe(before);
        });

        it("refuses --default when no default is set", () => {
            expect(() =>
                removeInstance(
                    { instances: { production, staging } },
                    "production",
                    { newDefault: "staging" },
                ),
            ).toThrow(
                "--default only applies when removing the default instance.",
            );
        });

        it("clears the default when the last instance is removed", async () => {
            const { context, output, configPath } = await createContext({
                defaultInstance: "production",
                instances: { production },
            });

            expect(
                await runCli(["instance", "remove", "production"], context),
            ).toBe(0);
            expect(output.stdout).toContain("No default instance is set.");
            expect(await readConfig(configPath)).toEqual({ instances: {} });
        });

        it("rejects unknown instances", async () => {
            const { context, output } = await createContext();

            expect(await runCli(["instance", "rm", "missing"], context)).toBe(
                1,
            );
            expect(output.stderr).toContain("Unknown instance: missing");
        });
    });

    it("completes instance names for remove --default", async () => {
        const { context, output } = await createContext({
            defaultInstance: "production",
            instances: { production, staging },
        });

        expect(
            await runCli(
                ["_complete", "instance", "remove", "production", "--default"],
                context,
            ),
        ).toBe(0);
        expect(output.stdout).toContain("staging\n");
    });
});

describe("eudiplo status", () => {
    const invalidConfig: CliConfig = {
        instances: { broken: { ...production, url: "not-a-url" } },
    };
    const config: CliConfig = {
        defaultInstance: "production",
        instances: {
            production,
            local: {
                target: "compose",
                url: "https://local.example.com/demo",
                clientUrl: "https://client.example.com",
            },
        },
    };
    const healthy: typeof fetch = async () =>
        new Response("unused body", { status: 200 });

    it("shows the format choices and default without loading the config", async () => {
        const { context, output } = await createContext(invalidConfig);

        expect(await runCli(["status", "--help"], context)).toBe(0);
        expect(output.stdout).toContain("--format <text|json>");
        expect(output.stdout).toContain('default: "text"');
        expect(output.stderr).toBe("");
    });

    it.each([
        { mode: "default", args: [] },
        { mode: "explicit", args: ["--format", "text"] },
    ])("preserves $mode text output", async ({ args }) => {
        const { context, output } = await createContext(config, {
            fetch: healthy,
        });

        expect(await runCli(["status", ...args], context)).toBe(0);
        expect(output.stdout).toBe(
            "production (external) https://eudiplo.example.com\n" +
                "PASS https://eudiplo.example.com/health returned HTTP 200\n",
        );
        expect(output.stderr).toBe("");
    });

    it("prints only the default instance and its health as JSON", async () => {
        const { context, output } = await createContext(config, {
            fetch: healthy,
        });

        expect(await runCli(["status", "--format", "json"], context)).toBe(0);
        expect(output.stderr).toBe("");
        expect(JSON.parse(output.stdout)).toEqual({
            name: "production",
            target: "external",
            url: production.url,
            health: {
                status: "pass",
                message: "https://eudiplo.example.com/health returned HTTP 200",
            },
        });
    });

    it("requests only the health endpoint", async () => {
        const requests: string[] = [];
        const { context } = await createContext(config, {
            fetch: async (input) => {
                requests.push(String(input));
                return new Response(null, { status: 200 });
            },
        });

        expect(await runCli(["status"], context)).toBe(0);
        expect(requests).toEqual(["https://eudiplo.example.com/health"]);
    });

    const healthUrl = "https://local.example.com/demo/health";
    const offline: typeof fetch = async () => {
        throw new TypeError("offline");
    };

    it.each([
        {
            failure: "HTTP 503",
            fetch: async () => new Response("unused body", { status: 503 }),
            message: `${healthUrl} returned HTTP 503`,
        },
        {
            failure: "a connection error",
            fetch: offline,
            message: `${healthUrl} could not be reached: offline`,
        },
    ])(
        "reports the selected instance and failed health check on $failure",
        async ({ fetch, message }) => {
            const { context, output } = await createContext(config, { fetch });
            const args = ["status", "--instance", "local", "--format", "json"];

            expect(await runCli(args, context)).toBe(1);
            expect(output.stderr).toBe("");
            expect(JSON.parse(output.stdout)).toEqual({
                name: "local",
                target: "compose",
                url: "https://local.example.com/demo",
                health: { status: "fail", message },
            });

            output.stdout = "";
            expect(await runCli(args.slice(0, 3), context)).toBe(1);
            expect(output.stderr).toBe("");
            expect(output.stdout).toBe(
                `local (compose) https://local.example.com/demo\nFAIL ${message}\n`,
            );
        },
    );

    it("rejects unknown formats through Commander", async () => {
        const { context, output } = await createContext();

        expect(await runCli(["status", "--format", "yaml"], context)).toBe(1);
        expect(output.stdout).toBe("");
        expect(output.stderr).toContain("Allowed choices are text, json.");
    });

    it("keeps an unknown instance error on stderr", async () => {
        const { context, output } = await createContext(config);
        const args = ["status", "--instance", "missing", "--format", "json"];

        expect(await runCli(args, context)).toBe(1);
        expect(output.stdout).toBe("");
        expect(output.stderr).toBe("Unknown instance: missing\n");
    });

    it("keeps invalid configuration errors on stderr", async () => {
        const { context, output } = await createContext(invalidConfig);

        expect(await runCli(["status", "--format", "json"], context)).toBe(1);
        expect(output.stdout).toBe("");
        expect(output.stderr).toBe(
            "Instance broken url must be an absolute HTTP(S) URL.\n",
        );
    });
});

describe("explicit instance selection", () => {
    const config: CliConfig = {
        defaultInstance: "production",
        instances: { production, staging },
    };

    it.each([
        { mode: "text", args: ["--instance", ""] },
        { mode: "JSON", args: ["--instance", "", "--format", "json"] },
        { mode: "equals syntax", args: ["--instance="] },
    ])(
        "rejects an empty instance in $mode without a health request",
        async ({ args }) => {
            const requests: string[] = [];
            const { context, output, configPath } = await createContext(
                config,
                {
                    fetch: async (input) => {
                        requests.push(String(input));
                        return new Response(null, { status: 200 });
                    },
                },
            );
            const before = await readFile(configPath, "utf8");

            expect(await runCli(["status", ...args], context)).toBe(1);
            expect(output.stdout).toBe("");
            expect(output.stderr).toBe("--instance must not be empty.\n");
            expect(requests).toEqual([]);
            expect(await readFile(configPath, "utf8")).toBe(before);
        },
    );

    it("rejects an empty instance even when no default is configured", async () => {
        const { context, output } = await createContext({
            instances: { production },
        });

        expect(await runCli(["status", "--instance", ""], context)).toBe(1);
        expect(output.stdout).toBe("");
        expect(output.stderr).toBe("--instance must not be empty.\n");
    });

    it("rejects an empty instance before dispatching a deployment command", async () => {
        // The default is external; no container runtime is needed to reproduce
        // the unwanted fallback and its different error.
        const { context, output, configPath } = await createContext(config);
        const before = await readFile(configPath, "utf8");

        expect(await runCli(["up", "--instance", ""], context)).toBe(1);
        expect(output.stdout).toBe("");
        expect(output.stderr).toBe("--instance must not be empty.\n");
        expect(await readFile(configPath, "utf8")).toBe(before);
    });

    it("rejects an empty name during init without registering a local instance", async () => {
        const { context, output, configPath } = await createContext(config);
        const before = await readFile(configPath, "utf8");
        const entries = await readdir(context.cwd);

        expect(
            await runCli(
                [
                    "init",
                    "--target",
                    "external",
                    "--url",
                    "https://new.example.com",
                    "--instance",
                    "",
                ],
                context,
            ),
        ).toBe(1);
        expect(output.stdout).toBe("");
        expect(output.stderr).toBe("--instance must not be empty.\n");
        expect(await readFile(configPath, "utf8")).toBe(before);
        expect(await readdir(context.cwd)).toEqual(entries);
    });

    it("rejects an empty instance before creating a tenant at an explicit config root", async () => {
        const { context, output, configPath } = await createContext(config);
        const before = await readFile(configPath, "utf8");
        const root = join(context.cwd, "tenant-config");
        const entries = await readdir(context.cwd);

        expect(
            await runCli(
                [
                    "config",
                    "tenant",
                    "create",
                    "synthetic",
                    "--instance",
                    "",
                    "--config-directory",
                    root,
                ],
                context,
            ),
        ).toBe(1);
        expect(output.stdout).toBe("");
        expect(output.stderr).toBe("--instance must not be empty.\n");
        expect(await readFile(configPath, "utf8")).toBe(before);
        expect(await readdir(context.cwd)).toEqual(entries);
    });
});

describe("CLI config writes", () => {
    it("creates the config with mode 0600 and leaves no temporary files", async () => {
        const configPath = join(
            await mkdtemp(join(tmpdir(), "eudiplo-cli-config-")),
            "nested",
            "config.json",
        );

        await saveConfig(configPath, {
            defaultInstance: "production",
            instances: { production },
        });
        await saveConfig(configPath, {
            defaultInstance: "staging",
            instances: { staging },
        });

        expect(await readdir(dirname(configPath))).toEqual(["config.json"]);
        expect(await loadConfig(configPath)).toMatchObject({
            defaultInstance: "staging",
        });
        if (process.platform !== "win32") {
            expect((await stat(configPath)).mode & 0o777).toBe(0o600);
        }
    });

    it("keeps the old config and removes the temporary file when the replace fails", async () => {
        const root = await mkdtemp(join(tmpdir(), "eudiplo-cli-config-"));
        // A non-empty directory where the config should be: writing the
        // temporary file works, renaming it over the directory does not.
        const configPath = join(root, "config.json");
        await mkdir(join(configPath, "keep"), { recursive: true });

        await expect(
            saveConfig(configPath, { instances: { production } }),
        ).rejects.toThrow();

        expect(await readdir(root)).toEqual(["config.json"]);
        expect(await readdir(configPath)).toEqual(["keep"]);
    });

    it.skipIf(process.platform === "win32")(
        "keeps the mode of an existing config",
        async () => {
            const configPath = join(
                await mkdtemp(join(tmpdir(), "eudiplo-cli-config-")),
                "config.json",
            );
            await saveConfig(configPath, { instances: { production } });
            await chmod(configPath, 0o640);

            await saveConfig(configPath, { instances: { staging } });

            expect((await stat(configPath)).mode & 0o777).toBe(0o640);
            expect(await readConfig(configPath)).toEqual({
                instances: { staging },
            });
        },
    );

    it.skipIf(process.platform === "win32")(
        "rewrites a hard-linked config in place",
        async () => {
            const root = await mkdtemp(join(tmpdir(), "eudiplo-cli-config-"));
            const configPath = join(root, "config.json");
            const otherLink = join(root, "shared.json");
            await saveConfig(configPath, { instances: { production } });
            await link(configPath, otherLink);

            await saveConfig(configPath, { instances: { staging } });

            expect(await readConfig(otherLink)).toEqual({
                instances: { staging },
            });
            expect(await readdir(root)).toEqual(["config.json", "shared.json"]);
        },
    );

    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
        "rewrites the config in place when its directory is read-only",
        async () => {
            const root = await mkdtemp(join(tmpdir(), "eudiplo-cli-config-"));
            const configPath = join(root, "config.json");
            await saveConfig(configPath, { instances: { production } });
            await chmod(root, 0o500);
            try {
                await saveConfig(configPath, { instances: { staging } });
            } finally {
                await chmod(root, 0o700);
            }

            expect(await readConfig(configPath)).toEqual({
                instances: { staging },
            });
            expect(await readdir(root)).toEqual(["config.json"]);
        },
    );

    it.skipIf(process.platform === "win32")(
        "keeps a symlinked config a symlink and writes its target",
        async () => {
            const root = await mkdtemp(join(tmpdir(), "eudiplo-cli-link-"));
            const target = join(root, "dotfiles", "eudiplo.json");
            const link = join(root, "home", "config.json");
            await saveConfig(target, { instances: { production } });
            await mkdir(dirname(link));
            await symlink(target, link);

            await saveConfig(link, {
                defaultInstance: "staging",
                instances: { staging },
            });

            expect((await lstat(link)).isSymbolicLink()).toBe(true);
            expect(await readConfig(target)).toEqual({
                defaultInstance: "staging",
                instances: { staging },
            });
            expect(await readdir(dirname(target))).toEqual(["eudiplo.json"]);
            expect((await stat(target)).mode & 0o777).toBe(0o600);
        },
    );

    it.skipIf(process.platform === "win32")(
        "creates the missing target of a dangling symlink",
        async () => {
            const root = await mkdtemp(join(tmpdir(), "eudiplo-cli-link-"));
            const link = join(root, "config.json");
            await symlink("dotfiles/eudiplo.json", link);

            await saveConfig(link, { instances: { production } });

            expect((await lstat(link)).isSymbolicLink()).toBe(true);
            expect(
                await readConfig(join(root, "dotfiles", "eudiplo.json")),
            ).toEqual({ instances: { production } });
        },
    );

    it("refuses to save a config that would not load again", async () => {
        const configPath = join(
            await mkdtemp(join(tmpdir(), "eudiplo-cli-config-")),
            "config.json",
        );
        await saveConfig(configPath, { instances: { production } });

        await expect(
            saveConfig(configPath, {
                defaultInstance: "missing",
                instances: { production },
            }),
        ).rejects.toThrow("Default instance missing is not defined");
        await expect(
            saveConfig(configPath, {
                instances: {
                    production: { target: "external", url: "ftp://x" },
                },
            }),
        ).rejects.toThrow("must be an absolute HTTP(S) URL");

        expect(await readdir(dirname(configPath))).toEqual(["config.json"]);
        expect(await loadConfig(configPath)).toEqual({
            defaultInstance: undefined,
            instances: { production: expect.objectContaining(production) },
        });
    });

    it("keeps config transforms pure", () => {
        const config: CliConfig = {
            defaultInstance: "production",
            instances: { production, staging },
        };
        const snapshot = structuredClone(config);

        updateInstance(config, "staging", { clientUrl: null });
        renameInstance(config, "production", "prod");
        removeInstance(config, "staging");

        expect(config).toEqual(snapshot);
    });

    it("redacts only URLs that carry user info", () => {
        expect(redactUrl("https://eudiplo.example.com")).toBe(
            "https://eudiplo.example.com",
        );
        expect(redactUrl("http://localhost:3000/api?x=@y")).toBe(
            "http://localhost:3000/api?x=@y",
        );
        expect(redactUrl("https://user@example.com/")).toBe(
            "https://***@example.com/",
        );
        expect(redactUrl("https://user:p%40ss@example.com:8443/api")).toBe(
            "https://***@example.com:8443/api",
        );
    });

    it("redacts user info the URL parser accepts without //", () => {
        expect(redactUrl("https:admin:secret@api.example.com")).toBe(
            "https://***@api.example.com/",
        );
        expect(redactUrl("https:/admin:secret@api.example.com/v1")).toBe(
            "https://***@api.example.com/v1",
        );
        expect(redactUrl("HTTPS://Admin:Secret@API.example.com")).toBe(
            "https://***@api.example.com/",
        );
    });

    it("hides values that are not URLs but could carry user info", () => {
        expect(redactUrl("//admin:secret@api.example.com")).toBe("***");
        expect(redactUrl("not a url")).toBe("not a url");
    });

    it("masks the request URL in error messages", () => {
        const url = new URL("https://admin:s3cret@api.example.com/api/health");

        expect(
            describeRequestError(
                new TypeError(
                    `Request cannot be constructed from a URL that includes credentials: ${url.href}`,
                ),
                url,
            ),
        ).toBe(
            "Request cannot be constructed from a URL that includes credentials: https://***@api.example.com/api/health",
        );
        expect(describeRequestError("offline", url)).toBe("offline");
        // `$&` in the path is text, not a pattern for the matched URL.
        const special = new URL("https://user:secret@api.example.com/$&/x");
        expect(describeRequestError(special.href, special)).toBe(
            "https://***@api.example.com/$&/x",
        );
    });
});

async function createContext(
    config?: CliConfig,
    options: { fetch?: typeof fetch; env?: NodeJS.ProcessEnv } = {},
) {
    const home = await mkdtemp(join(tmpdir(), "eudiplo-cli-home-"));
    const configPath = join(home, "config.json");
    if (config) {
        await writeFile(configPath, `${JSON.stringify(config, null, 4)}\n`);
    }
    const output = { stdout: "", stderr: "" };
    const context: CommandContext = {
        cwd: home,
        installationMethod: "npm",
        env: {
            EUDIPLO_CLI_CONFIG: configPath,
            PATH: process.env.PATH,
            ...options.env,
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
        fetch:
            options.fetch ??
            (async () => {
                throw new Error(
                    "Unexpected network request in instance tests.",
                );
            }),
        // Never open a real TLS socket from the test suite.
        readCertificate: async () => ({
            subject: "eudiplo.example.com",
            issuer: "Test CA",
            validTo: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
        }),
    };
    return { context, output, configPath };
}

async function readConfig(configPath: string): Promise<CliConfig> {
    return JSON.parse(await readFile(configPath, "utf8"));
}
