import { Command } from "commander";
import type { CommandContext } from "../../types.js";
import { loadCliState, parsedArgs, type SetExitCode } from "../shared.js";
import { runStatusListsReconcile } from "./action.js";

export function createStatusListsCommand(
    context: CommandContext,
    setExitCode: SetExitCode,
): Command {
    const statusLists = new Command("status-lists").description(
        "Manage the tenant's status lists",
    );
    statusLists.addCommand(
        new Command("reconcile")
            .description(
                "Re-apply revocations and suspensions from the event register to the status lists, for example after a database restore",
            )
            .option("--instance <name>", "select a configured instance")
            .option("--token <token>", "management API access token")
            .option("--dry-run", "only report what would be re-applied")
            .option(
                "--register-export <path>",
                "event register export taken before the restore; reports a register that no longer holds its head",
            )
            .option(
                "--apply-export",
                "also re-apply the status changes in --register-export, for a register restored from the same backup",
            )
            .action(async (options) => {
                const { config } = await loadCliState(context);
                setExitCode(
                    await runStatusListsReconcile(
                        config,
                        parsedArgs("status-lists", "reconcile", [], options),
                        context,
                    ),
                );
            }),
    );
    return statusLists;
}
