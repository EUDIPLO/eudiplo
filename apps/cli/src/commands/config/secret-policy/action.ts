import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { CommandContext } from "../../../types.js";
import { type SecretPolicySuggestion, suggestSecretPolicy } from "./suggest.js";

export interface SuggestOptions {
    format?: "text" | "json";
}

/**
 * `eudiplo config secret-policy suggest <CONFIG_FOLDER>`: prints the
 * variables to rename into each tenant's own, `EUDIPLO_<TENANT>__…`, the
 * Vault secrets to move below each tenant's own, `<mount>/eudiplo/<tenant>/`
 * (for a key chain's private key: `EUDIPLO_<TENANT>__KEY_…` and
 * `<mount>/eudiplo/<tenant>/keys/`), and what the backend would still refuse. The bound grants come from the
 * folder's secret-policy.json, the Vault mounts from SECRET_VAULT_MOUNTS of
 * the CLI's environment. Nothing is written.
 *
 * @returns 1 when a variable is left to rename, a secret to move or a
 * problem to fix, otherwise 0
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
        suggestion = await suggestSecretPolicy(root, existing, context.env);
    } catch (error) {
        const subject =
            existing === undefined
                ? "Secret policy"
                : `Secret policy file ${path}`;
        throw new Error(`${subject}: ${(error as Error).message}`);
    }
    context.stdout.write(
        options.format === "json"
            ? `${JSON.stringify(
                  {
                      policy: path,
                      exists: existing !== undefined,
                      renames: suggestion.renames,
                      moves: suggestion.moves,
                      problems: suggestion.problems,
                  },
                  null,
                  2,
              )}\n`
            : formatSuggestion(path, existing !== undefined, suggestion),
    );
    return suggestion.renames.length +
        suggestion.moves.length +
        suggestion.problems.length >
        0
        ? 1
        : 0;
}

function formatSuggestion(
    path: string,
    exists: boolean,
    suggestion: SecretPolicySuggestion,
): string {
    const lines = [
        `Secret policy: ${path}${exists ? "" : " (none; no bound grants)"}`,
        "",
    ];
    if (suggestion.renames.length > 0)
        lines.push(
            "Rename these variables to the tenant's own, which need no grant (in the files and in the backend's environment):",
            ...suggestion.renames.map(
                (rename) =>
                    `  ${rename.variable} -> ${rename.rename}  (${rename.files.join(", ")})`,
            ),
            "",
        );
    if (suggestion.moves.length > 0)
        lines.push(
            "Move these Vault secrets below the tenant's own path, which needs no grant (in Vault and in the files):",
            ...suggestion.moves.map(
                (move) =>
                    `  ${move.secret} -> ${move.move}  (${move.files.join(", ")})`,
            ),
            "",
        );
    if (suggestion.problems.length > 0)
        lines.push(
            "The backend would still refuse:",
            ...suggestion.problems.map(
                (problem) =>
                    `  ${problem.file}${problem.path ? ` ${problem.path}` : ""}: ${problem.message}`,
            ),
            "",
        );
    if (
        suggestion.renames.length +
            suggestion.moves.length +
            suggestion.problems.length ===
        0
    )
        lines.push(
            "Every secret reference and variable of the folder is the tenant's own or covered by a bound grant.",
        );
    return `${lines.join("\n").trimEnd()}\n`;
}
