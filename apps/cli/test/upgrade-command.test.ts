import { EventEmitter } from "node:events";
import {
    chmod,
    mkdir,
    mkdtemp,
    readFile,
    stat,
    writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
    CliConfig,
    CommandContext,
    InstanceConfig,
} from "../src/types.js";

const spawnCalls: string[][] = [];
let exitCodes: Record<string, number> = {};

// No real container runtime is ever invoked.
vi.mock("node:child_process", () => ({
    spawn: vi.fn((_command: string, args: string[]) => {
        spawnCalls.push(args);
        const child = new EventEmitter() as EventEmitter & {
            stdout: EventEmitter;
            stderr: EventEmitter;
        };
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        const verb = args[args.indexOf("--project-name") + 2];
        setImmediate(() => child.emit("close", exitCodes[verb] ?? 0));
        return child;
    }),
}));

// A folder of root cannot be created here unless the tests run as root.
const userSetup = vi.hoisted(() => ({ rootOwned: false }));
vi.mock("../src/services/compose-user-setup.js", async (importOriginal) => {
    const original =
        await importOriginal<
            typeof import("../src/services/compose-user-setup.js")
        >();
    return {
        ...original,
        planUserSetup: async (
            ...args: Parameters<typeof original.planUserSetup>
        ) => {
            const setup = await original.planUserSetup(...args);
            return userSetup.rootOwned ? { ...setup, rootOwned: true } : setup;
        },
    };
});

const { runUpgradeCommand } = await import("../src/commands/upgrade/action.js");

const earlierTemplate = new URL(
    "./fixtures/compose-template-10.1.0.yml",
    import.meta.url,
);

const envContent = [
    "EUDIPLO_IMAGE=ghcr.io/eudiplo/eudiplo:8.0.2",
    "EUDIPLO_CLIENT_IMAGE=ghcr.io/eudiplo/eudiplo-client:8.0.2",
    "# keep me",
    "MY_SETTING=1",
    "",
].join("\n");

