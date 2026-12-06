import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { atomicWriteFileSync } from "@eudiplo/config-format/config-io.js";
import {
    BadRequestException,
    Inject,
    Injectable,
    NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
    SECRET_REFERENCES,
    SecretReferences,
} from "../../../platform/secrets/application/secret-references.js";
import {
    SecretReferenceInvalidError,
    SecretReferenceRefusedError,
} from "../../../platform/secrets/domain/secret-errors.js";
import {
    type KmsConfig,
    parseRawKmsConfig,
} from "../schemas/kms-config.schema.js";
import { KmsConfigService, mergeConfigs } from "./kms-config.service.js";
import {
    kmsConfigFilePath,
    kmsCredentialReferences,
    parseKmsConfigFile,
} from "./kms-config-file.js";
import {
    assertNoNewKmsInstanceCredentials,
    assertNoNewKmsPlaceholders,
    assertNoNewKmsServerFiles,
    KmsInstanceCredentialsRefusedError,
    KmsPlaceholderRefusedError,
    KmsSecretDestinationChangedError,
    KmsSecretNotStoredError,
    KmsServerFileRefusedError,
    redactKmsConfig,
    restoreKmsSecrets,
} from "./kms-config-secrets.js";
import {
    kmsCredentials,
    kmsCredentialUse,
} from "./kms-credential-references.js";
import { KmsProviderRegistry } from "./kms-provider.registry.js";
import { KMS_TENANT_RESTRICTION_CODES } from "./kms-tenant-restrictions.js";

/** Why a tenant KMS configuration sent through the API is refused. */
export interface RefusedKmsSetting {
    code: "KMS_PLACEHOLDER_REFUSED" | "KMS_SETTING_REFUSED";
    message: string;
}

/**
 * Why a stored tenant `kms.json` is refused, from the BadRequestException
 * that reading or loading it throws; any other error, such as a file that
 * cannot be read, is thrown again.
 */
function refusalOf(error: unknown): string {
    if (error instanceof BadRequestException) return error.message;
    throw error;
}

/** The stored tenant `kms.json` as the API shows it, with why it is not loaded. */
export interface StoredKmsTenantConfigView {
    /** Whether the tenant has a `kms.json`, also one that is not loaded. */
    stored: boolean;
    /** Redacted, placeholders as stored; null without a valid file. */
    tenantConfig: KmsConfig | null;
    /** Why the stored file is not loaded; absent when it loads. */
    refusedReason?: string;
}

@Injectable()
export class KmsTenantConfigService {
    constructor(
        private readonly configService: ConfigService,
        private readonly kmsConfigService: KmsConfigService,
        private readonly kmsProviderRegistry: KmsProviderRegistry,
        @Inject(SECRET_REFERENCES)
        private readonly secrets: SecretReferences = new SecretReferences(),
    ) {}

    /** Whether a credential value is shown: a secret reference, no secret. */
    private readonly shown = (value: string) => this.secrets.isShown(value);

    /**
     * Refuses a credential that is a secret reference this tenant's policy
     * does not let it name, for the address the provider sends it to. The
     * tenant writes both the reference and that address, so a reference
     * outside its own namespace, or bound to another address, is refused, and
     * so is one that reads the source of a secret of the tenant.
     *
     * @throws BadRequestException naming the credential
     */
    private async assertCredentialReferences(
        tenantId: string,
        config: KmsConfig,
    ): Promise<void> {
        const refusal = await this.credentialReferenceRefusal(tenantId, config);
        if (refusal) throw new BadRequestException(refusal);
    }

    /** Why a credential reference of `config` is refused, or undefined. */
    private async credentialReferenceRefusal(
        tenantId: string,
        config: KmsConfig,
    ): Promise<string | undefined> {
        for (const [index, provider] of config.providers.entries()) {
            for (const credential of kmsCredentials(provider)) {
                try {
                    await this.secrets.assertAllowed(
                        credential.value,
                        kmsCredentialUse(
                            { type: "tenant", tenantId },
                            provider,
                            credential.path,
                        ),
                    );
                } catch (error) {
                    if (
                        error instanceof SecretReferenceRefusedError ||
                        error instanceof SecretReferenceInvalidError
                    )
                        return `providers[${index}] ('${provider.id}').${credential.path.join(".")}: ${error.message}`;
                    throw error;
                }
            }
        }
        return undefined;
    }

    /**
     * The tenant's own `kms.json`, or null when it has none. A tenant whose ID
     * is no folder name never has one, so reads such as bundle exports keep
     * working for it.
     */
    getTenantConfig(tenantId: string): KmsConfig | null {
        const configFolder = this.configService.get<string>("CONFIG_FOLDER");
        const path = configFolder && kmsConfigFilePath(configFolder, tenantId);
        if (!path || !existsSync(path)) {
            return null;
        }
        const source = `tenant '${tenantId}' kms.json`;
        return parseRawKmsConfig(
            parseKmsConfigFile(readFileSync(path, "utf8"), source, {
                type: "tenant",
                tenantId,
            }),
            source,
        );
    }

