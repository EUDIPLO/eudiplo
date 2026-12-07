import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { kmsProviderAssignedTo } from "@eudiplo/config-format/kms-catalogue.js";
import type { TenantVariableNamespaces } from "@eudiplo/config-format/secret-policy.js";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { refusedConfigVariable } from "../../../platform/config/config-variable-scope.js";
import { TENANT_VARIABLE_NAMESPACES } from "../../../platform/secrets/application/tenant-variable-namespaces.js";
import {
    createValidationException,
    findRefusedEnvPlaceholderIssues,
    type ValidationIssue,
} from "../../../shared/common/zod/zod-schema.util.js";
import { OutboundUrlPolicyService } from "../../../webhook/outbound-url-policy.service.js";
import {
    checkKmsConfig,
    type KmsConfig,
    type KmsProviderConfig,
    kmsConfigIssuesException,
    parseRawKmsConfig,
    parseResolvedKmsConfig,
} from "../schemas/kms-config.schema.js";
import { kmsConfigFilePath, parseKmsConfigFile } from "./kms-config-file.js";
import { findKmsIdentifierPlaceholderIssues } from "./kms-identifier-placeholders.js";
import {
    findTenantKmsRestrictionIssues,
    KMS_TENANT_AWS_DEFAULT_CREDENTIALS,
    KMS_TENANT_FILES,
    parseTenantKmsFiles,
    type TenantKmsAllowances,
    valueAtPath,
} from "./kms-tenant-restrictions.js";

const DEFAULT_PROVIDER_ID = "db";

/** What one content of a tenant's `kms.json` gives; errors are kept too. */
interface TenantKmsSnapshot {
    /** The content of the file, null without a file. */
    text: string | null;
    /**
     * The prefix of the tenant's variables the file was resolved with: it
     * changes when a tenant whose ID collided is deleted.
     */
    prefix?: string;
    /** The file as stored, placeholders unresolved. */
    file: KmsConfig | null;
    /** Why the file is no valid KMS configuration. */
    fileError?: unknown;
    /** The global configuration with the tenant's resolved file over it. */
    config?: KmsConfig;
    /** Why the providers of the file do not load. */
    configError?: unknown;
}

/**
 * Loads, validates and exposes the parsed `kms.json` configuration.
 *
 * Centralises file-system access and `${ENV_VAR}` placeholder resolution
 * so the rest of the KMS code only ever sees a typed, resolved view.
 * The global file is read once at construction time. A tenant file is read
 * on every call and parsed again when its content changed.
 *
 * Which variables a file may name depends on who can write it (see
 * `config-variable-scope.ts`): the global file is the operator's, a tenant
 * file can be written through the API by that tenant's administrators and
 * resolves only the variables every tenant file may use: the built-in ones
 * and the tenant's own, `EUDIPLO_<TENANT>__…`.
 * For the same reason a tenant file may only name the files of the host
 * listed in `KMS_TENANT_FILES`, and gets AWS credentials from the backend's
 * environment only with `KMS_TENANT_AWS_DEFAULT_CREDENTIALS` (see
 * `kms-tenant-restrictions.ts`). The servers of its providers must pass the
 * outbound URL policy of the instance.
 */
@Injectable()
export class KmsConfigService {
    private readonly logger = new Logger(KmsConfigService.name);
    private readonly globalConfig: KmsConfig;
    private readonly tenantConfigCache = new Map<string, TenantKmsSnapshot>();
    /** The providers of the global file each tenant may use, by tenant. */
    private readonly catalogueCache = new Map<string, KmsConfig>();
    private readonly tenantAllowances: TenantKmsAllowances;

    constructor(
        private readonly configService: ConfigService,
        private readonly outboundUrlPolicy: OutboundUrlPolicyService,
        // Provided by SecretsModule, which KeyModule imports.
        @Inject(TENANT_VARIABLE_NAMESPACES)
        private readonly namespaces: TenantVariableNamespaces,
    ) {
        this.tenantAllowances = {
            files: parseTenantKmsFiles(
                this.configService.get<string>(KMS_TENANT_FILES),
            ),
            awsDefaultCredentials:
                this.configService.get<boolean>(
                    KMS_TENANT_AWS_DEFAULT_CREDENTIALS,
                ) === true,
            refusedUrl: (url) => this.outboundUrlPolicy.refusedUrl(url),
        };
        this.globalConfig = this.loadGlobalConfig();
        this.reportRefusedTenantFiles();
    }

