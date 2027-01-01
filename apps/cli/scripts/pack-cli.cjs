#!/usr/bin/env node
/**
 * Builds the EUDIPLO CLI and packs it as an npm tarball. Publishing is a
 * separate step without a build, see scripts/publish-npm-packages.sh.
 *
 * Usage: node apps/cli/scripts/pack-cli.cjs <output directory>
 */

const { spawnSync } = require("node:child_process");
const { chmodSync, readFileSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");

const cliDirectory = join(__dirname, "..");
const packageJsonPath = join(cliDirectory, "package.json");

if (!process.argv[2]) {
    console.error("Usage: node apps/cli/scripts/pack-cli.cjs <output directory>");
    process.exit(1);
}
const outputDirectory = resolve(process.argv[2]);

run("pnpm", ["build:publish"]);
// The bin entry. Whether pnpm already made it executable depends on the install.
chmodSync(join(cliDirectory, "dist/index.js"), 0o755);

// The bundle contains the private @eudiplo/config-format package, which npm
// could not install.
const originalPackageJson = readFileSync(packageJsonPath, "utf8");
const packageJson = JSON.parse(originalPackageJson);
delete packageJson.dependencies?.["@eudiplo/config-format"];
writeFileSync(packageJsonPath, `${JSON.stringify(packageJson, null, 4)}\n`);

try {
    run("npm", ["pack", "--ignore-scripts", "--pack-destination", outputDirectory]);
} finally {
    writeFileSync(packageJsonPath, originalPackageJson);
}

function run(command, args) {
    const result = spawnSync(command, args, { cwd: cliDirectory, stdio: "inherit" });
    if (result.error || result.status !== 0) {
        throw new Error(
            `${command} ${args[0]} failed: ${result.error?.message ?? `exit code ${result.status}`}`,
        );
    }
}
