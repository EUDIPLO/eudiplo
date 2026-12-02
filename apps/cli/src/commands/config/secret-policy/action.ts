import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { CommandContext } from "../../../types.js";
import { type SecretPolicySuggestion, suggestSecretPolicy } from "./suggest.js";

export interface SuggestOptions {
    write?: boolean;
    format?: "text" | "json";
}

/**
 * `eudiplo config secret-policy suggest <CONFIG_FOLDER>`: prints the grants
 * and templates the folder's files need beyond its secret-policy.json, and
 * with `--write` merges them into the file.
 *
 * @returns 1 when the backend would still refuse a reference or placeholder
 * of the folder with the suggested policy, otherwise 0
 */
export async function runSecretPolicySuggest(
    folder: string,
    options: SuggestOptions,
    context: CommandContext,
): Promise<number> {
    const root = isAbsolute(folder) ? folder : join(context.cwd, folder);
    if (!existsSync(root))
        throw new Error(`Configuration folder not found: ${root}`);
    const path = join(root, "secret-policy.json");
    const existing = existsSync(path)
        ? await readFile(path, "utf8")
        : undefined;
    let suggestion: SecretPolicySuggestion;
    try {
        suggestion = await suggestSecretPolicy(root, existing);
    } catch (error) {
        throw new Error(
            `Secret policy file ${path}: ${(error as Error).message}`,
        );
    }
    const additions =
        suggestion.grants.length + suggestion.templates.length > 0;
    // Never write a file the CLI can tell the backend would refuse at
    // startup; it cannot see grants of EUDIPLO's own settings.
    const written =
        options.write === true && additions && suggestion.mergedValid;
    if (written)
        await writeFile(
            path,
            `${JSON.stringify(suggestion.merged, null, indentOf(existing))}\n`,
            "utf8",
        );
    context.stdout.write(
        options.format === "json"
            ? `${JSON.stringify(
                  {
                      policy: path,
                      exists: existing !== undefined,
                      add: {
                          grants: suggestion.grants,
                          templates: suggestion.templates,
                      },
                      rewrites: suggestion.rewrites,
                      problems: suggestion.problems,
                      written,
                  },
                  null,
                  2,
              )}\n`
            : formatSuggestion(path, existing !== undefined, suggestion, {
                  write: options.write === true,
                  written,
              }),
    );
    return suggestion.problems.length > 0 ? 1 : 0;
}

/** The indentation of `text`, so that a rewritten file keeps its style. */
function indentOf(text: string | undefined): string | number {
    const match = text ? /^[ \t]+(?=")/m.exec(text) : null;
    return match ? match[0] : 2;
}

const quoted = (value: string) => JSON.stringify(value);

function formatSuggestion(
    path: string,
    exists: boolean,
    suggestion: SecretPolicySuggestion,
    { write, written }: { write: boolean; written: boolean },
): string {
    const lines = [
        `Secret policy: ${path}${exists ? "" : " (does not exist yet)"}`,
        "",
    ];
    const additions = [
        ...suggestion.grants.map(
            (grant) =>
                `+ ${grant.scope}.${grant.source}: ${quoted(grant.pattern)}  (${grant.files.join(", ")})`,
        ),
        ...suggestion.templates.map(
            (template) =>
                `+ templates.tenant: ${quoted(template.variable)}  (${template.files.join(", ")})`,
        ),
    ];
    if (additions.length > 0)
        lines.push("Grants and templates the folder needs:", ...additions, "");
    else
        lines.push(
            "The policy already grants every secret reference and placeholder variable of the folder.",
            "",
        );
    if (suggestion.rewrites.length > 0)
        lines.push(
            "Write these placeholders in secret fields as secret references (the grants above assume it):",
            ...suggestion.rewrites.map(
                (rewrite) =>
                    `  ${rewrite.file} ${rewrite.path}: ${rewrite.placeholder} -> ${rewrite.reference}`,
            ),
            "",
        );
    if (suggestion.problems.length > 0)
        lines.push(
            "Still refused with these grants:",
            ...suggestion.problems.map(
                (problem) =>
                    `  ${problem.file}${problem.path ? ` ${problem.path}` : ""}: ${problem.message}`,
            ),
            "",
        );
    if (additions.length > 0)
        lines.push(
            written
                ? `Added ${additions.length} entr${additions.length === 1 ? "y" : "ies"} to ${path}.`
                : !suggestion.mergedValid
                  ? `${write ? "Not written" : "Do not add them yet"}: the backend would refuse ${path} with these grants; resolve the problems above first.`
                  : `Run with --write to add them to ${path}; existing entries are kept.`,
        );
    return `${lines.join("\n").trimEnd()}\n`;
}
