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
            "Print what makes the secrets of a configuration folder's tenants their own, which need no grant: the variables to rename to EUDIPLO_<TENANT>__…, the Vault secrets to move below <mount>/eudiplo/<tenant>/ (for a key chain's private key: EUDIPLO_<TENANT>__KEY_… and <mount>/eudiplo/<tenant>/keys/), and what the backend would still refuse (malformed references, Vault references without a mount in SECRET_VAULT_MOUNTS of this environment, references a bound grant of secret-policy.json keeps to other fields or origins, defaults in secret fields, tenant folders that share a prefix, other fields that name the tenant's keys). Writes nothing; exits with 1 while anything is left",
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
