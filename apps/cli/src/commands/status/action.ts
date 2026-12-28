import { readStringFlag } from "../../options.js";
import { runDoctor } from "../../services/diagnostics.js";
import { resolveInstance } from "../../services/instance-selection.js";
import { redactUrl } from "../../services/url.js";
import type {
    CliConfig,
    CommandContext,
    DoctorCheck,
    InstanceConfig,
    ParsedArgs,
} from "../../types.js";

export async function runStatusCommand(
    config: CliConfig,
    parsed: ParsedArgs,
    context: CommandContext,
): Promise<number> {
    const [name, instance] = resolveInstance(config, parsed);
    const checks = await runDoctor(instance, context, []);
    const report = buildStatusReport(name, instance, checks);
    if (readStringFlag(parsed.flags, "format") === "json") {
        context.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
        const { target, url, health } = report;
        context.stdout.write(`${name} (${target}) ${url}\n`);
        if (health) {
            context.stdout.write(
                `${health.status.toUpperCase()} ${health.message}\n`,
            );
        }
    }
    return report.health?.status === "fail" ? 1 : 0;
}

function buildStatusReport(
    name: string,
    instance: InstanceConfig,
    checks: DoctorCheck[],
) {
    const health = checks.find((check) => check.name === "health endpoint");
    return {
        instance: name,
        target: instance.target,
        url: redactUrl(instance.url),
        health: health
            ? { status: health.status, message: health.message }
            : null,
    };
}
