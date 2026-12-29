import { Command, Option } from "commander";
import type { CommandContext } from "../../types.js";
import { loadCliState, parsedArgs, type SetExitCode } from "../shared.js";
import { runDoctorCommand } from "./action.js";

export function createDoctorCommand(
    context: CommandContext,
    setExitCode: SetExitCode,
): Command {
    return new Command("doctor")
        .description("Run deployment diagnostics")
        .option("--instance <name>", "select a configured instance")
        .option("--all", "run the checks for every configured instance")
        .option(
            "--strict",
            "treat warnings as failures (skipped checks never fail)",
        )
        .addOption(
            new Option("--format <text|json>", "output format")
                .choices(["text", "json"])
                .default("text"),
        )
        .action(async (options) => {
            const { config } = await loadCliState(
                context,
                options.format === "json",
            );
            setExitCode(
                await runDoctorCommand(
                    config,
                    parsedArgs("doctor", undefined, [], options),
                    context,
                ),
            );
        });
}
