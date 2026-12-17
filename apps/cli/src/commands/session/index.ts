import { Command } from "commander";
import type { CommandContext } from "../../types.js";
import { loadCliState, parsedArgs, type SetExitCode } from "../shared.js";
import {
    runSessionCancel,
    runSessionDelete,
    runSessionList,
    runSessionLogs,
    runSessionRevoke,
    runSessionShow,
    runSessionWatch,
} from "./action.js";

type Run = (
    ...args: Parameters<typeof runSessionShow>
) => ReturnType<typeof runSessionShow>;

/** Options every session command takes. */
function withApiOptions(command: Command): Command {
    return command
        .option("--instance <name>", "select a configured instance")
        .option(
            "--token <token>",
            "management API access token; it selects the tenant",
        )
        .option("--json", "print JSON, with sensitive fields redacted")
        .option(
            "--raw",
            "print the API response as JSON without redaction; it can contain personal data and secrets",
        );
}

export function createSessionCommand(
    context: CommandContext,
    setExitCode: SetExitCode,
): Command {
    const session = new Command("session")
        .alias("sessions")
        .description(
            "Inspect, follow, cancel, revoke and delete the tenant's sessions",
        );

    const run =
        (subject: string, action: Run) =>
        async (...args: unknown[]) => {
            const command = args.at(-1) as Command;
            const positionals = args
                .slice(0, -2)
                .filter((value): value is string => typeof value === "string");
            const { config } = await loadCliState(context);
            setExitCode(
                await action(
                    config,
                    parsedArgs("session", subject, positionals, command.opts()),
                    context,
                ),
            );
        };

    session.addCommand(
        withApiOptions(new Command("list"))
            .description("List sessions, most recently updated first")
            .option("--type <type>", "issuance or presentation")
            .option(
                "--status <statuses>",
                "active, fetched, completed, expired, failed or cancelled; several separated by commas",
            )
            .option(
                "--search <term>",
                "a session ID or its beginning, a wallet nonce, a caller reference or a pasted offer or request link",
            )
            .option(
                "--credential-config <id>",
                "only issuance sessions of this credential configuration",
            )
            .option(
                "--presentation-config <id>",
                "only presentation sessions of this presentation configuration",
            )
            .option(
                "--failure-code <code>",
                "only sessions with this failure code",
            )
            .option(
                "--created-from <time>",
                "only sessions created at or after this time (ISO 8601)",
            )
            .option(
                "--created-to <time>",
                "only sessions created at or before this time (ISO 8601)",
            )
            .option("--page <number>", "page to show (default 1)")
            .option(
                "--page-size <number>",
                "sessions per page, up to 100 (default 25)",
            )
            .option("--all", "fetch every page")
            .action(run("list", runSessionList)),
    );
    session.addCommand(
        withApiOptions(new Command("show"))
            .description("Show a session's lifecycle and outcome")
            .argument("<id>", "session ID")
            .action(run("show", runSessionShow)),
    );
    session.addCommand(
        withApiOptions(new Command("logs"))
            .description("Show a session's log entries")
            .argument("<id>", "session ID")
            .action(run("logs", runSessionLogs)),
    );
    session.addCommand(
        withApiOptions(new Command("watch"))
            .description(
                "Print status changes until the session completes, fails, expires or is cancelled",
            )
            .argument("<id>", "session ID")
            .option(
                "--poll",
                "poll the session instead of reading the event stream",
            )
            .option(
                "--interval <seconds>",
                "seconds between polls when polling (default 3)",
            )
            .action(async (id: string, _options, command: Command) => {
                const controller = new AbortController();
                const stop = () => controller.abort();
                process.once("SIGINT", stop);
                try {
                    const { config } = await loadCliState(context);
                    setExitCode(
                        await runSessionWatch(
                            config,
                            parsedArgs(
                                "session",
                                "watch",
                                [id],
                                command.opts(),
                            ),
                            context,
                            controller.signal,
                        ),
                    );
                } finally {
                    process.off("SIGINT", stop);
                }
            }),
    );
    session.addCommand(
        withApiOptions(new Command("cancel"))
            .description(
                "Cancel an offer or presentation request a wallet has not used yet; the session is kept",
            )
            .argument("<id>", "session ID")
            .option("--reason <text>", "why, stored in the audit log")
            .option("--yes", "cancel without asking for confirmation")
            .action(run("cancel", runSessionCancel)),
    );
    session.addCommand(
        withApiOptions(new Command("revoke"))
            .description(
                "Revoke the credentials issued in a session through their status lists; final",
            )
            .argument("<id>", "session ID")
            .option(
                "--credential-config <id>",
                "only the credentials of this credential configuration",
            )
            .option(
                "--reason <code>",
                "status change reason code, such as fraud",
            )
            .option(
                "--comment <text>",
                "free text stored with the change; no personal data",
            )
            .option("--yes", "revoke without asking for confirmation")
            .action(run("revoke", runSessionRevoke)),
    );
    session.addCommand(
        withApiOptions(new Command("delete"))
            .description(
                "Delete a session and its log entries; does not revoke its credentials",
            )
            .argument("<id>", "session ID")
            .option("--yes", "delete without asking for confirmation")
            .action(run("delete", runSessionDelete)),
    );
    return session;
}
