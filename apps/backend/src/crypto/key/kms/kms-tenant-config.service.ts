import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import {
    SECRET_REFERENCES,
    SecretReferences,
} from "../../../platform/secrets/application/secret-references.js";
import {
    SecretReferenceInvalidError,
    SecretReferenceRefusedError,
} from "../../../platform/secrets/domain/secret-errors.js";
import {
    SECRET_FIELD_VALUES,
    type SecretFieldValues,
} from "../../../platform/secrets/tenant-secrets/application/secret-field-values.js";
import {
    SECRET_USAGE,
    type SecretUsage,
} from "../../../platform/secrets/tenant-secrets/application/secret-usage.js";
import type { SecretUser } from "../../../platform/secrets/tenant-secrets/domain/secret-user.js";
import {
    TenantSecretRefused,
    TenantSecretUnknown,
} from "../../../platform/secrets/tenant-secrets/domain/tenant-secret.js";
import { createValidationException } from "../../../shared/common/zod/zod-schema.util.js";
import {
    type KmsConfig,
    parseRawKmsConfig,
} from "../schemas/kms-config.schema.js";
import {
    combineKmsConfigs,
    hiddenProviderIds,
    KmsConfigService,
} from "./kms-config.service.js";
import { kmsCredentialReferences } from "./kms-config-file.js";
import {
    assertNoNewKmsPlaceholders,
    KmsPlaceholderRefusedError,
    KmsSecretDestinationChangedError,
    KmsSecretNotStoredError,
    newKmsOwnReferenceRefusal,
    newKmsTokenDestinations,
    redactKmsConfig,
    restoreKmsSecrets,
} from "./kms-config-secrets.js";
import {
    kmsCredentialField,
    kmsCredentials,
    kmsCredentialUse,
    kmsSecretRefCredentials,
    valueAt,
} from "./kms-credential-references.js";
import { KmsProviderRegistry } from "./kms-provider.registry.js";
import { KmsTenantProviderStore } from "./kms-tenant-provider.store.js";
import {
    hostBoundProviderIssues,
    KMS_TENANT_RESTRICTION_CODES,
} from "./kms-tenant-restrictions.js";

/** Why a tenant KMS configuration sent through the API is refused. */
export interface RefusedKmsSetting {
    code:
        | "KMS_PLACEHOLDER_REFUSED"
        | "KMS_SETTING_REFUSED"
        | "KMS_PROVIDER_ID_TAKEN";
    message: string;
}

/** Who writes a tenant configuration, which decides what it may hold. */
export interface KmsTenantConfigWriter {
    /**
     * The operator, through a file of the tenant's configuration folder: it
     * may bring in `${VAR}` placeholders, which the API refuses.
     */
    operator?: boolean;
    /**
     * A caller that manages the tenant's secrets (`secrets:manage`, which
     * `tenant:admin` includes): it may bring one of the tenant's own secret
     * references into a credential, since it decides anyway which fields
     * and addresses a secret of the tenant goes to. Another caller of the
     * API only keeps the ones the stored configuration holds
     * (newKmsOwnReferenceRefusal).
     */
    managesSecrets?: boolean;
    /**
     * The one-time import of a tenant `kms.json`: written only while nothing
     * else wrote the tenant's configuration (KmsTenantProviderStore.replace).
     * It stores a 10.x file as it is, also a provider with a host-bound
     * setting, which then is blocked (KmsConfigService), so that nothing of
     * the file is lost and the tenant's other providers keep working.
     */
    fileImport?: boolean;
}

@Injectable()
export class KmsTenantConfigService {
    constructor(
        private readonly store: KmsTenantProviderStore,
        private readonly kmsConfigService: KmsConfigService,
        private readonly kmsProviderRegistry: KmsProviderRegistry,
        @Inject(SECRET_REFERENCES)
        private readonly secrets: SecretReferences = new SecretReferences(),
        // Specs may pass neither: a credential that names a secret is then
        // refused, and no secret counts as used by a provider.
        @Inject(SECRET_FIELD_VALUES)
        private readonly secretValues?: SecretFieldValues,
        @Inject(SECRET_USAGE)
        secretUsage?: SecretUsage,
    ) {
        secretUsage?.register(async (tenantId, secretId) =>
            kmsProvidersNaming(
                (await this.store.read(tenantId)).config,
                secretId,
            ),
        );
    }

