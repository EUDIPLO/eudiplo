import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import type { TenantVariableNamespaces } from "@eudiplo/config-format/secret-policy.js";
import { TenantVariableNamespaceRegistry } from "@eudiplo/config-format/tenant-placeholders.js";
import { readStringFlag } from "../../../options.js";
import { redactUrl } from "../../../services/url.js";
import type { CliConfig, CommandContext, ParsedArgs } from "../../../types.js";
import { buildJsonReport, formatTextReport } from "./report.js";
import { loadTenantConfigSchemas } from "./schemas.js";
import { type CliSecretPolicy, readSecretPolicy } from "./secret-policy.js";
import {
    validateInstanceKms,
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

    if (readStringFlag(parsed.flags, "format") === "json") {
        const report = {
            configPath,
            defaultInstance: config.defaultInstance ?? null,
            instances: Object.entries(config.instances).map(
                ([name, instance]) => ({
                    name,
                    target: instance.target,
                    url: redactUrl(instance.url),
                }),
            ),
        };
        context.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
        return 0;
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
    // The tenant folders checked: two whose IDs map to one prefix get none,
    // also for their secret references, as on the backend.
    const namespaces = new TenantVariableNamespaceRegistry().load(
        scope === "tenants"
            ? (await readdir(rootPath, { withFileTypes: true }).catch(() => []))
                  .filter((entry) => entry.isDirectory())
                  .map((entry) => entry.name)
            : [basename(rootPath)],
    );
    const policyArg = readStringFlag(parsed.flags, "secret-policy");
    // --no-secret-policy matches a backend without secret-policy.json in its
    // CONFIG_FOLDER; no flag reads secret-policy.json of the configuration
    // folder if it exists, as the backend does.
    const policy =
        parsed.flags["no-secret-policy"] === true
            ? undefined
            : policyArg
              ? await readPolicyFile(
                    isAbsolute(policyArg)
                        ? policyArg
                        : join(context.cwd, policyArg),
                    namespaces,
                    context.env,
                )
              : await readPolicyFile(
                    join(
                        scope === "tenants" ? rootPath : dirname(rootPath),
                        "secret-policy.json",
                    ),
                    namespaces,
                    context.env,
                    context,
                );
    // Without a policy file each tenant may still name the variables of its
    // own prefix, EUDIPLO_<TENANT>__, as the backend allows them.
    const options = {
        // As the backend loads the folder from CONFIG_FOLDER.
        folderVariablePolicy: true,
        secretPolicy: (
            policy ?? readSecretPolicy("{}", namespaces, context.env)
        ).policy,
    };
    const schemas = await loadTenantConfigSchemas();
    const results =
        scope === "tenant"
            ? [
                  await validateTenantDirectory(
                      rootPath,
                      basename(rootPath),
                      schemas,
                      context.env,
                      options,
                  ),
              ]
            : await validateTenantsRoot(
                  rootPath,
                  schemas,
                  context.env,
                  options,
              );
    // The backend reads the global kms.json with or without a policy file.
    const instance =
        scope === "tenants"
            ? await validateInstanceKms(
                  rootPath,
                  context.env,
                  options.secretPolicy,
              )
            : undefined;
    if (instance) results.push(instance);

    context.stdout.write(
        format === "json"
            ? `${JSON.stringify(buildJsonReport(results), null, 2)}\n`
            : formatTextReport(scope, rootPath, results),
    );
    return results.some((result) => !result.valid) ? 1 : 0;
}

/**
 * The secret policy file at `path`, read as the backend reads it. With
 * `context`, the file is the default one: a missing file gives undefined,
 * and the command says which file it used, because the check then depends
 * on a file in the checked tree.
 */
async function readPolicyFile(
    path: string,
    namespaces: TenantVariableNamespaces,
    env: NodeJS.ProcessEnv,
): Promise<CliSecretPolicy>;
async function readPolicyFile(
    path: string,
    namespaces: TenantVariableNamespaces,
    env: NodeJS.ProcessEnv,
    defaultFor: CommandContext,
): Promise<CliSecretPolicy | undefined>;
async function readPolicyFile(
    path: string,
    namespaces: TenantVariableNamespaces,
    env: NodeJS.ProcessEnv,
    defaultFor?: CommandContext,
): Promise<CliSecretPolicy | undefined> {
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
        `Checking placeholders and secret references against the secret policy ${path} (pass --secret-policy to use another file, or --no-secret-policy to check without one)\n`,
    );
    try {
        return readSecretPolicy(text, namespaces, env);
    } catch (error) {
        throw new Error(`${label} ${path}: ${(error as Error).message}`);
    }
}
