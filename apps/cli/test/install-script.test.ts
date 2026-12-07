import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const installScript = fileURLToPath(new URL("../install.sh", import.meta.url));

/** Sources install.sh (which then skips main) and runs a snippet in bash. */
function runInstallFunction(snippet: string) {
    const result = spawnSync(
        "bash",
        ["-c", `source "$1"; ${snippet}`, "bash", installScript],
        { encoding: "utf8" },
    );
    return {
        code: result.status,
        stdout: result.stdout,
        stderr: result.stderr,
    };
}

describe.skipIf(process.platform === "win32")("install.sh", () => {
    let dir: string;

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), "eudiplo-install-test-"));
    });

    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    async function osRelease(content: string) {
        const file = join(dir, "os-release");
        await writeFile(file, content);
        return file;
    }

    async function stubBinary(output: string, exitCode: number) {
        const file = join(dir, "eudiplo");
        await writeFile(
            file,
            `#!/usr/bin/env bash\nprintf '%s\\n' ${JSON.stringify(output)} >&2\nexit ${exitCode}\n`,
        );
        await chmod(file, 0o755);
        return file;
    }

    it.each([
        ["piped into bash, as with curl | bash", true],
        ["run as a file", false],
    ])("runs the installer when %s", async (_name, piped) => {
        // A failing curl stub stops main at its first network call.
        const curl = join(dir, "curl");
        await writeFile(
            curl,
            "#!/usr/bin/env bash\necho curl stub called >&2\nexit 1\n",
        );
        await chmod(curl, 0o755);

        const result = spawnSync("bash", piped ? [] : [installScript], {
            encoding: "utf8",
            env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
            input: piped ? readFileSync(installScript, "utf8") : "",
        });

        expect(result.status).toBe(1);
        expect(result.stderr).toContain("curl stub called");
    });

    it("does not run the installer when sourced", () => {
        const result = runInstallFunction("echo sourced");

        expect(result.code).toBe(0);
        expect(result.stdout).toBe("sourced\n");
    });

    it.each([
        ["ID=ubuntu\nID_LIKE=debian\n", "apt-get install -y libatomic1"],
        [
            'ID=rocky\nID_LIKE="rhel centos fedora"\n',
            "dnf install -y libatomic",
        ],
        [
            'ID="opensuse-leap"\nID_LIKE="suse opensuse"\n',
            "zypper install -y libatomic1",
        ],
    ])(
        "names the libatomic package of the distribution: %s",
        async (content, command) => {
            const file = await osRelease(content);

            const result = runInstallFunction(
                `libatomic_install_commands "${file}"`,
            );

            expect(result.code).toBe(0);
            expect(result.stdout.trim().split("\n")).toHaveLength(1);
            expect(result.stdout).toContain(command);
        },
    );

    it("lists the common package commands for an unknown distribution", async () => {
        const file = await osRelease("ID=arch\n");

        const result = runInstallFunction(
            `libatomic_install_commands "${file}"`,
        );

        expect(result.stdout).toContain("apt-get install -y libatomic1");
        expect(result.stdout).toContain("dnf install -y libatomic");
        expect(result.stdout).toContain("zypper install -y libatomic1");
    });

    it("stays silent when the installed binary starts", async () => {
        const binary = await stubBinary("@eudiplo/cli 10.1.0", 0);

        const result = runInstallFunction(
            `check_binary_runs "${binary}"; echo ok`,
        );

        expect(result.code).toBe(0);
        expect(result.stdout).toBe("ok\n");
        expect(result.stderr).toBe("");
    });

    it("explains a missing libatomic and fails", async () => {
        const binary = await stubBinary(
            "eudiplo: error while loading shared libraries: libatomic.so.1: cannot open shared object file: No such file or directory",
            127,
        );

        const result = runInstallFunction(
            `check_binary_runs "${binary}"; echo not reached`,
        );

        expect(result.code).toBe(1);
        expect(result.stdout).not.toContain("not reached");
        expect(result.stderr).toContain("libatomic.so.1 is missing");
        expect(result.stderr).toMatch(
            /^ {2}(sudo )?(apt-get|dnf|zypper) install -y libatomic/m,
        );
    });

    it("shows the start error of other failures and fails", async () => {
        const binary = await stubBinary("some other loader error", 1);

        const result = runInstallFunction(`check_binary_runs "${binary}"`);

        expect(result.code).toBe(1);
        expect(result.stderr).toContain("does not start:");
        expect(result.stderr).toContain("  some other loader error");
        expect(result.stderr).toContain("npm install -g @eudiplo/cli");
    });
});
