import type { DoctorCheck, DriverCheck } from "../types.js";

/**
 * A driver check whose message the JSON report may show as it is. Only for
 * messages built from fixed text and counts: tool output, paths, names and
 * configuration values must not be part of it.
 */
export function publicCheck(check: DoctorCheck): DriverCheck {
    return { ...check, reportMessage: check.message };
}

/**
 * The check as the JSON report shows it. A driver message can quote tool
 * output, paths and environment values, so it is left out unless the driver
 * provided a public one.
 */
export function toReportCheck({
    name,
    status,
    reportMessage,
}: DriverCheck): DoctorCheck {
    return {
        name,
        status,
        message: reportMessage ?? "Driver details omitted.",
    };
}