    /**
     * Validate a tenant configuration and resolve its placeholders, as
     * loading the tenant's `kms.json` with this content would.
     *
     * @throws BadRequestException when it is invalid, names a variable that
     * is unset or that a tenant `kms.json` may not use, holds a placeholder
     * in an identifier (findKmsIdentifierPlaceholderIssues), or holds a setting
     * only the global file may hold (findTenantKmsRestrictionIssues).
     */
    resolveTenantConfig(
        input: unknown,
        source: string,
        tenantId: string,
    ): KmsConfig {
        const refuse = this.refuseInTenantFile(tenantId);
        // Before anything is resolved: an identifier comes back from the API.
        const identifiers = this.identifierPlaceholderException(
            input,
            source,
            refuse,
        );
        if (identifiers) throw identifiers;
        const resolved = parseResolvedKmsConfig(input, source, refuse);
        const issues = findTenantKmsRestrictionIssues(
            resolved,
            this.tenantAllowances,
        );
        if (issues.length > 0) {
            throw createValidationException(
                issues,
                `${source}: ${issues.map((issue) => issue.message).join("; ")}`,
            );
        }
        return resolved;
    }

    /**
     * The `400` for a tenant configuration with a placeholder in an
     * identifier, or undefined without one. It fails before a value is read,
     * and names every such placeholder with every refused and unset variable
     * and the schema's issues, which may not accept such an identifier.
     */
    private identifierPlaceholderException(
        input: unknown,
        source: string,
        refuse: (name: string) => string | undefined,
    ) {
        const identifiers = findKmsIdentifierPlaceholderIssues(input);
        if (identifiers.length === 0) return undefined;
        const { schema, variables } = checkKmsConfig(input, refuse);
        return kmsConfigIssuesException(source, [
            ...identifiers,
            ...variables,
            ...schema,
        ]);
    }

    /** Why the `kms.json` of `tenantId` may not name a variable. */
    private refuseInTenantFile(tenantId: string) {
        const tenant = {
            id: tenantId,
            prefix: this.namespaces.prefix(tenantId),
        };
        return (name: string) =>
            refusedConfigVariable(name, "tenant-kms", tenant);
    }

    getDefaultProviderId(tenantId?: string): string {
        return this.getConfig(tenantId).defaultProvider || DEFAULT_PROVIDER_ID;
    }

    getProviders(tenantId?: string): KmsProviderConfig[] {
        return this.getConfig(tenantId).providers;
    }

    /**
     * The configuration of the tenant: the providers of the global file
     * assigned to it (getCatalogue) with the tenant's own file over them.
     * Without a tenant, for the instance and the startup, the global file
     * with every provider.
     */
    getConfig(tenantId?: string): KmsConfig {
        if (!tenantId) {
            return this.globalConfig;
        }

        return this.getTenantSnapshot(tenantId).config;
    }

    /**
     * The global file, the operator's KMS catalogue, as the tenant sees it:
     * only the providers whose `tenants` list the tenant or that list none.
     * The providers are the global file's objects, so that
     * KmsProviderRegistry still tells them from the tenant's own. Without a
     * tenant, the whole global file.
     */
    getCatalogue(tenantId?: string): KmsConfig {
        if (!tenantId) return this.globalConfig;
        let catalogue = this.catalogueCache.get(tenantId);
        if (!catalogue) {
            catalogue = {
                ...this.globalConfig,
                providers: this.globalConfig.providers.filter((provider) =>
                    kmsProviderAssignedTo(provider, tenantId),
                ),
            };
            this.catalogueCache.set(tenantId, catalogue);
        }
        return catalogue;
    }

    /**
     * Whether `providerId` names a provider of the global file that is not
     * assigned to the tenant (its `tenants` do not list it) and that no
     * provider of the tenant's own file replaces. Only for messages about
     * key chains the tenant already has on such a provider: a request that
     * names a new provider gets the answer for an unknown one, so that a
     * tenant does not learn of the providers of others.
     */
    isUnassignedCatalogueProvider(
        providerId: string,
        tenantId: string,
    ): boolean {
        const provider = this.globalConfig.providers.find(
            (candidate) => candidate.id === providerId,
        );
        if (!provider || kmsProviderAssignedTo(provider, tenantId)) {
            return false;
        }
        try {
            return !this.getProviders(tenantId).some(
                (candidate) => candidate.id === providerId,
            );
        } catch {
            // The tenant's file does not load: its reason is the one to give.
            return false;
        }
    }