    /**
     * The stored file as what a write through the API may keep of it: its
     * placeholders, host files and credentials. A file that is not JSON or
     * no valid KMS configuration gives nothing to keep, so the tenant can
     * replace it; only the operator can store such a file.
     */
    private keptTenantConfig(tenantId: string): KmsConfig | null {
        try {
            return this.getTenantConfig(tenantId);
        } catch (error) {
            if (error instanceof BadRequestException) return null;
            throw error;
        }
    }

    /**
     * False for a tenant whose ID is no folder name: it cannot store a
     * `kms.json`. True when no CONFIG_FOLDER is configured, which a save
     * reports itself.
     */
    canStoreTenantConfig(tenantId: string): boolean {
        const configFolder = this.configService.get<string>("CONFIG_FOLDER");
        return (
            !configFolder || kmsConfigFilePath(configFolder, tenantId) !== null
        );
    }

    getEffectiveConfig(tenantId: string): KmsConfig {
        return this.kmsConfigService.getConfig(tenantId);
    }

    /**
     * The tenant configuration for API responses: credentials are redacted,
     * `${ENV_VAR}` placeholders of the stored file are kept.
     */
    getTenantConfigView(tenantId: string): KmsConfig | null {
        const config = this.getTenantConfig(tenantId);
        return (
            config &&
            redactKmsConfig(config, {
                keepEnvPlaceholders: true,
                shown: this.shown,
            })
        );
    }

    /**
     * The stored tenant file for API responses, also when it is not loaded:
     * shown like getTenantConfigView, with the reason the backend refuses it.
     * Nothing of the file is resolved or used; only whether it loads is
     * checked, as getEffectiveConfigView does.
     */
    getStoredTenantConfigView(tenantId: string): StoredKmsTenantConfigView {
        let tenantConfig: KmsConfig | null;
        try {
            tenantConfig = this.getTenantConfigView(tenantId);
        } catch (error) {
            // Not JSON or no valid KMS configuration: nothing can be shown.
            return {
                stored: true,
                tenantConfig: null,
                refusedReason: refusalOf(error),
            };
        }
        if (!tenantConfig) return { stored: false, tenantConfig: null };
        try {
            this.getEffectiveConfig(tenantId);
        } catch (error) {
            return {
                stored: true,
                tenantConfig,
                refusedReason: refusalOf(error),
            };
        }
        return { stored: true, tenantConfig };
    }

    /**
     * The effective configuration for API responses. Tenant providers are
     * shown as stored (credentials redacted, placeholders kept); providers of
     * the global configuration only with their non-secret settings, only
     * those assigned to the tenant and without their `tenants`, which name
     * other tenants.
     */
    getEffectiveConfigView(tenantId: string): KmsConfig {
        // Throws the reason when the stored tenant file does not load.
        this.getEffectiveConfig(tenantId);
        // Built from the stored tenant file, never from its resolved form: a
        // resolved value is an environment variable of the backend.
        const catalogue = this.kmsConfigService.getCatalogue(tenantId);
        const globalView = redactKmsConfig(
            {
                ...catalogue,
                providers: catalogue.providers.map(
                    ({ tenants: _tenants, ...provider }) => provider,
                ),
            },
            { keepEnvPlaceholders: false },
        );
        const tenantView = this.getTenantConfigView(tenantId);
        return tenantView ? mergeConfigs(globalView, tenantView) : globalView;
    }

    /**
     * Replace the tenant configuration from an API request. A credential sent
     * as the redaction marker keeps the stored value of the same provider, as
     * long as the address it is sent to stays the same.
     */
    async updateTenantConfig(
        tenantId: string,
        config: KmsConfig,
    ): Promise<KmsConfig> {
        let restored: KmsConfig;
        try {
            restored = restoreKmsSecrets(
                config,
                this.keptTenantConfig(tenantId),
            );
        } catch (error) {
            if (
                error instanceof KmsSecretNotStoredError ||
                error instanceof KmsSecretDestinationChangedError
            ) {
                throw new BadRequestException(error.message);
            }
            throw error;
        }
        return this.saveTenantConfig(tenantId, restored);
    }

