import { Command } from "commander";
import type { CommandContext } from "../../types.js";
import { loadCliState, parsedArgs, type SetExitCode } from "../shared.js";
import { runEventsExport, runEventsVerify } from "./action.js";

export function createEventsCommand(
    context: CommandContext,
    setExitCode: SetExitCode,
): Command {
    const events = new Command("events").description(
        "Export and verify the tenant's event register",
    );
    events.addCommand(
        new Command("export")
            .description(
                "Export the event register as JSON Lines and verify the download",
            )
            .option("--instance <name>", "select a configured instance")
            .option("--token <token>", "management API access token")
            .option(
                "--from <time>",
                "only events recorded at or after this time (ISO 8601 with offset)",
            )
            .option(
                "--to <time>",
                "only events recorded at or before this time (ISO 8601 with offset)",
            )
            .option(
                "--output <path>",
                "file to write (default eudiplo-events.jsonl)",
            )
            .action(async (options) => {
                const { config } = await loadCliState(context);
                setExitCode(
                    await runEventsExport(
                        config,
                        parsedArgs("events", "export", [], options),
                        context,
                    ),
                );
            }),
    );
    events.addCommand(
        new Command("verify")
            .description(
                "Verify an event register export offline: hash chain, sequence and manifest",
            )
            .argument("<file>", "JSON Lines export of the event register")
            .option(
                "--prev-hash <hash>",
                "hash the first event must link to, such as the headHash of the previous export",
            )
            .option(
                "--checkpoints <path>",
                "signed checkpoint, or folder with the .jwt checkpoints of the tenant, to compare the events with",
            )
            .option(
                "--checkpoint-key <thumbprint>",
                "thumbprint (kid) of a key trusted to sign checkpoints; repeat for several, required with --checkpoints",
                // Joined: ParsedArgs holds strings, a thumbprint has no comma.
                (value: string, previous?: string) =>
                    previous ? `${previous},${value}` : value,
            )
            .action(async (file: string, options) => {
                setExitCode(
                    await runEventsVerify(
                        parsedArgs("events", "verify", [file], options),
                        context,
                    ),
                );
            }),
    );
    return events;
}
