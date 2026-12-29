import { readStringFlag } from "../../options.js";
import { drivers } from "../../services/deployment-drivers.js";
import {
    type DoctorOptions,
    formatChecks,
    formatSummary,
    hasFailedChecks,
    runDoctor,
    summarizeChecks,
} from "../../services/diagnostics.js";
import { resolveInstance } from "../../services/instance-selection.js";
import type {
    CliConfig,
    CommandContext,
    DoctorCheck,
    DoctorContext,
    DriverCheck,
    ParsedArgs,
} from "../../types.js";

export async function runDoctorCommand(
    config: CliConfig,
    parsed: ParsedArgs,
    context: CommandContext,
    options: DoctorOptions = {},
): Promise<number> {
    const strict = parsed.flags.strict === true;
    const json = readStringFlag(parsed.flags, "format") === "json";
    const instances =
        parsed.flags.all === true
            ? Object.keys(config.instances)
            : [resolveInstance(config, parsed)[0]];

    if (instances.length === 0) {
        throw new Error("No instances are configured.");
    }

    const quiet = { write: () => true };
    const diagnosticContext: DoctorContext = json
        ? { ...context, stdout: quiet, stderr: quiet, redactDetails: true }
        : context;
    const reports = [];
    let failed = false;
    for (const [index, instanceName] of instances.entries()) {
        const instance = config.instances[instanceName];
        if (!json && index > 0) {
            context.stdout.write("\n");
        }
        const checks = await runDiagnostics(
            instance,
            diagnosticContext,
            options,
        ).catch((error) => {
            if (json) {
                throw new Error(
                    `Could not run diagnostics for ${instanceName}.`,
                );
            }
            throw error;
        });
        const summary = summarizeChecks(checks);
        failed = hasFailedChecks(checks, strict) || failed;
        if (json) {
            reports.push({
                name: instanceName,
                target: instance.target,
                checks: checks.map(({ name, status, message }) => ({
                    name,
                    status,
                    message,
                })),
                summary,
            });
            continue;
        }
        context.stdout.write(
            `Doctor for ${instanceName} (${instance.target})\n`,
        );
        context.stdout.write(`${formatChecks(checks)}\n`);
        context.stdout.write(`${formatSummary(summary)}\n`);
    }

    if (json) {
        const report = { instances: reports, failed };
        context.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    }
    return failed ? 1 : 0;
}

async function runDiagnostics(
    instance: CliConfig["instances"][string],
    context: DoctorContext,
    options: DoctorOptions,
): Promise<DoctorCheck[]> {
    const driver = drivers[instance.target];
    const checks = await driver.diagnostics(instance, context);
    return runDoctor(
        instance,
        context,
        context.redactDetails ? checks.map(driverReportCheck) : checks,
        options,
    );
}

// Driver messages can quote arbitrary tool output (even on success), paths
// and environment values. Only pass through messages built by the CLI.
function driverReportCheck({
    name,
    status,
    message,
    reportMessage,
}: DriverCheck): DoctorCheck {
    const safe =
        (name === "container runtime" && status === "warn") ||
        (name === "service containers" &&
            (status === "pass" || status === "skip")) ||
        (name === "kubectl" && status === "fail") ||
        (name === "service endpoints" && status === "pass");
    return {
        name,
        status,
        message: reportMessage ?? (safe ? message : "Driver details omitted."),
    };
}