    /**
     * Why saveTenantConfig would refuse `config` for what only the operator
     * may put into a tenant `kms.json`, or undefined: a new `${VAR}`
     * placeholder, a kept one whose variable is unset or may not be used, a
     * new file of the backend's host or one that is not listed, or an
     * `aws-kms` provider without credentials, or a credential that is a
     * secret reference the tenant's policy refuses or that reads the source of
     * a secret of the tenant. For plans; says nothing about a configuration
     * that is invalid in another way.
     */
    async refusedSetting(
        tenantId: string,
        config: unknown,
    ): Promise<RefusedKmsSetting | undefined> {
        try {
            const stored = this.getTenantConfig(tenantId);
            assertNoNewKmsPlaceholders(config as KmsConfig, stored);
            assertNoNewKmsServerFiles(config as KmsConfig, stored);
            assertNoNewKmsInstanceCredentials(config as KmsConfig, stored);
        } catch (error) {
            if (error instanceof KmsPlaceholderRefusedError) {
                return {
                    code: "KMS_PLACEHOLDER_REFUSED",
                    message: error.message,
                };
            }
            if (
                error instanceof KmsServerFileRefusedError ||
                error instanceof KmsInstanceCredentialsRefusedError
            ) {
                return { code: "KMS_SETTING_REFUSED", message: error.message };
            }
            return undefined;
        }
        // A shape the schema refuses is reported elsewhere.
        const referenceRefusal = Array.isArray(
            (config as Partial<KmsConfig> | null)?.providers,
        )
            ? await this.credentialReferenceRefusal(
                  tenantId,
                  config as KmsConfig,
              )
            : undefined;
        if (referenceRefusal)
            return { code: "KMS_SETTING_REFUSED", message: referenceRefusal };
        try {
            this.kmsConfigService.resolveTenantConfig(
                config,
                "tenant KMS configuration",
                tenantId,
            );
        } catch (error) {
            const response = (
                error as {
                    getResponse?: () => {
                        message?: string;
                        errors?: { code?: string }[];
                    };
                }
            ).getResponse?.();
            if (!response?.message) return undefined;
            const codes = (response.errors ?? []).map((issue) => issue.code);
            // A kept placeholder whose variable is unset or not listed.
            if (
                codes.includes("refused_environment_variable") ||
                codes.includes("missing_environment_variable")
            ) {
                return {
                    code: "KMS_PLACEHOLDER_REFUSED",
                    message: response.message,
                };
            }
            if (
                codes.some(
                    (code) =>
                        code !== undefined &&
                        KMS_TENANT_RESTRICTION_CODES.includes(code),
                )
            ) {
                return {
                    code: "KMS_SETTING_REFUSED",
                    message: response.message,
                };
            }
        }
        return undefined;
    }

    /**
     * Write the tenant configuration sent through the API, by an update or a
     * configuration bundle. It may keep the `${VAR}` placeholders and the
     * files of the backend's host the stored file holds but not bring in new
     * ones, nor an `aws-kms` provider without credentials (see
     * assertNoNewKmsPlaceholders, assertNoNewKmsServerFiles,
     * assertNoNewKmsInstanceCredentials).
     */
    async saveTenantConfig(
        tenantId: string,
        config: KmsConfig,
    ): Promise<KmsConfig> {
        const path = this.getTenantConfigPath(tenantId);
        if (!path) {
            throw new NotFoundException("CONFIG_FOLDER is not configured");
        }

        // A whole ${NAME} in a credential is the reference ${env:NAME},
        // checked below against the tenant's own references.
        const validatedConfig = kmsCredentialReferences(
            this.validateConfig(config),
            "tenant KMS configuration",
            { type: "tenant", tenantId },
        ) as KmsConfig;
        try {
            const stored = this.keptTenantConfig(tenantId);
            assertNoNewKmsPlaceholders(validatedConfig, stored);
            assertNoNewKmsServerFiles(validatedConfig, stored);
            assertNoNewKmsInstanceCredentials(validatedConfig, stored);
        } catch (error) {
            if (
                error instanceof KmsPlaceholderRefusedError ||
                error instanceof KmsServerFileRefusedError ||
                error instanceof KmsInstanceCredentialsRefusedError
            ) {
                throw new BadRequestException(error.message);
            }
            throw error;
        }
        // Every reference, also one the stored file holds: its address may
        // have changed, or the policy since it was stored.
        await this.assertCredentialReferences(tenantId, validatedConfig);
        // Nothing is written that the tenant could not load afterwards.
        this.kmsConfigService.resolveTenantConfig(
            validatedConfig,
            "tenant KMS configuration",
            tenantId,
        );

        mkdirSync(dirname(path), { recursive: true });
        atomicWriteFileSync(
            path,
            `${JSON.stringify(validatedConfig, null, 4)}\n`,
        );

        this.refreshTenantConfig(tenantId);
        return this.getEffectiveConfig(tenantId);
    }

    deleteTenantConfig(tenantId: string): void {
        const path = this.getTenantConfigPath(tenantId);
        if (path && existsSync(path)) {
            rmSync(path);
        }

        this.refreshTenantConfig(tenantId);
    }

    private refreshTenantConfig(tenantId: string): void {
        this.kmsConfigService.invalidateTenantCache(tenantId);
        this.kmsProviderRegistry.invalidateTenant(tenantId);
    }

    /** Path to write or delete; refuses a tenant ID that is no folder name. */
    private getTenantConfigPath(tenantId: string): string | null {
        const configFolder = this.configService.get<string>("CONFIG_FOLDER");
        if (!configFolder) {
            return null;
        }
        const path = kmsConfigFilePath(configFolder, tenantId);
        if (!path) {
            throw new BadRequestException(
                `Tenant ID '${tenantId}' cannot have a kms.json: it is not a folder name. Export the tenant's configuration and import it into a tenant with a valid ID.`,
            );
        }
        return path;
    }

    private validateConfig(config: KmsConfig): KmsConfig {
        return parseRawKmsConfig(config, "tenant KMS configuration");
    }
}
