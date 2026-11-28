import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { planUserSetup } from "../src/services/compose-user-setup.js";

const self = process.getuid?.() ?? -1;
const env = "EUDIPLO_CONFIG_MOUNT=./config:/app/config\n";

async function project() {
    const cwd = await mkdtemp(join(tmpdir(), "eudiplo-user-setup-"));
    await mkdir(join(cwd, "config"));
    return cwd;
}

// The test user stands in for root through the rootUid seam.
describe.skipIf(process.platform === "win32")("planUserSetup", () => {
    it("reports a config folder of root and writes no EUDIPLO_USER", async () => {
        const cwd = await project();
        const setup = await planUserSetup(env, cwd, "c.yaml", "linux", self);

        expect(setup.rootOwned).toBe(true);
        expect(setup.user).toBeUndefined();
        expect(setup.envContent).toBeUndefined();
    });

    it("does not report root when the env file already names the user", async () => {
        const cwd = await project();
        const setup = await planUserSetup(
            `${env}EUDIPLO_USER=1001:1001\n`,
            cwd,
            "c.yaml",
            "linux",
            self,
        );

        expect(setup.rootOwned).toBe(false);
    });

    it("names the folder's owner and no files when none belong to root", async () => {
        const cwd = await project();
        await writeFile(join(cwd, "config", "service.db"), "", "utf8");
        const folderSetup = await planUserSetup(
            env,
            cwd,
            "c.yaml",
            "linux",
            -1,
        );
        expect(folderSetup.rootFiles).toBeUndefined();
        expect(folderSetup.user).toBe(`${self}:${process.getgid?.()}`);
    });

    it("replaces an unedited earlier template and keeps an edited one", async () => {
        const earlier = await readFile(
            new URL("./fixtures/compose-template-10.1.0.yml", import.meta.url),
            "utf8",
        );
        const cwd = await project();
        await writeFile(join(cwd, "a.yaml"), earlier, "utf8");
        await writeFile(join(cwd, "b.yaml"), `${earlier}# mine\n`, "utf8");

        const replaced = await planUserSetup(env, cwd, "a.yaml", "linux", -1);
        const kept = await planUserSetup(env, cwd, "b.yaml", "linux", -1);

        expect(replaced.compose?.backupPath).toBe(join(cwd, "a.yaml.bak"));
        expect(replaced.edited).toBeUndefined();
        expect(kept.edited?.templatePath).toBe(join(cwd, "b.yaml.new"));
        expect(kept.compose).toBeUndefined();
    });
});
