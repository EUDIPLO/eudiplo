import { redactUrl } from "../../../services/url.js";
import type { CliConfig } from "../../../types.js";
import type { TenantValidationResult, ValidationIssue } from "./types.js";

const issueJson = (result: TenantValidationResult) =>
    result.errors.map((error) => ({
        file: error.file,
        path: error.path,
        message: error.message,
    }));

/**
 * The report on the CLI's own config file. `valid` is always true, as in the
 * tenant report of a valid folder: an invalid file fails while it is loaded.
 */
export function buildCliConfigJsonReport(
    configPath: string,
    config: CliConfig,
) {
    return {
        valid: true,
        configPath,
        defaultInstance: config.defaultInstance ?? null,
        instances: Object.entries(config.instances).map(([name, instance]) => ({
            name,
            target: instance.target,
            url: redactUrl(instance.url),
        })),
    };
}

export function buildJsonReport(all: TenantValidationResult[]) {
    const results = all.filter((result) => !result.instance);
    const instance = all.find((result) => result.instance);
    return {
        valid: all.every((result) => result.valid),
        tenants: results.map((result) => ({
            id: result.id,
            valid: result.valid,
            files: result.files,
            errors: issueJson(result),
            warnings: result.warnings.map((warning) => ({
                file: warning.file,
                message: warning.message,
            })),
        })),
        // The global kms.json, whose secret references are checked as the instance's.
        ...(instance
            ? {
                  instance: {
                      valid: instance.valid,
                      errors: issueJson(instance),
                      warnings: instance.warnings.map((warning) => ({
                          file: warning.file,
                          message: warning.message,
                      })),
                  },
              }
            : {}),
        summary: {
            tenants: results.length,
            files: results.reduce((sum, result) => sum + result.files, 0),
            // With the global kms.json, as `valid` and the text report.
            errors: all.reduce((sum, result) => sum + result.errors.length, 0),
        },
    };
}

export function formatTextReport(
    scope: "tenant" | "tenants",
    rootPath: string,
    results: TenantValidationResult[],
): string {
    const header: string =
        scope === "tenants"
            ? `Validating tenant configuration root: ${rootPath}`
            : `Validating tenant configuration: ${rootPath}`;

    const lines = [
        header,
        "",
        ...results.flatMap(formatTenantBlock),
        formatSummaryLine(results),
    ];

    return `${lines.join("\n")}\n`;
}

function formatTenantBlock(result: TenantValidationResult): string[] {
    const name = result.instance ? "instance (global kms.json)" : result.id;
    const lines = [`${result.valid ? "PASS" : "FAIL"} ${name}`];

    if (result.valid) {
        for (const [resourceType, count] of Object.entries(
            result.resourceCounts,
        )) {
            lines.push(`  ${count} ${pluralize(resourceType, count)}`);
        }
    } else {
        lines.push(...formatTenantErrors(result.errors));
    }
    for (const warning of result.warnings) {
        lines.push(`  warning ${warning.file}: ${warning.message}`);
    }

    lines.push("");
    return lines;
}

function formatTenantErrors(errors: ValidationIssue[]): string[] {
    const lines: string[] = [];
    for (const [file, issues] of groupErrorsByFile(errors)) {
        lines.push(`  ${file}`);
        for (const issue of issues) {
            lines.push(`    ${formatIssueMessage(issue)}`);
        }
    }
    return lines;
}

function formatIssueMessage(issue: ValidationIssue): string {
    return issue.path ? `${issue.path}: ${issue.message}` : issue.message;
}

function formatSummaryLine(all: TenantValidationResult[]): string {
    const results = all.filter((result) => !result.instance);
    const instance = all.find((result) => result.instance);
    const totalFiles = results.reduce((sum, result) => sum + result.files, 0);
    const tenantErrors = results.reduce(
        (sum, result) => sum + result.errors.length,
        0,
    );
    const totalErrors = tenantErrors + (instance?.errors.length ?? 0);

    if (totalErrors === 0) {
        return `Validated ${results.length} tenant(s) and ${totalFiles} configuration file(s).\nNo errors found.`;
    }

    const failedTenants = results.filter((result) => !result.valid).length;
    const where = [
        ...(failedTenants > 0 ? [`${failedTenants} tenant(s)`] : []),
        ...(instance && !instance.valid ? ["the global kms.json"] : []),
    ].join(" and ");
    return `Validation failed: ${totalErrors} error(s) in ${where}.`;
}

function groupErrorsByFile(
    errors: ValidationIssue[],
): Array<[string, ValidationIssue[]]> {
    const grouped = new Map<string, ValidationIssue[]>();
    for (const error of errors) {
        const existing = grouped.get(error.file);
        if (existing) {
            existing.push(error);
            continue;
        }
        grouped.set(error.file, [error]);
    }
    return Array.from(grouped.entries());
}

function pluralize(label: string, count: number): string {
    return count === 1 ? label : `${label}s`;
}
