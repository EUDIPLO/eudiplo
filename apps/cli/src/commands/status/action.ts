import { readStringFlag } from "../../options.js";
import { checkHealthEndpoint } from "../../services/diagnostics.js";
import { resolveInstance } from "../../services/instance-selection.js";
import { instanceSummary } from "../../services/instance-summary.js";
import type { CliConfig, CommandContext, ParsedArgs } from "../../types.js";

export async function runStatusCommand(
    config: CliConfig,
    parsed: ParsedArgs,
    context: CommandContext,
): Promise<number> {
    const [name, instance] = resolveInstance(config, parsed);
    const { status, message } = await checkHealthEndpoint(instance, context);
    const report = {
        ...instanceSummary(name, instance),
        health: { status, message },
    };
    if (readStringFlag(parsed.flags, "format") === "json") {
        context.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
        context.stdout.write(
            `${name} (${report.target}) ${report.url}\n${status.toUpperCase()} ${message}\n`,
        );
    }
    return status === "fail" ? 1 : 0;
}
