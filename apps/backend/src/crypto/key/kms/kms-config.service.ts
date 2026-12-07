import { existsSync, readFileSync } from "node:fs";
import {
    kmsHostBoundSetting,
    kmsInstanceSecretRefIssues,
    kmsProviderAssignedTo,
} from "@eudiplo/config-format/kms-catalogue.js";
import type { TenantVariableNamespaces } from "@eudiplo/config-format/secret-policy.js";
import {
    BadRequestException,
    Inject,
    Injectable,
    Logger,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { refusedConfigVariable } from "../../../platform/config/config-variable-scope.js";
import { TENANT_VARIABLE_NAMESPACES } from "../../../platform/secrets/application/tenant-variable-namespaces.js";
import {
    createValidationException,
    type ValidationIssue,
} from "../../../shared/common/zod/zod-schema.util.js";
import { OutboundUrlPolicyService } from "../../../webhook/outbound-url-policy.service.js";
import {
    checkKmsConfig,
    type KmsConfig,
    type KmsProviderConfig,
    kmsConfigIssuesException,
    parseResolvedKmsConfig,
} from "../schemas/kms-config.schema.js";
import { kmsConfigFilePath, parseKmsConfigFile } from "./kms-config-file.js";
import { findKmsIdentifierPlaceholderIssues } from "./kms-identifier-placeholders.js";
import {
    KmsTenantProviderStore,
    type StoredTenantKms,
} from "./kms-tenant-provider.store.js";
import {
    findTenantKmsRestrictionIssues,
    hostBoundProviderIssues,
    kmsHostBoundProviderMessage,
} from "./kms-tenant-restrictions.js";

const DEFAULT_PROVIDER_ID = "db";

/** What one revision of a tenant's own KMS configuration gives; errors are kept too. */
interface TenantKmsSnapshot {
    /** The revision of the stored configuration it was built from. */
    revision: number;
    /**
     * The prefix of the tenant's variables the configuration was resolved
     * with: it changes when a tenant whose ID collided is deleted.
     */
    prefix?: string;
    /** The configuration as stored, placeholders unresolved, or null. */
    file: KmsConfig | null;
    /** The catalogue and the tenant's resolved providers together. */
    config?: KmsConfig;
    /** Why the tenant's providers do not load. */
    configError?: unknown;
    /** IDs of catalogue providers the tenant's own providers hide. */
    hidden: string[];
    /**
     * The tenant's own providers that cannot be used because they hold a
     * host-bound setting, by ID, with the reason (kmsHostBoundProviderMessage).
     */
    blocked: ReadonlyMap<string, string>;
    /**
     * Why the one-time import of the tenant's `kms.json` failed: the tenant
     * then has no providers of its own (KmsTenantFileMigrationService).
     */
    fileImportError?: string;
}

/**
 * Loads, validates and exposes the KMS configuration: the global `kms.json`
 * (the operator's catalogue) and the providers of each tenant's own, which
 * are stored in the database (KmsTenantProviderStore).
 *
 * Centralises `${ENV_VAR}` placeholder resolution so the rest of the KMS
 * code only ever sees a typed, resolved view. The global file is read once
 * at construction time. A tenant's providers are built again whenever the
 * revision of its stored configuration changed, also when another process
 * wrote it.
 *
 * Which variables a configuration may name depends on who can write it (see
 * `config-variable-scope.ts`): the global file is the operator's, a tenant's
 * configuration can be written through the API by that tenant's
 * administrators and resolves only the variables every tenant file may use:
 * the built-in ones and the tenant's own, `EUDIPLO_<TENANT>__…`.
 * The servers of its providers must pass the outbound URL policy of the
 * instance (see `kms-tenant-restrictions.ts`).
 *
 * A tenant provider with a host-bound setting (a `pkcs11` provider, mTLS
 * files, an `aws-kms` provider without credentials) exists only as stored
 * before 11.0 or imported from a 10.x `kms.json`: it is blocked, so key
 * operations on it fail with the reason, while the tenant's other providers
 * keep working. It still hides a catalogue provider with its `id`, so the
 * tenant's key chains never find their keys in another provider until the
 * tenant's own entry is removed.
 */
@Injectable()
export class KmsConfigService {
    private readonly logger = new Logger(KmsConfigService.name);
    private readonly globalConfig: KmsConfig;
    private readonly tenantConfigCache = new Map<string, TenantKmsSnapshot>();
    /** The providers of the global file each tenant may use, by tenant. */
    private readonly catalogueCache = new Map<string, KmsConfig>();

    constructor(
        private readonly configService: ConfigService,
        private readonly outboundUrlPolicy: OutboundUrlPolicyService,
        // Provided by SecretsModule, which KeyModule imports.
        @Inject(TENANT_VARIABLE_NAMESPACES)
        private readonly namespaces: TenantVariableNamespaces,
        private readonly store: KmsTenantProviderStore,
    ) {
        this.globalConfig = this.loadGlobalConfig();
    }

    /**
     * Validate a tenant configuration and resolve its placeholders, as
     * loading the tenant's providers with this content would. Providers with
     * a host-bound setting are left out, unresolved: they are blocked when
     * loaded, and a write refuses them (hostBoundProviderIssues). The
     * `defaultProvider` is kept also when it names one of them, so that a key
     * chain created without a provider fails with the reason rather than
     * landing in another provider.
     *
     * @throws BadRequestException when it is invalid, names a variable that
     * is unset or that a tenant configuration may not use, holds a
     * placeholder in an identifier (findKmsIdentifierPlaceholderIssues), or
     * holds a setting only the global file may hold
     * (findTenantKmsRestrictionIssues).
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
        const { usable, blockedDefault } = withoutHostBoundProviders(input);
        const parsed = parseResolvedKmsConfig(usable, source, refuse);
        const resolved = blockedDefault
            ? { ...parsed, defaultProvider: blockedDefault }
            : parsed;
        const issues = [
            // As resolved: a placeholder may stand for an empty value, which
            // would make an aws-kms provider use the backend's identity.
            ...hostBoundProviderIssues(resolved),
            ...findTenantKmsRestrictionIssues(resolved, (url) =>
                this.outboundUrlPolicy.refusedUrl(url),
            ),
        ];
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

    /** Why the configuration of `tenantId` may not name a variable. */
    private refuseInTenantFile(tenantId: string) {
        const tenant = {
            id: tenantId,
            prefix: this.namespaces.prefix(tenantId),
        };
        return (name: string) =>
            refusedConfigVariable(name, "tenant-kms", tenant);
    }

    async getDefaultProviderId(tenantId?: string): Promise<string> {
        return (
            (await this.getConfig(tenantId)).defaultProvider ||
            DEFAULT_PROVIDER_ID
        );
    }

    async getProviders(tenantId?: string): Promise<KmsProviderConfig[]> {
        return (await this.getConfig(tenantId)).providers;
    }

    /** The global file with every provider, for the instance and the startup. */
    getGlobalConfig(): KmsConfig {
        return this.globalConfig;
    }

    /**
     * The configuration of the tenant: the providers of the global file
     * assigned to it (getCatalogue) and the tenant's own (combineKmsConfigs).
     * Without a tenant, the global file with every provider.
     *
     * @throws why the tenant's providers do not load
     */
    async getConfig(tenantId?: string): Promise<KmsConfig> {
        if (!tenantId) {
            return this.globalConfig;
        }
        return (await this.getTenantSnapshot(tenantId)).config;
    }

    /**
     * The global file, the operator's KMS catalogue, as the tenant sees it:
     * only the providers whose `tenants` list the tenant or that list none.
     * The providers are the global file's objects, so that
     * KmsProviderRegistry still tells them from the tenant's own. Without a
     * tenant, the whole global file. Includes a provider the tenant's own
     * provider of the same `id` hides (combineKmsConfigs).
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
     * assigned to the tenant (its `tenants` do not list it) and that is no
     * provider of the tenant's own. Only for messages about key chains the
     * tenant already has on such a provider: a request that names a new
     * provider gets the answer for an unknown one, so that a tenant does not
     * learn of the providers of others.
     */
    async isUnassignedCatalogueProvider(
        providerId: string,
        tenantId: string,
    ): Promise<boolean> {
        const provider = this.globalConfig.providers.find(
            (candidate) => candidate.id === providerId,
        );
        if (!provider || kmsProviderAssignedTo(provider, tenantId)) {
            return false;
        }
        try {
            const { config, blocked } = await this.getTenantSnapshot(tenantId);
            return (
                !blocked.has(providerId) &&
                !config.providers.some(
                    (candidate) => candidate.id === providerId,
                )
            );
        } catch {
            // The tenant's providers do not load: its reason is the one to give.
            return false;
        }
    }

    /**
     * The tenant's own configuration as stored, placeholders unresolved, or
     * null. Also when its providers do not load, for example because it names
     * a variable it may not use.
     */
    async getTenantFile(tenantId: string): Promise<KmsConfig | null> {
        return (await this.tenantSnapshot(tenantId)).file;
    }

    /**
     * The tenant's own configuration as last loaded by this process, or
     * undefined when it was not loaded or its `kms.json` could not be
     * imported. For synchronous checks that ran
     * getTenantFile just before (KmsSecretReservations).
     */
    loadedTenantFile(tenantId: string): KmsConfig | null | undefined {
        const snapshot = this.tenantConfigCache.get(tenantId);
        // Without the file whose import failed, nothing tells which secrets
        // it names.
        return snapshot?.fileImportError ? undefined : snapshot?.file;
    }

    /**
     * The tenant's configuration together with the stored configuration it
     * was built from, from one read: what a provider ID resolves to and whose
     * the provider is must not come from two states.
     *
     * @throws like getConfig when the tenant's providers do not load
     */
    async getTenantSnapshot(tenantId: string): Promise<{
        config: KmsConfig;
        file: KmsConfig | null;
        blocked: ReadonlyMap<string, string>;
    }> {
        const snapshot = await this.tenantSnapshot(tenantId);
        if (!snapshot.config) throw snapshot.configError;
        return {
            config: snapshot.config,
            file: snapshot.file,
            blocked: snapshot.blocked,
        };
    }

    /**
     * IDs of the catalogue providers assigned to the tenant that one of its
     * own providers hides, because it has the same `id`.
     */
    async hiddenCatalogueProviders(tenantId: string): Promise<string[]> {
        return (await this.tenantSnapshot(tenantId)).hidden;
    }

    /**
     * What the tenant's stored configuration gives, built again when its
     * revision is no longer the one the cached result was built from. The
     * cache is per process, and several processes share the database: a
     * process that did not write the configuration would otherwise keep the
     * provider an ID named before.
     */
    private async tenantSnapshot(tenantId: string): Promise<TenantKmsSnapshot> {
        const prefix = this.namespaces.prefix(tenantId);
        const cached = this.tenantConfigCache.get(tenantId);
        if (cached && cached.prefix === prefix) {
            const revision = await this.store.revision(tenantId);
            if (cached.revision === revision) return cached;
        }
        const stored = await this.store.read(tenantId);
        const snapshot = {
            ...this.loadTenantSnapshot(tenantId, stored),
            prefix,
        };
        this.tenantConfigCache.set(tenantId, snapshot);
        return snapshot;
    }

    private loadTenantSnapshot(
        tenantId: string,
        { revision, config: file, fileImportError }: StoredTenantKms,
    ): TenantKmsSnapshot {
        const catalogue = this.getCatalogue(tenantId);
        if (fileImportError) {
            // Without the providers of the file, a key chain on one whose id
            // a catalogue provider has would find its key there: so every
            // key operation of the tenant fails until the import succeeds or
            // a write replaces it, as when a stored configuration does not
            // load.
            return {
                revision,
                file,
                hidden: [],
                blocked: NONE_BLOCKED,
                fileImportError,
                configError: new BadRequestException(
                    fileImportMessage(tenantId, fileImportError),
                ),
            };
        }
        if (file === null) {
            return {
                revision,
                file,
                config: catalogue,
                hidden: [],
                blocked: NONE_BLOCKED,
            };
        }
        const hidden = hiddenProviderIds(catalogue, file);
        const blocked = new Map<string, string>();
        for (const provider of file.providers) {
            const message = kmsHostBoundProviderMessage(provider, tenantId);
            if (message) blocked.set(provider.id, message);
        }
        try {
            const config = combineKmsConfigs(
                catalogue,
                this.resolveTenantConfig(
                    file,
                    tenantKmsSource(tenantId),
                    tenantId,
                ),
                blocked.keys(),
            );
            return { revision, file, hidden, blocked, config };
        } catch (err) {
            this.logger.warn(
                `Failed to load the KMS providers of tenant '${tenantId}': ${reasonOf(err)}`,
            );
            return { revision, file, hidden, blocked, configError: err };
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
            const config = parseResolvedKmsConfig(
                parseKmsConfigFile(raw, source, { type: "instance" }),
                source,
                (name) => refusedConfigVariable(name, "global"),
            );
            // The instance has no secrets of a tenant to name.
            const named = kmsInstanceSecretRefIssues(config).map((issue) => ({
                ...issue,
                code: "refused_secret_ref",
            }));
            if (named.length > 0) throw kmsConfigIssuesException(source, named);
            return config;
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
     * Log every tenant whose own providers do not load (a variable it may not
     * use, a setting only the global file may hold) or hide a catalogue
     * provider of the same `id`. The first fails the tenant's key operations,
     * the second gives the tenant's key chains its own provider, so the
     * operator should hear about both at startup, for example after an
     * upgrade or a change of the global file.
     */
    async reportTenantProviders(tenantIds: readonly string[]): Promise<void> {
        for (const tenantId of tenantIds) {
            let snapshot: TenantKmsSnapshot;
            try {
                snapshot = await this.tenantSnapshot(tenantId);
            } catch (err) {
                this.logger.error(
                    `The KMS configuration of tenant '${tenantId}' cannot be read: ${reasonOf(err)}`,
                );
                continue;
            }
            this.reportSnapshot(tenantId, snapshot);
        }
    }

    /** Log what {@link reportTenantProviders} reports for one tenant. */
    private reportSnapshot(tenantId: string, snapshot: TenantKmsSnapshot) {
        if (snapshot.fileImportError) {
            this.logger.error(
                fileImportMessage(tenantId, snapshot.fileImportError),
            );
        }
        if (!snapshot.file) return;
        for (const id of snapshot.hidden) {
            this.logger.error(
                snapshot.blocked.has(id)
                    ? `Tenant '${tenantId}' still has its own KMS provider '${id}', which cannot be used since 11.0, and the global kms.json now assigns it a provider with the same id. Remove the tenant's own provider (DELETE or PUT /api/key-chain/providers/config, or the tenant's kms.json) so that the tenant's key chains on '${id}' use the global one.`
                    : `Tenant '${tenantId}' has a KMS provider '${id}' of its own, and the global kms.json assigns it a provider with the same id. The tenant keeps its own provider and does not see the global one. Leave the tenant out of the global provider's tenants, or rename one of the two.`,
            );
        }
        for (const [id, message] of snapshot.blocked) {
            if (!snapshot.hidden.includes(id)) this.logger.error(message);
        }
        if (snapshot.configError) {
            const err = snapshot.configError;
            this.logger.error(
                `The KMS providers of tenant '${tenantId}' cannot be loaded, so the tenant's key operations fail: ${reasonOf(err)}. Correct them with PUT /api/key-chain/providers/config or the tenant's kms.json.`,
            );
        }
    }

    /** Path of the global `kms.json`, or null without one. */
    private resolveConfigPath(): string | null {
        const configFolder = this.configService.get<string>("CONFIG_FOLDER");
        if (!configFolder) {
            return null;
        }

        const path = kmsConfigFilePath(configFolder);
        return path && existsSync(path) ? path : null;
    }
}

/**
 * Why a configuration does not load, with the schema's issues, which the
 * message of a validation exception does not name.
 */
export function reasonOf(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    const issues = validationIssuesOf(error).map((issue) => issue.message);
    const missing = issues.filter((issue) => !message.includes(issue));
    return missing.length > 0 ? `${message}: ${missing.join("; ")}` : message;
}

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

const NONE_BLOCKED: ReadonlyMap<string, string> = new Map();

/**
 * `input` without its providers that hold a host-bound setting, and the
 * `defaultProvider` it names when that is one of them, which is left out too
 * (the schema requires the default to be a provider). Unchanged when it holds
 * none, or is no object with a list of providers.
 */
function withoutHostBoundProviders(input: unknown): {
    usable: unknown;
    blockedDefault?: string;
} {
    const config = input as Partial<KmsConfig> | null;
    if (!Array.isArray(config?.providers)) return { usable: input };
    const usable = config.providers.filter(
        (provider) => !kmsHostBoundSetting(provider),
    );
    if (usable.length === config.providers.length) return { usable: input };
    const blockedDefault = config.providers.some(
        (provider) =>
            provider?.id === config.defaultProvider &&
            kmsHostBoundSetting(provider),
    )
        ? config.defaultProvider
        : undefined;
    const { defaultProvider, ...rest } = config;
    return {
        usable: {
            ...rest,
            ...(blockedDefault ? {} : { defaultProvider }),
            providers: usable,
        },
        blockedDefault,
    };
}

/** The message for a tenant whose `kms.json` could not be imported. */
function fileImportMessage(tenantId: string, reason: string): string {
    return `The KMS providers of tenant '${tenantId}' could not be imported from its kms.json, so the tenant's key operations fail: ${reason}. Correct the file and restart, or set the providers with PUT /api/key-chain/providers/config (DELETE to go on without them).`;
}

/** Where a tenant's own configuration comes from, for messages. */
function tenantKmsSource(tenantId: string): string {
    return `KMS configuration of tenant '${tenantId}'`;
}

/**
 * IDs of `catalogue`'s providers that a provider of `tenant` hides. Two `db`
 * providers do not count: their keys are stored with their key chain, so
 * either one finds them.
 */
export function hiddenProviderIds(
    catalogue: KmsConfig,
    tenant: Pick<KmsConfig, "providers"> | null,
): string[] {
    const own = new Map((tenant?.providers ?? []).map((p) => [p.id, p.type]));
    return catalogue.providers
        .filter(
            (provider) =>
                own.has(provider.id) &&
                !(provider.type === "db" && own.get(provider.id) === "db"),
        )
        .map((provider) => provider.id);
}

/**
 * The catalogue providers a tenant can use and its own together. A tenant
 * provider may not take the `id` of a catalogue provider; where one does
 * (stored before 11.0, or the operator assigned the provider later), the
 * tenant's own provider stays and the catalogue provider is left out, so
 * that key chains never look up their keys in another provider. The
 * tenant's `defaultProvider` wins.
 *
 * @param blocked IDs of the tenant's own providers that cannot be used
 * (host-bound settings): left out of `tenant`, they still hide a catalogue
 * provider with their `id`.
 */
export function combineKmsConfigs(
    catalogue: KmsConfig,
    tenant: KmsConfig,
    blocked: Iterable<string> = [],
): KmsConfig {
    const own = new Set([
        ...(tenant.providers ?? []).map((p) => p.id),
        ...blocked,
    ]);
    return {
        defaultProvider: tenant.defaultProvider || catalogue.defaultProvider,
        providers: [
            ...(catalogue.providers ?? []).filter(
                (provider) => !own.has(provider.id),
            ),
            ...(tenant.providers ?? []),
        ],
    };
}
