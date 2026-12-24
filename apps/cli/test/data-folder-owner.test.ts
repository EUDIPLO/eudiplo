import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readComposeUser } from "../src/services/compose-upgrade.js";
import {
    checkConfigFolderOwner,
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
            const check = await checkConfigFolderOwner(config, envPath);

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
        const check = await checkConfigFolderOwner(config, envPath, "linux");

        expect(check.status).toBe("warn");
        expect(check.message).toContain("runs as root");
    });

    it("skips Windows and a missing folder", async () => {
        const { config, envPath } = await project();

        expect(
            (await checkConfigFolderOwner(config, envPath, "win32")).status,
        ).toBe("skip");
        expect(
            (await checkConfigFolderOwner(join(config, "missing"), envPath))
                .status,
        ).toBe("skip");
    });

    it.skipIf(process.platform === "win32")(
        "names files of root before up only when the backend writes the folder",
        async () => {
            const mount = "EUDIPLO_CONFIG_MOUNT=./config:/app/config";
            const image = "EUDIPLO_IMAGE=ghcr.io/eudiplo/eudiplo";
            const ownUid = process.getuid?.() ?? 0;
            const describeProject = async (env: string, rootUid = ownUid) => {
                const { config, envPath } = await project(env);
                const message = await describeUnwritableConfig(
                    config,
                    envPath,
                    "linux",
                    rootUid,
                );
                return { config, message };
            };

            const { config, message } = await describeProject(
                `${image}:latest\n${mount}\n`,
            );
            expect(message).toContain(`sudo chown -R 1000:1000 ${config}`);

            const notOwned = await describeProject(
                `${image}:latest\n${mount}\n`,
                ownUid + 1,
            );
            expect(notOwned.message).toBeUndefined();

            for (const env of [
                `${image}:10.3.0\n${mount}\n`,
                `${image}:latest\n${mount}:ro\n`,
                `${image}:latest\n${mount}\nEUDIPLO_USER=0:0\n`,
            ]) {
                expect((await describeProject(env)).message).toBeUndefined();
            }
        },
    );
});