async function setup(
    options: {
        interactive?: boolean;
        answer?: string;
        instance?: Partial<InstanceConfig>;
    } = {},
) {
    const cwd = await mkdtemp(join(tmpdir(), "eudiplo-upgrade-"));
    const bin = join(cwd, "bin");
    await mkdir(bin);
    await writeFile(join(bin, "docker"), "#!/bin/sh\nexit 0\n", "utf8");
    await chmod(join(bin, "docker"), 0o700);
    const envPath = join(cwd, ".eudiplo.env");
    await writeFile(envPath, envContent, { encoding: "utf8", mode: 0o600 });

    const output = { stdout: "", stderr: "" };
    const context: CommandContext = {
        cwd,
        installationMethod: "npm",
        env: { EUDIPLO_CONTAINER_RUNTIME: "docker", PATH: bin },
        interactive: options.interactive ?? false,
        prompt: async () => options.answer ?? "",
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
    const config: CliConfig = {
        defaultInstance: "local",
        instances: {
            local: {
                target: "compose",
                url: "http://localhost:3000",
                projectDirectory: cwd,
                projectName: "eudiplo",
                envFile: ".eudiplo.env",
                ...options.instance,
            },
        },
    };
    return { config, context, output, envPath };
}

function parsed(flags: Record<string, string | boolean>) {
    return { command: "upgrade", positionals: [], flags };
}

function verbs(): string[] {
    return spawnCalls.map((args) =>
        args.slice(args.indexOf("--project-name") + 2).join(" "),
    );
}

describe("eudiplo upgrade", () => {
    beforeEach(() => {
        spawnCalls.length = 0;
        exitCodes = {};
        userSetup.rootOwned = false;
    });

    it("changes nothing when root owns config and names the chown command", async () => {
        userSetup.rootOwned = true;
        const { config, context, output } = await setup();
        const projectDirectory = join(context.cwd, "my app");
        await mkdir(projectDirectory);
        const envPath = join(projectDirectory, ".eudiplo.env");
        await writeFile(envPath, envContent, "utf8");
        config.instances.local.projectDirectory = projectDirectory;

        expect(
            await runUpgradeCommand(
                config,
                parsed({ "image-tag": "11.0.0", yes: true }),
                context,
            ),
        ).toBe(1);

        expect(output.stderr).toContain(
            `sudo chown -R "$(id -u):$(id -g)" '${join(projectDirectory, "config")}'`,
        );
        expect(await readFile(envPath, "utf8")).toBe(envContent);
        expect(spawnCalls).toEqual([]);
    });

    it("previews, rewrites only the tags, pulls and recreates", async () => {
        const { config, context, output, envPath } = await setup();

        expect(
            await runUpgradeCommand(
                config,
                parsed({ "image-tag": "8.1.0", yes: true }),
                context,
            ),
        ).toBe(0);

        expect(output.stdout).toContain(
            "ghcr.io/eudiplo/eudiplo: 8.0.2 -> 8.1.0",
        );
        expect(await readFile(envPath, "utf8")).toBe(
            envContent.replaceAll(":8.0.2", ":8.1.0"),
        );
        expect(verbs()).toEqual(["pull eudiplo eudiplo-client", "up -d"]);
        expect(output.stdout).toContain("Upgraded local to 8.1.0.");
    });

    it("pulls only the services whose image it changes", async () => {
        // A plain `compose pull` also pulls PostgreSQL, Vault and, in 8.x
        // projects, MinIO, whose images now need a login.
        const { config, context, envPath } = await setup();
        await writeFile(
            envPath,
            envContent.replace(
                "ghcr.io/eudiplo/eudiplo-client:8.0.2",
                "ghcr.io/eudiplo/eudiplo-client:8.1.0",
            ),
            "utf8",
        );

        expect(
            await runUpgradeCommand(
                config,
                parsed({ "image-tag": "8.1.0", yes: true }),
                context,
            ),
        ).toBe(0);

        expect(verbs()).toEqual(["pull eudiplo", "up -d"]);
    });

    it("moves an instance off the legacy OpenWallet Foundation images", async () => {
        const { config, context, output, envPath } = await setup();
        await writeFile(
            envPath,
            envContent.replaceAll(
                "ghcr.io/eudiplo/",
                "ghcr.io/openwallet-foundation/",
            ),
            "utf8",
        );

        expect(
            await runUpgradeCommand(
                config,
                parsed({ "image-tag": "8.1.0", yes: true }),
                context,
            ),
        ).toBe(0);

        expect(output.stdout).toContain(
            "ghcr.io/openwallet-foundation/eudiplo:8.0.2 -> ghcr.io/eudiplo/eudiplo:8.1.0",
        );
        expect(await readFile(envPath, "utf8")).toBe(
            envContent.replaceAll(":8.0.2", ":8.1.0"),
        );
    });

    it("keeps the env file owner-only", async () => {
        const { config, context, envPath } = await setup();

        await runUpgradeCommand(
            config,
            parsed({ "image-tag": "8.1.0", yes: true }),
            context,
        );

        if (process.platform !== "win32") {
            expect((await stat(envPath)).mode & 0o777).toBe(0o600);
        }
    });

    it("shows migration guides when crossing a major version", async () => {
        const { config, context, output } = await setup();

        await runUpgradeCommand(
            config,
            parsed({ "image-tag": "9.0.0", yes: true }),
            context,
        );

        expect(output.stdout).toContain(
            "https://docs.eudiplo.dev/upgrade/8.x-to-9.0",
        );
    });

    it("restores the previous tags when pulling fails", async () => {
        const { config, context, output, envPath } = await setup();
        exitCodes = { pull: 1 };

        expect(
            await runUpgradeCommand(
                config,
                parsed({ "image-tag": "8.1.0", yes: true }),
                context,
            ),
        ).toBe(1);

        expect(await readFile(envPath, "utf8")).toBe(envContent);
        expect(verbs()).toEqual(["pull eudiplo eudiplo-client"]);
        expect(output.stderr).toContain("Restored the previous image tags");
    });

    it("sets EUDIPLO_USER and replaces a Compose file without it for 11.0", async () => {
        const { config, context, output, envPath } = await setup();
        const cwd = context.cwd;
        await mkdir(join(cwd, "config"));
        const composePath = join(cwd, "eudiplo.compose.yaml");
        const oldCompose = await readFile(earlierTemplate, "utf8");
        await writeFile(composePath, oldCompose, "utf8");
        const owner = await stat(join(cwd, "config"));

        expect(
            await runUpgradeCommand(
                config,
                parsed({ "image-tag": "11.0.0", yes: true }),
                context,
            ),
        ).toBe(0);

        expect(await readFile(envPath, "utf8")).toContain(
            `EUDIPLO_USER=${owner.uid}:${owner.gid}`,
        );
        expect(await readFile(composePath, "utf8")).toContain(
            "${EUDIPLO_USER:-1000:1000}",
        );
        expect(await readFile(`${composePath}.bak`, "utf8")).toBe(oldCompose);
        expect(output.stdout).toContain("the owner of ./config");
        expect(output.stdout).toContain(`kept as ${composePath}.bak`);
        expect(verbs().some((verb) => verb.startsWith("up"))).toBe(true);
    });

    it("keeps an edited Compose file and writes the template next to it", async () => {
        const { config, context, output } = await setup();
        await mkdir(join(context.cwd, "config"));
        const composePath = join(context.cwd, "eudiplo.compose.yaml");
        const edited = `${await readFile(earlierTemplate, "utf8")}# mine\n`;
        await writeFile(composePath, edited, "utf8");

        await runUpgradeCommand(
            config,
            parsed({ "image-tag": "11.0.0", yes: true }),
            context,
        );

        expect(await readFile(composePath, "utf8")).toBe(edited);
        expect(await readFile(`${composePath}.new`, "utf8")).toContain(
            "${EUDIPLO_USER:-1000:1000}",
        );
        expect(output.stdout).toContain("was changed after eudiplo init");
        expect(output.stdout).toContain("The services were not recreated");
        expect(verbs().some((verb) => verb.startsWith("up"))).toBe(false);
    });

    it("removes the written template when pulling fails", async () => {
        const { config, context } = await setup();
        await mkdir(join(context.cwd, "config"));
        const composePath = join(context.cwd, "eudiplo.compose.yaml");
        const edited = `${await readFile(earlierTemplate, "utf8")}# mine\n`;
        await writeFile(composePath, edited, "utf8");
        exitCodes = { pull: 1 };

        await runUpgradeCommand(
            config,
            parsed({ "image-tag": "11.0.0", yes: true }),
            context,
        );

        expect(await readFile(composePath, "utf8")).toBe(edited);
        await expect(stat(`${composePath}.new`)).rejects.toThrow();
    });

    it("names the replaced Compose file when recreating fails", async () => {
        const { config, context, output } = await setup();
        await mkdir(join(context.cwd, "config"));
        const composePath = join(context.cwd, "eudiplo.compose.yaml");
        await writeFile(
            composePath,
            await readFile(earlierTemplate, "utf8"),
            "utf8",
        );
        exitCodes = { up: 1 };

        await runUpgradeCommand(
            config,
            parsed({ "image-tag": "11.0.0", yes: true }),
            context,
        );

        expect(output.stderr).toContain(
            `the previous file is ${composePath}.bak`,
        );
    });

    it("leaves a Compose file that uses EUDIPLO_USER as it is", async () => {
        const { config, context, envPath } = await setup();
        await mkdir(join(context.cwd, "config"));
        const composePath = join(context.cwd, "eudiplo.compose.yaml");
        const current =
            "services:\n  eudiplo:\n    user: '${EUDIPLO_USER:-1000:1000}'\n    # mine\n";
        await writeFile(composePath, current, "utf8");

        await runUpgradeCommand(
            config,
            parsed({ "image-tag": "11.0.0", yes: true }),
            context,
        );

        expect(await readFile(composePath, "utf8")).toBe(current);
        await expect(stat(`${composePath}.bak`)).rejects.toThrow();
        expect(await readFile(envPath, "utf8")).toContain("EUDIPLO_USER=");
    });

    it("keeps an EUDIPLO_USER the env file sets", async () => {
        const { config, context, envPath, output } = await setup();
        await writeFile(
            envPath,
            `${envContent}EUDIPLO_USER=1001:1001\n`,
            "utf8",
        );
        await mkdir(join(context.cwd, "config"));

        await runUpgradeCommand(
            config,
            parsed({ "image-tag": "11.0.0", yes: true }),
            context,
        );

        const env = await readFile(envPath, "utf8");
        expect(env.match(/^EUDIPLO_USER=/gm)).toHaveLength(1);
        expect(env).toContain("EUDIPLO_USER=1001:1001");
        expect(output.stdout).not.toContain("belongs to root");
    });

    it("leaves EUDIPLO_USER and the Compose file alone before 11.0", async () => {
        const { config, context, envPath } = await setup();
        await mkdir(join(context.cwd, "config"));
        const composePath = join(context.cwd, "eudiplo.compose.yaml");
        await writeFile(composePath, "services: {}\n", "utf8");

        await runUpgradeCommand(
            config,
            parsed({ "image-tag": "10.2.0", yes: true }),
            context,
        );

        expect(await readFile(envPath, "utf8")).not.toContain("EUDIPLO_USER");
        expect(await readFile(composePath, "utf8")).toBe("services: {}\n");
    });

    it("prepares the user even when the tag is already current", async () => {
        const { config, context, envPath } = await setup();
        await writeFile(
            envPath,
            envContent.replaceAll("8.0.2", "11.0.0"),
            "utf8",
        );
        await mkdir(join(context.cwd, "config"));

        await runUpgradeCommand(
            config,
            parsed({ "image-tag": "11.0.0", yes: true }),
            context,
        );

        expect(await readFile(envPath, "utf8")).toContain("EUDIPLO_USER=");
    });

    it("restores the env and Compose file when pulling fails", async () => {
        const { config, context, envPath } = await setup();
        await mkdir(join(context.cwd, "config"));
        const composePath = join(context.cwd, "eudiplo.compose.yaml");
        const oldCompose = await readFile(earlierTemplate, "utf8");
        await writeFile(composePath, oldCompose, "utf8");
        exitCodes = { pull: 1 };

        await runUpgradeCommand(
            config,
            parsed({ "image-tag": "11.0.0", yes: true }),
            context,
        );

        expect(await readFile(envPath, "utf8")).toBe(envContent);
        expect(await readFile(composePath, "utf8")).toBe(oldCompose);
    });

    it("requires --yes when not interactive and changes nothing", async () => {
        const { config, context, envPath } = await setup({
            interactive: false,
        });

        await expect(
            runUpgradeCommand(
                config,
                parsed({ "image-tag": "8.1.0" }),
                context,
            ),
        ).rejects.toThrow("upgrade requires --yes in non-interactive mode.");

        expect(await readFile(envPath, "utf8")).toBe(envContent);
        expect(spawnCalls).toHaveLength(0);
    });

    it("asks for confirmation and cancels on no", async () => {
        const { config, context, output, envPath } = await setup({
            interactive: true,
            answer: "n",
        });

        expect(
            await runUpgradeCommand(
                config,
                parsed({ "image-tag": "8.1.0" }),
                context,
            ),
        ).toBe(0);

        expect(output.stdout).toContain(
            "Upgrade cancelled. Nothing was changed.",
        );
        expect(await readFile(envPath, "utf8")).toBe(envContent);
        expect(spawnCalls).toHaveLength(0);
    });

    it("proceeds when the confirmation is yes", async () => {
        const { config, context } = await setup({
            interactive: true,
            answer: "yes",
        });

        await runUpgradeCommand(
            config,
            parsed({ "image-tag": "8.1.0" }),
            context,
        );

        expect(verbs()).toEqual(["pull eudiplo eudiplo-client", "up -d"]);
    });

    it("does nothing when already on the requested tag", async () => {
        const { config, context, output } = await setup();

        await runUpgradeCommand(
            config,
            parsed({ "image-tag": "8.0.2", yes: true }),
            context,
        );

        expect(output.stdout).toContain("local already uses image tag 8.0.2.");
        expect(spawnCalls).toHaveLength(0);
    });

    it("fails clearly for external instances", async () => {
        const { config, context } = await setup({
            instance: { target: "external" },
        });

        await expect(
            runUpgradeCommand(
                config,
                parsed({ "image-tag": "8.1.0", yes: true }),
                context,
            ),
        ).rejects.toThrow(
            "upgrade is not available for externally managed deployments",
        );
    });

    it("refuses read-only instances", async () => {
        const { config, context, envPath } = await setup({
            instance: { readOnly: true },
        });

        await expect(
            runUpgradeCommand(
                config,
                parsed({ "image-tag": "8.1.0", yes: true }),
                context,
            ),
        ).rejects.toThrow(/read-only/);
        expect(await readFile(envPath, "utf8")).toBe(envContent);
    });
});
