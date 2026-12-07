import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Logger, Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { declaredScopes } from "../config/config-variable-scope.js";
import { EnvSecretSource } from "./adapters/env-secret-source.js";
import { readSecretPolicyFile } from "./adapters/secret-policy-file.js";
import { vaultSourceFromEnv } from "./adapters/vault-settings.js";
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

/** The settings of the Vault source (secrets-validation.schema.ts). */
const VAULT_SETTINGS = [
    "SECRET_VAULT_ADDRESS",
    "SECRET_VAULT_MOUNTS",
    "SECRET_VAULT_AUTH",
    "SECRET_VAULT_APPROLE_MOUNT",
    "SECRET_VAULT_NAMESPACE",
    "SECRET_VAULT_ALLOW_HTTP",
    "SECRET_VAULT_TOKEN",
    "SECRET_VAULT_ROLE_ID",
    "SECRET_VAULT_SECRET_ID",
] as const;

/**
 * The Vault settings as the validated configuration holds them (defaults,
 * booleans), never the raw environment.
 */
function vaultSettings(
    config: Pick<ConfigService, "get">,
): Record<string, string | undefined> {
    return Object.fromEntries(
        VAULT_SETTINGS.map((name) => {
            const value = config.get<unknown>(name);
            return [name, value === undefined ? undefined : String(value)];
        }),
    );
}

/** Name of the secret policy file in CONFIG_FOLDER. */
const SECRET_POLICY_FILE_NAME = "secret-policy.json";

/**
 * Secret references in secret fields. Every tenant may name its own
 * references, the variables of its prefix `EUDIPLO_<TENANT>__` (namespaces)
 * and, with a Vault source (SECRET_VAULT_*), the secrets below
 * `<mount>/eudiplo/<tenant>/`; the instance's global files may name every
 * reference that is no setting of EUDIPLO. The optional file
 * `<CONFIG_FOLDER>/secret-policy.json`, next to the global `kms.json`, adds
 * bound grants of operator secrets. A file that exists but cannot be read,
 * or is invalid (SecretPolicyError), and invalid Vault settings
 * (VaultSettingsError) stop the startup. `env` holds the variables
 * references read; the Vault settings come from `config`.
 */
export function loadSecretReferences(
    config: Pick<ConfigService, "get">,
    namespaces: TenantVariableNamespaceRegistry = new TenantVariableNamespaceRegistry(),
    env: Readonly<Record<string, string | undefined>> = process.env,
    readFile: (path: string) => string = (path) => readFileSync(path, "utf8"),
): SecretReferences {
    const logger = new Logger("SecretReferences");
    const sources: SecretSource[] = [
        new EnvSecretSource(env, declaredScopes()),
    ];
    // Invalid settings throw VaultSettingsError, which stops the startup.
    const vault = vaultSourceFromEnv(vaultSettings(config));
    if (vault) {
        sources.push(vault);
        logger.log("Vault references are read from SECRET_VAULT_ADDRESS");
    }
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
        policy = SecretPolicy.empty<SecretSource>(sources, namespaces);
    } else {
        try {
            policy = readSecretPolicyFile({ text, sources, namespaces });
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
