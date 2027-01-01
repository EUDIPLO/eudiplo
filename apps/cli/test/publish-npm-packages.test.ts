import { spawnSync } from "node:child_process";
import {
    chmod,
    mkdir,
    mkdtemp,
    readFile,
    rename,
    rm,
    writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const publishScript = fileURLToPath(
    new URL("../../../scripts/publish-npm-packages.sh", import.meta.url),
);
const PRE_RELEASE = String.raw`[0-9]+\.[0-9]+\.[0-9]+-main\.abc1234`;

// Each test starts several npm processes.
const options = { skip: process.platform === "win32", timeout: 30_000 };

describe("publish-npm-packages.sh", options, () => {
    let dir: string;
    let packages: string;

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), "eudiplo-publish-test-"));
        packages = join(dir, "packages");
        await mkdir(packages);
        await mkdir(join(dir, "bin"));

        // `npm pack` is real. `npm view` answers from the file `published`, and
        // `npm publish` only records its arguments.
        const npm = spawnSync("sh", ["-c", "command -v npm"], {
            encoding: "utf8",
        });
        const stub = join(dir, "bin/npm");
        await writeFile(
            stub,
            `#!/usr/bin/env bash
case "$1" in
  view)
    line="$(grep -F "$2 " "${dir}/published")" || line="$2 E404"
    case "$line" in
      *" sha512-"*) echo "\\"\${line#* }\\"" ;;
      *) echo "{\\"error\\":{\\"code\\":\\"\${line#* }\\"}}"; exit 1 ;;
    esac ;;
  publish) echo "$*" >> "${dir}/calls"; [ ! -e "${dir}/publish-fails" ] ;;
  *) exec "${npm.stdout.trim()}" "$@" ;;
esac
`,
        );
        await chmod(stub, 0o755);
        await writeFile(join(dir, "published"), "");
        await writeFile(join(dir, "calls"), "");
    });

    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    /** Packs a package and returns the integrity of its tarball. */
    async function pack(
        name: string,
        version: string,
        manifest: Record<string, unknown> = {},
    ): Promise<string> {
        const source = await mkdtemp(join(dir, "source-"));
        await writeFile(
            join(source, "package.json"),
            JSON.stringify({
                name,
                version,
                publishConfig: { access: "public" },
                ...manifest,
            }),
        );
        const result = spawnSync(
            "npm",
            ["pack", "--json", "--pack-destination", packages],
            {
                cwd: source,
                encoding: "utf8",
            },
        );
        return (
            Object.values(JSON.parse(result.stdout))[0] as { integrity: string }
        ).integrity;
    }

    async function publish(
        tag: string,
        versionPattern: string,
        env: NodeJS.ProcessEnv = {},
    ) {
        const result = spawnSync(
            "bash",
            [publishScript, packages, tag, versionPattern],
            {
                encoding: "utf8",
                env: {
                    ...process.env,
                    ...env,
                    PATH: `${join(dir, "bin")}:${process.env.PATH}`,
                },
            },
        );
        const calls = (await readFile(join(dir, "calls"), "utf8"))
            .split("\n")
            .filter(Boolean);
        return { code: result.status, stderr: result.stderr, calls };
    }

    it("publishes both tarballs with provenance and without scripts", async () => {
        await pack("@eudiplo/sdk-core", "1.2.3-main.abc1234");
        await pack("@eudiplo/cli", "1.2.3-main.abc1234");

        const { code, calls } = await publish("main", PRE_RELEASE);

        expect(code).toBe(0);
        expect(calls).toEqual(
            ["sdk-core", "cli"].map((name) =>
                expect.stringMatching(
                    new RegExp(
                        `/${name}/package --ignore-scripts --tag main --access public --provenance$`,
                    ),
                ),
            ),
        );
    });

    it.each([
        ["a release version", "1.2.3"],
        ["the version of another commit", "1.2.3-main.def5678"],
        [
            "a version that only starts like an allowed one",
            "1.2.3-main.abc1234.1",
        ],
    ])("publishes nothing when one tarball has %s", async (_name, version) => {
        await pack("@eudiplo/sdk-core", "1.2.3-main.abc1234");
        await pack("@eudiplo/cli", version);

        const { code, stderr, calls } = await publish("main", PRE_RELEASE);

        expect(code).toBe(1);
        expect(stderr).toContain(`@eudiplo/cli has version ${version}`);
        expect(calls).toEqual([]);
    });

    it("publishes nothing when a tarball is missing", async () => {
        await pack("@eudiplo/sdk-core", "1.2.3");

        const { code, stderr, calls } = await publish("latest", "1[.]2[.]3");

        expect(code).toBe(1);
        expect(stderr).toContain("Expected one tarball of @eudiplo/cli");
        expect(calls).toEqual([]);
    });

    it("skips a version that is already on npm with the same content", async () => {
        const integrity = await pack("@eudiplo/sdk-core", "1.2.3");
        await pack("@eudiplo/cli", "1.2.3");
        await writeFile(
            join(dir, "published"),
            `@eudiplo/sdk-core@1.2.3 ${integrity}\n`,
        );

        const { code, calls } = await publish("latest", "1[.]2[.]3");

        expect(code).toBe(0);
        expect(calls).toEqual([expect.stringContaining("/cli/package ")]);
    });

    it("publishes nothing when one version is already on npm with other content", async () => {
        await pack("@eudiplo/sdk-core", "1.2.3");
        await pack("@eudiplo/cli", "1.2.3");
        await writeFile(
            join(dir, "published"),
            "@eudiplo/cli@1.2.3 sha512-other\n",
        );

        const { code, stderr, calls } = await publish("latest", "1[.]2[.]3");

        expect(code).toBe(1);
        expect(stderr).toContain("already on npm with different content");
        expect(calls).toEqual([]);
    });

    it("publishes nothing when npm cannot be asked for a version", async () => {
        await pack("@eudiplo/sdk-core", "1.2.3");
        await pack("@eudiplo/cli", "1.2.3");
        await writeFile(join(dir, "published"), "@eudiplo/cli@1.2.3 E503\n");

        const { code, stderr, calls } = await publish("latest", "1[.]2[.]3");

        expect(code).toBe(1);
        expect(stderr).toContain("Could not look up @eudiplo/cli@1.2.3");
        expect(calls).toEqual([]);
    });

    it.each([
        [
            "configures npm through publishConfig",
            { publishConfig: { access: "public", "https-proxy": "http://x" } },
            "unexpected publishConfig",
        ],
        [
            "depends on a workspace package",
            { dependencies: { "@eudiplo/config-format": "workspace:*" } },
            "unpublished workspace package @eudiplo/config-format",
        ],
    ])(
        "publishes nothing when one package %s",
        async (_name, manifest, message) => {
            await pack("@eudiplo/sdk-core", "1.2.3");
            await pack("@eudiplo/cli", "1.2.3", manifest);

            const { code, stderr, calls } = await publish(
                "latest",
                "1[.]2[.]3",
            );

            expect(code).toBe(1);
            expect(stderr).toContain(message);
            expect(calls).toEqual([]);
        },
    );

    it("publishes nothing when a tarball contains another package", async () => {
        await pack("@eudiplo/sdk-core", "1.2.3");
        await pack("@eudiplo/other", "1.2.3");
        await rename(
            join(packages, "eudiplo-other-1.2.3.tgz"),
            join(packages, "eudiplo-cli-1.2.3.tgz"),
        );

        const { code, stderr, calls } = await publish("latest", "1[.]2[.]3");

        expect(code).toBe(1);
        expect(stderr).toContain(
            "@eudiplo/cli contains the package @eudiplo/other",
        );
        expect(calls).toEqual([]);
    });

    it("publishes nothing when a package has two tarballs", async () => {
        await pack("@eudiplo/sdk-core", "1.2.3");
        await pack("@eudiplo/sdk-core", "1.2.4");
        await pack("@eudiplo/cli", "1.2.3");

        const { code, stderr, calls } = await publish("latest", "1[.]2[.]3");

        expect(code).toBe(1);
        expect(stderr).toContain("found 2");
        expect(calls).toEqual([]);
    });

    it("fails when npm refuses a package", async () => {
        await pack("@eudiplo/sdk-core", "1.2.3");
        await pack("@eudiplo/cli", "1.2.3");
        await writeFile(join(dir, "publish-fails"), "");

        const { code, calls } = await publish("latest", "1[.]2[.]3");

        expect(code).toBe(1);
        expect(calls).toHaveLength(1);
    });

    it("publishes nothing in a dry run", async () => {
        await pack("@eudiplo/sdk-core", "1.2.3");
        await pack("@eudiplo/cli", "1.2.3");

        const { code, calls } = await publish("latest", "1[.]2[.]3", {
            DRY_RUN: "true",
        });

        expect(code).toBe(0);
        expect(calls).toEqual([]);
    });
});
