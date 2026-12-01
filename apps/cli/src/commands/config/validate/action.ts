import { readFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { readStringFlag } from "../../../options.js";
import { redactUrl } from "../../../services/url.js";
import type { CliConfig, CommandContext, ParsedArgs } from "../../../types.js";
import { buildJsonReport, formatTextReport } from "./report.js";
import { loadTenantConfigSchemas } from "./schemas.js";
import {
    readTenantTemplates,
    validateTenantDirectory,
    validateTenantsRoot,
} from "./validator.js";

export async function runValidate(
    configPath: string,
    config: CliConfig,
    parsed: ParsedArgs,
    context: CommandContext,
): Promise<number> {
    const tenantTarget = parsed.positionals[0];
    if (tenantTarget === "tenant" || tenantTarget === "tenants") {
        return validateTenantConfig(tenantTarget, parsed, context);
    }
    if (tenantTarget) {
        throw new Error("Usage: eudiplo config validate");
    }

    const instanceNames = Object.keys(config.instances);
    context.stdout.write(`Config is valid: ${configPath}\n`);
    context.stdout.write(`Instances: ${instanceNames.length}\n`);
    if (config.defaultInstance) {
        context.stdout.write(`Default instance: ${config.defaultInstance}\n`);
    }
    for (const name of instanceNames) {
        const instance = config.instances[name];
        context.stdout.write(
            `- ${name}: ${instance.target} ${redactUrl(instance.url)}\n`,
        );
    }
    return 0;
}

export async function validateTenantConfig(
    scope: "tenant" | "tenants",
    parsed: ParsedArgs,
    context: CommandContext,
): Promise<number> {
    const pathArg = parsed.positionals[1];
    if (!pathArg) {
        throw new Error(
            `Usage: eudiplo config validate ${scope} <path> [--format text|json] [--secret-policy <file>] [--no-secret-policy]`,
        );
    }

    const format = readStringFlag(parsed.flags, "format") ?? "text";
    if (format !== "text" && format !== "json") {
        throw new Error("Unsupported --format value. Use text or json.");
    }

    const rootPath = isAbsolute(pathArg) ? pathArg : join(context.cwd, pathArg);
    const policyArg = readStringFlag(parsed.flags, "secret-policy");
    // --no-secret-policy matches the backend with an empty SECRET_POLICY_FILE;
    // no flag matches it with SECRET_POLICY_FILE unset, which reads
    // secret-policy.json of the configuration folder if it exists.
    const tenantTemplates =
        parsed.flags["no-secret-policy"] === true
            ? []
            : policyArg
              ? await readPolicyTemplates(
                    isAbsolute(policyArg)
                        ? policyArg
                        : join(context.cwd, policyArg),
                )
              : await readPolicyTemplates(
                    join(
                        scope === "tenants" ? rootPath : dirname(rootPath),
                        "secret-policy.json",
                    ),
                    context,
                );
    const schemas = await loadTenantConfigSchemas();
    const results =
        scope === "tenant"
            ? [
                  await validateTenantDirectory(
                      rootPath,
                      basename(rootPath),
                      schemas,
                      context.env,
                      // As the backend loads the folder from CONFIG_FOLDER.
                      { folderVariablePolicy: true, tenantTemplates },
                  ),
              ]
            : await validateTenantsRoot(rootPath, schemas, context.env, {
                  folderVariablePolicy: true,
                  tenantTemplates,
              });

    context.stdout.write(
        format === "json"
            ? `${JSON.stringify(buildJsonReport(results), null, 2)}\n`
            : formatTextReport(scope, rootPath, results),
    );
    return results.some((result) => !result.valid) ? 1 : 0;
}

/**
 * `templates.tenant` of the secret policy file at `path`. With `context`,
 * the file is the default one: a missing file gives undefined, and the
 * command says which file it used, because the check then depends on a
 * file in the checked tree.
 */
async function readPolicyTemplates(path: string): Promise<string[]>;
async function readPolicyTemplates(
    path: string,
    defaultFor: CommandContext,
): Promise<string[] | undefined>;
async function readPolicyTemplates(
    path: string,
    defaultFor?: CommandContext,
): Promise<string[] | undefined> {
    const label = defaultFor ? "Secret policy file" : "--secret-policy";
    let text: string;
    try {
        text = await readFile(path, "utf8");
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (defaultFor && code === "ENOENT") return undefined;
        throw new Error(
            `${label} ${path} cannot be read: ${code ?? (error as Error).message}`,
        );
    }
    defaultFor?.stderr.write(
        `Checking placeholders against the secret policy ${path} (pass --secret-policy to use another file, or --no-secret-policy to check without one)\n`,
    );
    try {
        return readTenantTemplates(text);
    } catch (error) {
        throw new Error(`${label} ${path}: ${(error as Error).message}`);
    }
}
