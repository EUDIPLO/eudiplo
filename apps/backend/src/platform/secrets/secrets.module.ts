import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Logger, Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
    CONFIG_TEMPLATE_POLICY,
    type ConfigTemplatePolicy,
} from "../config/config-template-policy.js";
import {
    builtInTenantVariables,
    CLOUD_CREDENTIAL_VARIABLES,
    declaredScopes,
} from "../config/config-variable-scope.js";
import { EnvSecretSource } from "./adapters/env-secret-source.js";
import { readSecretPolicyFile } from "./adapters/secret-policy-file.js";
import {
    SECRET_REFERENCES,
    SecretReferences,
} from "./application/secret-references.js";
import {
    DEFAULT_SECRET_RESOLVER_OPTIONS,
    SecretResolver,
} from "./application/secret-resolver.js";
import { SecretPolicyError } from "./domain/secret-errors.js";

/** What the operator's secret policy file sets. */
export interface SecretSettings {
    references: SecretReferences;
    templates: ConfigTemplatePolicy;
}

const SECRET_SETTINGS = Symbol("SECRET_SETTINGS");

/** Name of the secret policy file in CONFIG_FOLDER. */
const SECRET_POLICY_FILE_NAME = "secret-policy.json";

/**
 * The operator's secret policy file: secret references in secret fields,
 * read under its grants, and what `${VAR}` placeholders of tenant folders
 * may name besides the built-in variables. The file is
 * `<CONFIG_FOLDER>/secret-policy.json`, next to the global `kms.json`, and
 * it is optional. Without it no reference is read, every value is a
 * literal, and the files of tenant folders may name only the built-in
 * variables (builtInTenantVariables). A file that exists but cannot be read,
 * or is invalid, stops the startup.
 */
export function loadSecretSettings(
    config: Pick<ConfigService, "get">,
    env: Readonly<Record<string, string | undefined>> = process.env,
    readFile: (path: string) => string = (path) => readFileSync(path, "utf8"),
): SecretSettings {
    const none = { references: new SecretReferences(), templates: {} };
    const configFolder = config.get<string>("CONFIG_FOLDER");
    if (!configFolder) return none;
    const path = join(resolve(configFolder), SECRET_POLICY_FILE_NAME);
    let text: string;
    try {
        text = readFile(path);
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") return none;
        throw new SecretPolicyError([
            `Secret policy file ${path} cannot be read: ${code ?? (error as Error).message}`,
        ]);
    }
    let read: ReturnType<typeof readSecretPolicyFile>;
    try {
        read = readSecretPolicyFile({
            text,
            env,
            envSource: (variables) =>
                new EnvSecretSource(
                    variables,
                    declaredScopes(),
                    CLOUD_CREDENTIAL_VARIABLES,
                ),
        });
    } catch (error) {
        // Name the file: the operator may not know that one was read.
        if (error instanceof SecretPolicyError)
            throw new SecretPolicyError(
                error.issues.map((issue) => `${path}: ${issue}`),
            );
        throw error;
    }
    const { policy, templates } = read;
    const logger = new Logger("SecretReferences");
    logger.log(`Secret references are read under the policy in ${path}`);
    if (templates.tenant)
        logger.log(
            `Placeholders in tenant folders may name, besides ${builtInTenantVariables().join(", ")}: ${templates.tenant.join(", ") || "(none)"}`,
        );
    const references = new SecretReferences(
        new SecretResolver(policy, {
            ...DEFAULT_SECRET_RESOLVER_OPTIONS,
            onStale: (reference, cause) => {
                const reason =
                    cause instanceof Error ? ` (${cause.message})` : "";
                logger.warn(
                    `${reference}: its source failed, the last value is used${reason}`,
                );
            },
        }),
    );
    return { references, templates };
}

@Module({
    providers: [
        {
            provide: SECRET_SETTINGS,
            inject: [ConfigService],
            useFactory: (config: ConfigService) => loadSecretSettings(config),
        },
        {
            provide: SECRET_REFERENCES,
            inject: [SECRET_SETTINGS],
            useFactory: (settings: SecretSettings) => settings.references,
        },
        {
            provide: CONFIG_TEMPLATE_POLICY,
            inject: [SECRET_SETTINGS],
            useFactory: (settings: SecretSettings) => settings.templates,
        },
    ],
    exports: [SECRET_REFERENCES, CONFIG_TEMPLATE_POLICY],
})
export class SecretsModule {}
