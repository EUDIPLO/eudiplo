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
            "Print the grants (per tenant env and vault entries, instance entries for the global kms.json) and templates.tenant entries the files of a configuration folder need beyond its secret-policy.json. A ${VAR} placeholder in a secret field is suggested as a secret reference ${env:VAR} with its grant, not as a templates.tenant entry. Exits with 1 when the backend would still refuse a reference with the suggested policy",
        )
        .option(
            "--write",
            "merge the suggestions into secret-policy.json of the folder (created if missing); existing entries are never removed",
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
