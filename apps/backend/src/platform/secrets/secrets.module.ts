import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Logger, Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
    CLOUD_CREDENTIAL_VARIABLES,
    declaredScopes,
} from "../config/config-variable-scope.js";
import { EnvSecretSource } from "./adapters/env-secret-source.js";
import { readSecretPolicyFile } from "./adapters/secret-policy-file.js";
import { SecretPolicy } from "./application/secret-policy.js";
import {
    SECRET_REFERENCES,
    SecretReferences,
} from "./application/secret-references.js";
import {
    DEFAULT_SECRET_RESOLVER_OPTIONS,
    SecretResolver,
} from "./application/secret-resolver.js";
import {
    TENANT_VARIABLE_NAMESPACES,
    TenantVariableNamespaceRegistry,
} from "./application/tenant-variable-namespaces.js";
import { SecretPolicyError } from "./domain/secret-errors.js";
import type { SecretSource } from "./ports/secret-source.js";

/** Name of the secret policy file in CONFIG_FOLDER. */
const SECRET_POLICY_FILE_NAME = "secret-policy.json";

/**
 * Secret references in secret fields, read under the operator's secret
 * policy. Every tenant may name the variables of its own prefix,
 * `EUDIPLO_<TENANT>__` (namespaces), with or without a policy file. The file
 * `<CONFIG_FOLDER>/secret-policy.json`, next to the global `kms.json`, adds
 * what a name cannot say: the Vault source, Vault paths per tenant, bound
 * operator secrets and the instance's grants. A file that exists but cannot
 * be read, or is invalid, stops the startup.
 */
export function loadSecretReferences(
    config: Pick<ConfigService, "get">,
    namespaces: TenantVariableNamespaceRegistry = new TenantVariableNamespaceRegistry(),
    env: Readonly<Record<string, string | undefined>> = process.env,
    readFile: (path: string) => string = (path) => readFileSync(path, "utf8"),
): SecretReferences {
    const logger = new Logger("SecretReferences");
    const envSource = (variables: typeof env) =>
        new EnvSecretSource(
            variables,
            declaredScopes(),
            CLOUD_CREDENTIAL_VARIABLES,
        );
    const configFolder = config.get<string>("CONFIG_FOLDER");
    const path = configFolder
        ? join(resolve(configFolder), SECRET_POLICY_FILE_NAME)
        : undefined;
    let text: string | undefined;
    if (path) {
        try {
            text = readFile(path);
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code !== "ENOENT")
                throw new SecretPolicyError([
                    `Secret policy file ${path} cannot be read: ${code ?? (error as Error).message}`,
                ]);
        }
    }
    let policy: SecretPolicy<SecretSource>;
    if (text === undefined) {
        policy = SecretPolicy.empty<SecretSource>([envSource(env)], namespaces);
    } else {
        try {
            policy = readSecretPolicyFile({
                text,
                env,
                envSource,
                namespaces,
            }).policy;
        } catch (error) {
            // Name the file: the operator may not know that one was read.
            if (error instanceof SecretPolicyError)
                throw new SecretPolicyError(
                    error.issues.map((issue) => `${path}: ${issue}`),
                );
            throw error;
        }
        logger.log(`Secret references are read under the policy in ${path}`);
    }
    return new SecretReferences(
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
}

@Module({
    providers: [
        {
            provide: TENANT_VARIABLE_NAMESPACES,
            useFactory: () => new TenantVariableNamespaceRegistry(),
        },
        {
            provide: SECRET_REFERENCES,
            inject: [ConfigService, TENANT_VARIABLE_NAMESPACES],
            useFactory: (
                config: ConfigService,
                namespaces: TenantVariableNamespaceRegistry,
            ) => loadSecretReferences(config, namespaces),
        },
    ],
    exports: [SECRET_REFERENCES, TENANT_VARIABLE_NAMESPACES],
})
export class SecretsModule {}
