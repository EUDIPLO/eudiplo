import { Command, Option } from "commander";
import type { CommandContext } from "../../../types.js";
import type { SetExitCode } from "../../shared.js";
import { runSecretPolicySuggest } from "./action.js";

export function createSecretPolicyCommand(
    context: CommandContext,
    setExitCode: SetExitCode,
): Command {
    const secretPolicy = new Command("secret-policy")
        .description(
            "Work with the instance's secret policy (secret-policy.json in CONFIG_FOLDER)",
        )
        .helpCommand(true);
    secretPolicy
        .command("suggest <config-folder>")
        .description(
            "Print the variables a tenant's files name outside its own, with the name to rename each to (EUDIPLO_<TENANT>__…, which needs no grant), and the grants (per tenant vault entries, instance entries for the global kms.json) the files of a configuration folder need beyond its secret-policy.json. Exits with 1 while a variable is left to rename or the backend would still refuse a reference with the suggested policy",
        )
        .option(
            "--write",
            "merge the suggested grants into secret-policy.json of the folder (created if missing); existing entries are never removed, and no tenant file is changed",
        )
        .addOption(
            new Option("--format <text|json>", "output format")
                .choices(["text", "json"])
                .default("text"),
        )
        .action(async (folder: string, options) => {
            setExitCode(await runSecretPolicySuggest(folder, options, context));
        });
    secretPolicy.action(function showSecretPolicyHelp() {
        this.outputHelp();
    });
    return secretPolicy;
}