    /**
     * Why a credential of `config` that names a secret of the tenant
     * (`{ "secretRef": … }`) is refused, or undefined: the tenant has no such
     * secret, or its `uses` do not list the credential's field or its
     * `destinations` not the address the provider sends it to
     * (kmsCredentialUse, the same use as for a secret reference and as when
     * the provider is used). `config` has its placeholders resolved, as the
     * provider sends the credential to the resolved address.
     */
    private async namedSecretRefusal(
        tenantId: string,
        config: Pick<KmsConfig, "providers"> | undefined,
    ): Promise<string | undefined> {
        for (const [index, provider] of (config?.providers ?? []).entries()) {
            for (const { path, secretRef } of kmsSecretRefCredentials(
                provider,
            )) {
                const label = `providers[${index}] ('${provider.id}').${path.join(".")}`;
                if (!this.secretValues)
                    return `${label}: the backend reads no secrets of tenants here`;
                try {
                    await this.secretValues.assertAllowed(
                        { secretRef },
                        kmsCredentialUse(
                            { type: "tenant", tenantId },
                            provider,
                            path,
                        ),
                    );
                } catch (error) {
                    if (
                        error instanceof TenantSecretUnknown ||
                        error instanceof TenantSecretRefused
                    )
                        return `${label}: ${error.message}`;
                    throw error;
                }
            }
        }
        return undefined;
    }

    /**
     * `config` with its placeholders resolved as the tenant's providers would
     * be, or as written when it does not resolve: for a plan, which judges
     * the secrets a credential names by the address the provider sends it
     * to, as saveTenantConfig does.
     */
    resolvedForPlan(tenantId: string, config: unknown): unknown {
        try {
            return this.kmsConfigService.resolveTenantConfig(
                config,
                "tenant KMS configuration",
                tenantId,
            );
        } catch (error) {
            // A configuration that does not resolve: the plan reports why
            // elsewhere. Anything else is no answer about the configuration.
            if (error instanceof BadRequestException) return config;
            throw error;
        }
    }

    /** Whether a credential value is shown: a secret reference, no secret. */
    private readonly shown = (value: string) => this.secrets.isShown(value);