    /**
     * The tenant's own `kms.json` as stored, placeholders unresolved, or
     * null. Also for a file whose providers do not load, for example
     * because it names a variable it may not use.
     *
     * @throws when the file is no valid KMS configuration
     */
    getTenantFile(tenantId: string): KmsConfig | null {
        const snapshot = this.tenantSnapshot(tenantId);
        if (snapshot.fileError) throw snapshot.fileError;
        return snapshot.file;
    }

    /**
     * The tenant's configuration together with the stored file it was built
     * from, from one read: what a provider ID resolves to and whose the
     * provider is must not come from two states of the file.
     *
     * @throws like getConfig when the file cannot be loaded
     */
    getTenantSnapshot(tenantId: string): {
        config: KmsConfig;
        file: KmsConfig | null;
    } {
        const snapshot = this.tenantSnapshot(tenantId);
        if (!snapshot.config) throw snapshot.configError;
        return { config: snapshot.config, file: snapshot.file };
    }

    /**
     * What the tenant's `kms.json` gives, loaded again when the content of
     * the file is no longer what the cached result was built from. The
     * cache is per process, and several processes may share the folder: a
     * process that did not write the file would otherwise keep the provider
     * an ID named before, for example the global one that the tenant's own
     * provider now replaces. The content is compared, not the file's
     * metadata, which a second write can repeat.
     */
    private tenantSnapshot(tenantId: string): TenantKmsSnapshot {
        const text = this.readTenantFile(tenantId);
        const prefix = this.namespaces.prefix(tenantId);
        const cached = this.tenantConfigCache.get(tenantId);
        if (cached?.text === text && cached.prefix === prefix) {
            return cached;
        }

        const snapshot = {
            ...this.loadTenantSnapshot(tenantId, text),
            prefix,
        };
        this.tenantConfigCache.set(tenantId, snapshot);
        return snapshot;
    }

    private loadTenantSnapshot(
        tenantId: string,
        text: string | null,
    ): TenantKmsSnapshot {
        const catalogue = this.getCatalogue(tenantId);
        if (text === null) {
            return { text, file: null, config: catalogue };
        }
        const source = `tenant '${tenantId}' kms.json`;
        let spec: unknown;
        let file: KmsConfig;
        try {
            spec = parseKmsConfigFile(text, source, {
                type: "tenant",
                tenantId,
            });
            file = parseRawKmsConfig(spec, source);
        } catch (err) {
            this.warnTenantFile(tenantId, err);
            return { text, file: null, fileError: err, configError: err };
        }
        try {
            return {
                text,
                file,
                config: mergeConfigs(
                    catalogue,
                    this.resolveTenantConfig(spec, source, tenantId),
                ),
            };
        } catch (err) {
            this.warnTenantFile(tenantId, err);
            return { text, file, configError: err };
        }
    }

    private warnTenantFile(tenantId: string, err: unknown): void {
        this.logger.warn(
            `Failed to read tenant kms.json for '${tenantId}': ${
                err instanceof Error ? err.message : String(err)
            }`,
        );
    }

    private readTenantFile(tenantId: string): string | null {
        const path = this.resolveConfigPath(tenantId);
        if (!path) return null;
        try {
            return readFileSync(path, "utf8");
        } catch (err) {
            // Removed since it was found.
            if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
            throw err;
        }
    }

    invalidateTenantCache(tenantId: string): void {
        this.tenantConfigCache.delete(tenantId);
    }

    invalidateAllCaches(): void {
        this.tenantConfigCache.clear();
    }

    private loadGlobalConfig(): KmsConfig {
        const globalPath = this.resolveConfigPath();
        if (!globalPath) {
            return defaultConfig();
        }

        const source = "global kms.json";
        try {
            const raw = readFileSync(globalPath, "utf8");
            return parseResolvedKmsConfig(
                parseKmsConfigFile(raw, source, { type: "instance" }),
                source,
                (name) => refusedConfigVariable(name, "global"),
            );
        } catch (error_) {
            // The schema's issues in the message, which the startup shows.
            const issues = validationIssuesOf(error_);
            const err =
                issues.length > 0
                    ? kmsConfigIssuesException(source, issues)
                    : error_;
            this.logger.warn(
                `Failed to read global kms.json at ${globalPath}: ${
                    err instanceof Error ? err.message : String(err)
                }`,
            );
            throw err;
        }
    }

