import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adoptersSection } from "./adopters-docs/section.js";

/**
 * Generates docs/_generated/adopters.md for showcase.md from the "## Adopters"
 * section of the repository's ADOPTERS.md, the one list of organizations that
 * use EUDIPLO.
 */

const scriptDir = dirname(fileURLToPath(import.meta.url));
const sourceFile = resolve(scriptDir, "../../../ADOPTERS.md");
const outputFile = resolve(scriptDir, "../docs/_generated/adopters.md");

async function main(): Promise<void> {
    const markdown = adoptersSection(await readFile(sourceFile, "utf8"));
    await mkdir(dirname(outputFile), { recursive: true });
    await writeFile(outputFile, markdown, "utf8");
    console.log(`Generated ${outputFile}`);
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
