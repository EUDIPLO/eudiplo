import { readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { addLlmsPointer } from "./llms-pointer/pointer.js";

/**
 * Runs after `docusaurus build`: adds a pointer to llms.txt near the top of
 * every Markdown copy of a page that docusaurus-plugin-llms wrote to build/
 * (generateMarkdownFiles). Not a Docusaurus plugin, because plugins' postBuild
 * hooks run concurrently and the copies might not exist yet.
 */

// The site's `url` in docusaurus.config.ts.
const llmsTxtUrl = "https://docs.eudiplo.dev/llms.txt";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const buildDir = resolve(scriptDir, "../build");

async function markdownFiles(dir: string): Promise<string[]> {
    const entries = await readdir(dir, { withFileTypes: true, recursive: true });
    return entries
        .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
        .map((entry) => join(entry.parentPath, entry.name));
}

async function main(): Promise<void> {
    const files = await markdownFiles(buildDir);
    if (files.length === 0) {
        throw new Error(`No Markdown copies in ${buildDir}; is generateMarkdownFiles on?`);
    }
    for (const file of files) {
        const markdown = await readFile(file, "utf8");
        await writeFile(file, addLlmsPointer(markdown, llmsTxtUrl), "utf8");
    }
    console.log(`Added the llms.txt pointer to ${files.length} Markdown copies in ${buildDir}`);
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
