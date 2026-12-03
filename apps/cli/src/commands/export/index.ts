import { Command } from "commander";
import type { CommandContext } from "../../types.js";
import { loadCliState, parsedArgs, type SetExitCode } from "../shared.js";
import { runExportAll, runExportVerify } from "./action.js";

export function createExportCommand(
    context: CommandContext,
    setExitCode: SetExitCode,
): Command {
    const command = new Command("export")
        .description(
            "Export the tenant's data as one archive with a manifest, and verify such an archive",
        )
        .option(
            "--all",
            "export every part of the variant: configuration, sessions, evidence, status lists, certificates, the event register, the audit log and more for full; legal holds, the event register and the audit log for audit",
        )
        .option("--instance <name>", "select a configured instance")
        .option("--token <token>", "management API access token")
        .option(
            "--variant <variant>",
            "full (needs tenant:admin) or audit (legal holds, event register and audit log; audit:read is enough); default by the token's roles",
        )
        .option("--output <path>", "file to write (default eudiplo-export.zip)")
        .action(async (options) => {
            const { config } = await loadCliState(context);
            setExitCode(
                await runExportAll(
                    config,
                    parsedArgs("export", undefined, [], options),
                    context,
                ),
            );
        });
    command.addCommand(
        new Command("verify")
            .description(
                "Verify an export offline: each part against the manifest's size, SHA-256 digest and count, and the event register's hash chain",
            )
            .argument("<file>", "ZIP archive written by eudiplo export --all")
            .option(
                "--manifest-sha256 <hex>",
                "SHA-256 of manifest.json kept apart from the archive, such as the one export --all printed",
            )
            .action(async (file: string, options) => {
                setExitCode(
                    await runExportVerify(
                        parsedArgs("export", "verify", [file], options),
                        context,
                    ),
                );
            }),
    );
    return command;
}
