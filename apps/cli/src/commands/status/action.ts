import { readStringFlag } from "../../options.js";
import { checkHealthEndpoint } from "../../services/diagnostics.js";
import { resolveInstance } from "../../services/instance-selection.js";
import { redactUrl } from "../../services/url.js";
import type { CliConfig, CommandContext, ParsedArgs } from "../../types.js";

export async function runStatusCommand(
    config: CliConfig,
    parsed: ParsedArgs,
    context: CommandContext,
): Promise<number> {
    const [name, instance] = resolveInstance(config, parsed);
    const { status, message } = await checkHealthEndpoint(instance, context);
    // name, target and url as in the `config validate --format json` report.
    const report = {
        name,
        target: instance.target,
        url: redactUrl(instance.url),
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