    /**
     * Log every tenant `kms.json` that names a variable it may not use or
     * holds a setting only the global file may hold. Such a file fails to
     * load when the tenant first needs a key, so the operator should hear
     * about it at startup, for example after an upgrade.
     */
    private reportRefusedTenantFiles(): void {
        const configFolder = this.configService.get<string>("CONFIG_FOLDER");
        if (!configFolder || !existsSync(configFolder)) {
            return;
        }
        let tenantIds: string[];
        try {
            tenantIds = readdirSync(resolve(configFolder), {
                withFileTypes: true,
            })
                .filter((entry) => entry.isDirectory())
                .map((entry) => entry.name);
        } catch {
            return;
        }
        for (const tenantId of tenantIds) {
            const path = this.resolveConfigPath(tenantId);
            if (!path) continue;
            try {
                const source = `tenant '${tenantId}' kms.json`;
                const spec = parseKmsConfigFile(
                    readFileSync(path, "utf8"),
                    source,
                    { type: "tenant", tenantId },
                );
                // Before the schema, as when the file is loaded: it may not
                // accept an identifier with a placeholder.
                const reportVariables = (issues: { message: string }[]) =>
                    this.logger.error(
                        `${path} cannot be loaded, so the tenant's key operations fail: ${[...new Set(issues.map((issue) => issue.message))].join("; ")}. The file waits for the operator: rename the variable to one starting with the tenant's prefix, EUDIPLO_<TENANT>__, or replace the placeholder with the value.`,
                    );
                const identifiers = findKmsIdentifierPlaceholderIssues(spec);
                if (identifiers.length > 0) {
                    // Without the schema: it may not accept such an identifier.
                    reportVariables([
                        ...identifiers,
                        ...findRefusedEnvPlaceholderIssues(
                            spec,
                            this.refuseInTenantFile(tenantId),
                        ),
                    ]);
                    continue;
                }
                const raw = parseRawKmsConfig(spec, source);
                const variables = findRefusedEnvPlaceholderIssues(
                    raw,
                    this.refuseInTenantFile(tenantId),
                );
                if (variables.length > 0) {
                    reportVariables(variables);
                    continue;
                }
                // Checked as stored: a path behind a placeholder is the
                // operator's and is checked when the file is loaded, as are
                // request paths, whose baseUrl may be a placeholder.
                const settings = findTenantKmsRestrictionIssues(
                    raw,
                    this.tenantAllowances,
                )
                    .filter(
                        (issue) =>
                            issue.code === "missing_aws_credentials" ||
                            issue.code === "refused_catalogue_setting" ||
                            ((issue.code === "refused_server_file" ||
                                issue.code === "refused_outbound_url") &&
                                !HOLDS_PLACEHOLDER.test(
                                    String(valueAtPath(raw, issue.path)),
                                )),
                    )
                    .map((issue) => issue.message);
                if (settings.length > 0) {
                    this.logger.error(
                        `${path} cannot be loaded, so the tenant's key operations fail: ${settings.join("; ")}. If you did not write these settings, check what the backend loaded or read for this tenant.`,
                    );
                }
            } catch {
                // An invalid file is reported when the tenant loads it.
            }
        }
    }

    private resolveConfigPath(tenantId?: string): string | null {
        const configFolder = this.configService.get<string>("CONFIG_FOLDER");
        if (!configFolder) {
            return null;
        }

        const path = kmsConfigFilePath(configFolder, tenantId);
        return path && existsSync(path) ? path : null;
    }
}

const HOLDS_PLACEHOLDER = /\$\{[A-Z0-9_]+\}/;

/** The issues of a validation exception, else none. */
function validationIssuesOf(error: unknown): ValidationIssue[] {
    const response = (
        error as { getResponse?: () => { errors?: unknown } } | undefined
    )?.getResponse?.();
    return Array.isArray(response?.errors)
        ? (response.errors as ValidationIssue[])
        : [];
}

function defaultConfig(): KmsConfig {
    return {
        defaultProvider: DEFAULT_PROVIDER_ID,
        providers: [
            {
                id: DEFAULT_PROVIDER_ID,
                type: "db",
                description: "Default database provider",
            },
        ],
    };
}

/** A tenant configuration over the global one: a provider with the same `id` replaces. */
export function mergeConfigs(global: KmsConfig, tenant: KmsConfig): KmsConfig {
    const mergedProviders = new Map<string, KmsProviderConfig>();

    for (const provider of global.providers ?? []) {
        mergedProviders.set(provider.id, provider);
    }

    for (const provider of tenant.providers ?? []) {
        mergedProviders.set(provider.id, provider);
    }

    return {
        defaultProvider: tenant.defaultProvider || global.defaultProvider,
        providers: [...mergedProviders.values()],
    };
}
