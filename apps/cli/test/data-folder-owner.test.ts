import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createComposeEnv } from "../src/services/compose-project.js";
import { readComposeUser } from "../src/services/compose-upgrade.js";
import {
    checkConfigFolderOwner,
    describeRootOwned,
    describeUnwritableConfig,
} from "../src/services/data-folder-owner.js";

async function project(env?: string) {
    const cwd = await mkdtemp(join(tmpdir(), "eudiplo-owner-"));
    const config = join(cwd, "config");
    await mkdir(join(config, "tenant"), { recursive: true });
    await writeFile(join(config, "tenant", "info.json"), "{}", "utf8");
    const envPath = join(cwd, ".eudiplo.env");
    if (env !== undefined) {
        await writeFile(envPath, env, "utf8");
    }
    return { config, envPath };
}

describe("config folder owner check", () => {
    it("reads EUDIPLO_USER from an env file", () => {
        expect(readComposeUser("A=1\nEUDIPLO_USER=1001:1002\n")).toBe(
            "1001:1002",
        );
        expect(readComposeUser("EUDIPLO_USER='5:6'\r\n")).toBe("5:6");
        expect(readComposeUser("# EUDIPLO_USER=1:1\n")).toBeUndefined();
        expect(readComposeUser("EUDIPLO_USER=\n")).toBeUndefined();
    });

    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
        "passes when no entry belongs to root",
        async () => {
            const { config, envPath } = await project("");
            const check = await checkConfigFolderOwner(config, envPath, {});

            expect(check.status).toBe("pass");
            expect(check.message).toContain("runs as 1000:1000");
        },
    );

    it.skipIf(process.platform === "win32")(
        "names files of root and the chown command",
        async () => {
            const { config, envPath } = await project(
                "EUDIPLO_USER=1001:1002\n",
            );
            await writeFile(join(config, "service.db"), "", "utf8");
            await writeFile(join(config, "kms.json"), "{}", "utf8");
            // Every entry belongs to the test user, who stands in for root.
            const check = await checkConfigFolderOwner(
                config,
                envPath,
                {},
                "linux",
                process.getuid?.(),
            );

            expect(check.status).toBe("warn");
            expect(check.message).toContain("5 entries");
            expect(check.message).toContain("and 2 more");
            expect(check.message).toContain(
                `sudo chown -R 1001:1002 ${config}`,
            );
        },
    );

    it("warns when the backend would run as root", async () => {
        const { config, envPath } = await project("EUDIPLO_USER=0:0\n");
        const check = await checkConfigFolderOwner(
            config,
            envPath,
            {},
            "linux",
        );

        expect(check.status).toBe("warn");
        expect(check.message).toContain("runs as root");
    });

    it("prefers EUDIPLO_USER of the shell over the env file", async () => {
        const { config, envPath } = await project("EUDIPLO_USER=1001:1002\n");
        const check = await checkConfigFolderOwner(
            config,
            envPath,
            { EUDIPLO_USER: "0:0" },
            "linux",
        );

        expect(check.message).toContain("runs as root (EUDIPLO_USER=0:0)");
    });

    it("skips Windows and a missing folder", async () => {
        const { config, envPath } = await project();

        expect(
            (await checkConfigFolderOwner(config, envPath, {}, "win32")).status,
        ).toBe("skip");
        expect(
            (await checkConfigFolderOwner(join(config, "missing"), envPath, {}))
                .status,
        ).toBe("skip");
    });

    describe.skipIf(process.platform === "win32")("before up", () => {
        const image = "EUDIPLO_IMAGE=ghcr.io/eudiplo/eudiplo";
        const mount = "EUDIPLO_CONFIG_MOUNT=./config:/app/config";
        const ownUid = process.getuid?.() ?? 0;

        // Every entry belongs to the test user, who stands in for root.
        async function describeProject(
            env: string,
            {
                shellEnv = {},
                platform = "linux",
                rootUid = ownUid,
            }: {
                shellEnv?: NodeJS.ProcessEnv;
                platform?: NodeJS.Platform;
                rootUid?: number;
            } = {},
        ) {
            const { config, envPath } = await project(env);
            const message = await describeUnwritableConfig(
                config,
                envPath,
                shellEnv,
                platform,
                rootUid,
            );
            return { config, message };
        }

        it("names files of root for the env file init writes", async () => {
            const { config, message } = await describeProject(
                createComposeEnv({ mode: "demo", imageTagOverride: "latest" }),
            );

            expect(message).toContain(`sudo chown -R 1000:1000 ${config}`);
        });

        it.each([
            ["no image line", `${mount}\n`],
            ["11.0 with a digest", `${image}:11.0.0@sha256:0a1b\n${mount}\n`],
            ["CRLF line endings", `${image}:latest\r\n${mount}\r\n`],
        ])("names files of root with %s", async (_case, env) => {
            expect((await describeProject(env)).message).toContain("chown");
        });

        it.each([
            ["an image before 11.0", `${image}:10.3.0\n${mount}\n`],
            [
                "an image before 11.0 with a digest",
                `${image}:10.3.0@sha256:0a1b\n${mount}\n`,
            ],
            ["a read-only mount", `${image}:latest\n${mount}:ro\n`],
            [
                "a backend that runs as root",
                `${image}:latest\n${mount}\nEUDIPLO_USER=0:0\n`,
            ],
        ])("prints nothing for %s", async (_case, env) => {
            expect((await describeProject(env)).message).toBeUndefined();
        });

        it("prints nothing without files of root or on Windows", async () => {
            const env = `${image}:latest\n${mount}\n`;

            expect(
                (await describeProject(env, { rootUid: ownUid + 1 })).message,
            ).toBeUndefined();
            expect(
                (await describeProject(env, { platform: "win32" })).message,
            ).toBeUndefined();
        });

        it("prefers shell variables over the env file, as Compose does", async () => {
            const env = `${image}:latest\n${mount}\nEUDIPLO_USER=1001:1002\n`;

            for (const shellEnv of [
                { EUDIPLO_USER: "0:0" },
                { EUDIPLO_IMAGE: "ghcr.io/eudiplo/eudiplo:10.3.0" },
                { EUDIPLO_CONFIG_MOUNT: "./other:/app/config" },
            ]) {
                expect(
                    (await describeProject(env, { shellEnv })).message,
                ).toBeUndefined();
            }
            expect(
                (
                    await describeProject(env, {
                        shellEnv: { EUDIPLO_USER: "5:6" },
                    })
                ).message,
            ).toContain("sudo chown -R 5:6 ");
            // Set but empty: Compose uses the default of the Compose file.
            expect(
                (await describeProject(env, { shellEnv: { EUDIPLO_USER: "" } }))
                    .message,
            ).toContain("sudo chown -R 1000:1000 ");
        });
    });

    it("quotes a folder with shell characters in the chown command", () => {
        expect(
            describeRootOwned(
                "/srv/app data/it's",
                ["/srv/app data/it's"],
                "1:2",
            ),
        ).toContain(String.raw`sudo chown -R 1:2 '/srv/app data/it'\''s'`);
        expect(
            describeRootOwned("/srv/$(id)", ["/srv/$(id)"], "1:2"),
        ).toContain("sudo chown -R 1:2 '/srv/$(id)'");
    });
});
