import { Command, Option } from "commander";
import type { CommandContext } from "../../types.js";
import type { SetExitCode } from "../shared.js";
import { versionStatus } from "./action.js";

export { versionText } from "./action.js";

export function createVersionCommand(
    context: CommandContext,
    setExitCode: SetExitCode,
): Command {
    return new Command("version")
        .description("Print the installed version and check for updates")
        .addOption(
            new Option("--format <text|json>", "output format")
                .choices(["text", "json"])
                .default("text"),
        )
        .action(async ({ format }: { format: "text" | "json" }) => {
            context.stdout.write(`${await versionStatus(context, format)}\n`);
            setExitCode(0);
        });
}