    /**
     * Refuses a credential that is a secret reference this tenant's policy
     * does not let it name, for the address the provider sends it to. The
     * tenant writes both the reference and that address, so a reference
     * outside its own namespace, or bound to another address, is refused, and
     * so is one that reads the source of a secret of the tenant. A reference
     * of its own namespace passes here; newKmsOwnReferenceRefusal decides
     * whether the caller may bring it in.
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

    /**
     * Why a credential of `config` that names a secret is refused for an
     * address that receives what the provider obtains with it, or undefined
     * (newKmsTokenDestinations): the access token of an OAuth client secret
     * goes to the provider's `baseUrl`, so the secret must allow that
     * address like the token endpoint. Otherwise whoever writes the
     * configuration would have a token of a secret it cannot read sent to a
     * server of its choice. Stored providers keep working as they are.
     *
     * @param resolved `config` with its placeholders resolved, for the
     * addresses
     * @param managesSecrets the writer manages the tenant's secrets
     * (`secrets:manage`, a bundle import): it decides where a secret of the
     * tenant may be sent and could add the address to it, so only a secret
     * the operator granted for an address is checked, which the tenant
     * cannot change
     */
    private async tokenDestinationRefusal(
        tenantId: string,
        config: Pick<KmsConfig, "providers">,
        resolved: Pick<KmsConfig, "providers">,
        managesSecrets: boolean | undefined,
    ): Promise<string | undefined> {
        const stored = await this.getTenantConfig(tenantId);
        const destinations = newKmsTokenDestinations(config, stored);
        if (destinations.length === 0) return undefined;
        // By `id`: `resolved` leaves out the providers the tenant cannot
        // load, so the positions differ.
        const resolvedProviders = new Map(
            resolved.providers.map((provider) => [provider.id, provider]),
        );
        for (const found of destinations) {
            if (
                managesSecrets &&
                (typeof found.credential !== "string" ||
                    this.secrets.isTenantsOwn(found.credential, tenantId))
            )
                continue;
            const destination = valueAt(
                resolvedProviders.get(found.providerId),
                found.setting.split("."),
            );
            // No address to check the secret against: nothing is sent to an
            // address nobody checked.
            if (typeof destination !== "string")
                return `${found.label}: the token obtained with it is sent to ${found.setting}, which the provider does not set`;
            const use = {
                scope: { type: "tenant" as const, tenantId },
                field: kmsCredentialField(found.path),
                destination,
            };
            if (typeof found.credential !== "string" && !this.secretValues)
                return `${found.label}: the backend reads no secrets of tenants here`;
            try {
                await (typeof found.credential === "string"
                    ? this.secrets.assertAllowed(found.credential, use)
                    : this.secretValues?.assertAllowed(found.credential, use));
            } catch (error) {
                if (
                    error instanceof TenantSecretUnknown ||
                    error instanceof TenantSecretRefused ||
                    error instanceof SecretReferenceRefusedError ||
                    error instanceof SecretReferenceInvalidError
                )
                    return `${found.label}: the token obtained with it is sent to ${found.setting}, and ${error.message}`;
                throw error;
            }
        }
        return undefined;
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

    /** The tenant's own configuration as stored, or null when it has none. */
    getTenantConfig(tenantId: string): Promise<KmsConfig | null> {
        return this.kmsConfigService.getTenantFile(tenantId);
    }

    getEffectiveConfig(tenantId: string): Promise<KmsConfig> {
        return this.kmsConfigService.getConfig(tenantId);
    }

    /**
     * The tenant configuration for API responses: credentials are redacted,
     * `${ENV_VAR}` placeholders of the stored configuration are kept.
     */
    async getTenantConfigView(tenantId: string): Promise<KmsConfig | null> {
        const config = await this.getTenantConfig(tenantId);
        return (
            config &&
            redactKmsConfig(config, {
                keepEnvPlaceholders: true,
                shown: this.shown,
            })
        );
    }

    /**
     * The effective configuration for API responses. Tenant providers are
     * shown as stored (credentials redacted, placeholders kept); providers of
     * the global configuration only with their non-secret settings, only
     * those assigned to the tenant that no provider of the tenant hides, and
     * without their `tenants`, which name other tenants.
     */
    async getEffectiveConfigView(tenantId: string): Promise<KmsConfig> {
        // Throws the reason when the tenant's providers do not load.
        await this.getEffectiveConfig(tenantId);
        // Built from the stored configuration, never from its resolved form:
        // a resolved value is an environment variable of the backend.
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
        const tenantView = await this.getTenantConfigView(tenantId);
        return tenantView
            ? combineKmsConfigs(globalView, tenantView)
            : globalView;
    }

    /**
     * Replace the tenant configuration from an API request. A credential sent
     * as the redaction marker keeps the stored value of the same provider, as
     * long as the address it is sent to stays the same. A credential that
     * names a secret is sent as written and needs neither.
     *
     * @param writer what the caller's roles let it bring in
     */
    async updateTenantConfig(
        tenantId: string,
        config: KmsConfig,
        writer: Pick<KmsTenantConfigWriter, "managesSecrets"> = {},
    ): Promise<KmsConfig> {
        let restored: KmsConfig;
        try {
            restored = restoreKmsSecrets(
                config,
                await this.getTenantConfig(tenantId),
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
        return (
            (await this.saveTenantConfig(tenantId, restored, {
                managesSecrets: writer.managesSecrets,
            })) ?? this.getEffectiveConfig(tenantId)
        );
    }

    /**
     * Why saveTenantConfig would refuse `config` from a request, or
     * undefined: a host-bound setting (hostBoundProviderIssues), a new
     * `${VAR}` placeholder, a kept one whose variable is unset or may not be
     * used, or a credential that is a secret reference the tenant's policy
     * refuses or that reads the source of a secret of the tenant. For plans
     * of bundles, which a caller that manages the tenant's secrets sends;
     * says nothing about a configuration that is invalid in another way.
     */
    async refusedSetting(
        tenantId: string,
        config: unknown,
    ): Promise<RefusedKmsSetting | undefined> {
        try {
            const hostBound = await this.hostBoundRefusal(tenantId, config);
            if (hostBound)
                return {
                    code: "KMS_SETTING_REFUSED",
                    message: hostBound.message,
                };
            const stored = await this.getTenantConfig(tenantId);
            assertNoNewKmsPlaceholders(config as KmsConfig, stored);
        } catch (error) {
            if (error instanceof KmsPlaceholderRefusedError) {
                return {
                    code: "KMS_PLACEHOLDER_REFUSED",
                    message: error.message,
                };
            }
            return undefined;
        }
        const taken = await this.takenProviderIdRefusal(
            tenantId,
            config as KmsConfig,
        );
        if (taken) return { code: "KMS_PROVIDER_ID_TAKEN", message: taken };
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
        let resolved: KmsConfig;
        try {
            resolved = this.kmsConfigService.resolveTenantConfig(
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
            return undefined;
        }
        // As for the import itself, whose caller manages the tenant's
        // secrets. A shape the schema refuses is reported elsewhere.
        const tokenDestination =
            Array.isArray((config as Partial<KmsConfig> | null)?.providers) &&
            Array.isArray(resolved?.providers)
                ? await this.tokenDestinationRefusal(
                      tenantId,
                      config as KmsConfig,
                      resolved,
                      true,
                  )
                : undefined;
        return tokenDestination
            ? { code: "KMS_SETTING_REFUSED", message: tokenDestination }
            : undefined;
    }

    /**
     * The refusal of a plan of a folder's `kms.json`, which may hold
     * placeholders refusedSetting refuses for a request, as the operator's:
     * a host-bound setting, which only the global `kms.json` may hold, or a
     * provider that takes the `id` of a provider of the catalogue the tenant
     * can use. Undefined when neither.
     */
    async refusedFolderSetting(
        tenantId: string,
        config: unknown,
    ): Promise<RefusedKmsSetting | undefined> {
        const hostBound = await this.hostBoundRefusal(tenantId, config);
        if (hostBound)
            return { code: "KMS_SETTING_REFUSED", message: hostBound.message };
        const message = await this.takenProviderIdRefusal(
            tenantId,
            config as Partial<KmsConfig> | null,
            true,
        );
        return message ? { code: "KMS_PROVIDER_ID_TAKEN", message } : undefined;
    }

    /**
     * The `400` for providers of `config` with a host-bound setting that the
     * stored configuration does not hold unchanged (hostBoundProviderIssues),
     * or undefined. Every writer gets it, the operator through a tenant
     * folder too; only the one-time import of a 10.x `kms.json` stores such
     * a provider. Compared as stored: a whole `${NAME}` in a credential is
     * stored as `${env:NAME}`.
     */
    private async hostBoundRefusal(
        tenantId: string,
        config: unknown,
    ): Promise<{ message: string; exception: Error } | undefined> {
        let normalized: unknown;
        try {
            normalized = kmsCredentialReferences(
                config as KmsConfig,
                "tenant KMS configuration",
                { type: "tenant", tenantId },
            );
        } catch {
            // An invalid reference or shape: the other checks report it
            // with its own reason, not as a changed provider.
            return undefined;
        }
        const issues = hostBoundProviderIssues(
            normalized,
            await this.getTenantConfig(tenantId),
        );
        if (issues.length === 0) return undefined;
        const message = issues.map((issue) => issue.message).join("; ");
        return {
            message,
            exception: createValidationException(
                issues,
                `tenant KMS configuration: ${message}`,
            ),
        };
    }

    /**
     * Why a provider of `config` may not have its `id`, or undefined: it is
     * the `id` of a provider of the global `kms.json` the tenant can use. A
     * tenant provider does not replace a global one, and key chains name
     * their provider by `id`. Kept are a provider the stored configuration
     * already holds with that `id` (the operator assigned the global
     * provider later), and every provider of the operator's first write of
     * the tenant's configuration, the upgrade of a 10.x `kms.json` in which a
     * tenant provider replaced a global one: the tenant's key chains use it.
     * KmsConfigService logs such a provider at startup.
     *
     * @param operator whether the operator writes it (a folder's `kms.json`)
     */
    private async takenProviderIdRefusal(
        tenantId: string,
        config: Partial<KmsConfig> | null,
        operator = false,
    ): Promise<string | undefined> {
        if (!Array.isArray(config?.providers)) return undefined;
        // One read, so that the exemption and the kept IDs agree.
        const stored = await this.store.read(tenantId);
        if (operator && (stored.revision === 0 || stored.fileImportError))
            return undefined;
        const catalogue = this.kmsConfigService.getCatalogue(tenantId);
        const kept = new Set(
            (stored.config?.providers ?? []).map((provider) => provider.id),
        );
        const taken = hiddenProviderIds(catalogue, config as KmsConfig).filter(
            (id) => !kept.has(id),
        );
        if (taken.length === 0) return undefined;
        return `KMS provider ${taken.map((id) => `'${id}'`).join(", ")} of the instance's catalogue is already available to this tenant. A provider of the tenant's own cannot take the id of one of the catalogue: use another id.`;
    }

    /**
     * Write the tenant configuration sent through the API, by an update or a
     * configuration bundle. It may keep the `${VAR}` placeholders the stored
     * configuration holds but not bring in new ones
     * (assertNoNewKmsPlaceholders), unless the operator writes it. The same
     * holds for a credential that is one of the tenant's own secret
     * references, unless the writer manages the tenant's secrets
     * (newKmsOwnReferenceRefusal). No writer
     * but the one-time import of a 10.x `kms.json` may bring in a provider
     * with a host-bound setting (hostBoundRefusal).
     * No provider may take the `id` of a provider of the catalogue the tenant
     * can use (takenProviderIdRefusal).
     *
     * @returns the effective configuration, or null when `fileImport`
     * kept it from being written
     */
    async saveTenantConfig(
        tenantId: string,
        config: KmsConfig,
        writer: KmsTenantConfigWriter = {},
    ): Promise<KmsConfig | null> {
        // A whole ${NAME} in a credential is the reference ${env:NAME},
        // checked below against the tenant's own references.
        const validatedConfig = kmsCredentialReferences(
            this.validateConfig(config),
            "tenant KMS configuration",
            { type: "tenant", tenantId },
        ) as KmsConfig;
        if (!writer.fileImport) {
            const hostBound = await this.hostBoundRefusal(
                tenantId,
                validatedConfig,
            );
            if (hostBound) throw hostBound.exception;
        }
        if (!writer.operator) {
            await this.assertApiWriterMay(
                tenantId,
                validatedConfig,
                writer.managesSecrets,
            );
        }
        const taken = await this.takenProviderIdRefusal(
            tenantId,
            validatedConfig,
            writer.operator,
        );
        if (taken) throw new BadRequestException(taken);
        // Nothing is written that the tenant could not load afterwards.
        const resolved = this.kmsConfigService.resolveTenantConfig(
            validatedConfig,
            "tenant KMS configuration",
            tenantId,
        );
        // For every writer, the operator's folder file too: the secrets are
        // the tenant's, and their uses and destinations decide.
        const refusal =
            (await this.namedSecretRefusal(tenantId, resolved)) ??
            (writer.operator
                ? undefined
                : await this.tokenDestinationRefusal(
                      tenantId,
                      validatedConfig,
                      resolved,
                      writer.managesSecrets,
                  ));
        if (refusal) throw new BadRequestException(refusal);

        const written = await this.store.replace(tenantId, validatedConfig, {
            fileImport: writer.fileImport,
        });
        if (!written) return null;
        this.refreshTenantConfig(tenantId);
        return this.getEffectiveConfig(tenantId);
    }

    /**
     * What a writer other than the operator may not bring into the tenant
     * configuration: a new `${VAR}` placeholder, a credential reference the
     * policy refuses and, without `managesSecrets`, a new reference of the
     * tenant's own namespace.
     */
    private async assertApiWriterMay(
        tenantId: string,
        validatedConfig: KmsConfig,
        managesSecrets: boolean | undefined,
    ): Promise<void> {
        const stored = await this.getTenantConfig(tenantId);
        try {
            assertNoNewKmsPlaceholders(validatedConfig, stored);
        } catch (error) {
            if (error instanceof KmsPlaceholderRefusedError) {
                throw new BadRequestException(error.message);
            }
            throw error;
        }
        // Every reference, also one the stored configuration holds: its
        // address may have changed, or the policy since it was stored.
        await this.assertCredentialReferences(tenantId, validatedConfig);
        // After the policy, whose refusal names the secret that reads a
        // reference when there is one.
        const ownReference = managesSecrets
            ? undefined
            : newKmsOwnReferenceRefusal(validatedConfig, stored, (value) =>
                  this.secrets.isTenantsOwn(value, tenantId),
              );
        if (ownReference) throw new BadRequestException(ownReference);
    }

    async deleteTenantConfig(tenantId: string): Promise<void> {
        await this.store.replace(tenantId, null);
        this.refreshTenantConfig(tenantId);
    }

    private refreshTenantConfig(tenantId: string): void {
        this.kmsConfigService.invalidateTenantCache(tenantId);
        this.kmsProviderRegistry.invalidateTenant(tenantId);
    }

    private validateConfig(config: KmsConfig): KmsConfig {
        return parseRawKmsConfig(config, "tenant KMS configuration");
    }
}

/**
 * The providers of a tenant's own configuration whose credentials name the
 * secret `secretId`, for `GET /api/secrets/{id}` and the `409` of its delete.
 */
export function kmsProvidersNaming(
    config: Pick<KmsConfig, "providers"> | null | undefined,
    secretId: string,
): SecretUser[] {
    return (config?.providers ?? [])
        .filter((provider) =>
            kmsSecretRefCredentials(provider).some(
                (credential) => credential.secretRef === secretId,
            ),
        )
        .map((provider) => ({
            kind: "KmsConfig",
            id: provider.id,
            description: `KMS provider '${provider.id}'`,
        }));
}
