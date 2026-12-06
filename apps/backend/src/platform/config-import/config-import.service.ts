import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resourceId } from "@eudiplo/config-format/config-format.js";
import {
    type PlaceholderEscapes,
    resolveConfigVariables,
} from "@eudiplo/config-format/config-values.js";
import {
    NAMESPACES_BY_TENANT_ID,
    type TenantVariableNamespaces,
} from "@eudiplo/config-format/secret-policy.js";
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { tenantConfigFolder } from "../../shared/utils/tenant-config-folder.util.js";
import {
    type ConfigFileScope,
    refusedConfigVariable,
} from "../config/config-variable-scope.js";
import { ConfigMigrationService } from "../config-portability/config-migration.service.js";
import { ConfigOwnershipService } from "../config-portability/config-ownership.service.js";
import { ConfigResourceRegistry } from "../config-portability/config-resource.registry.js";
import type { ConfigDocument } from "../config-portability/config-resource.types.js";
import { TENANT_VARIABLE_NAMESPACES } from "../secrets/application/tenant-variable-namespaces.js";
import { ConfigImportModeService } from "./config-import-mode.service.js";
import { TenantImportOptions } from "./import-options.js";

function resolveValidationSchema(schemaOrDto: unknown): any | undefined {
    if (!schemaOrDto) {
        return undefined;
    }

    const candidate = schemaOrDto as any;
    if (typeof candidate.safeParse === "function") {
        return candidate;
    }

    if (typeof candidate.schema?.safeParse === "function") {
        return candidate.schema;
    }

    return undefined;
}

@Injectable()
export class ConfigImportService {
    private readonly logger = new Logger(ConfigImportService.name);

    constructor(
        private readonly configService: ConfigService,
        private readonly importModeService: ConfigImportModeService,
        @Optional()
        private readonly migrationService?: ConfigMigrationService,
        @Optional()
        private readonly ownershipService?: ConfigOwnershipService,
        @Optional()
        private readonly resourceRegistry?: ConfigResourceRegistry,
        // Provided by SecretsModule, which ConfigImportModule imports.
        @Inject(TENANT_VARIABLE_NAMESPACES)
        private readonly namespaces: TenantVariableNamespaces = NAMESPACES_BY_TENANT_ID,
    ) {}

    /**
     * Import configs for a specific tenant.
     * This is the preferred method when using the orchestrator's tenant-by-tenant approach.
     */
    async importConfigsForTenant<T extends object>(
        tenantId: string,
        options: TenantImportOptions<T>,
    ): Promise<void> {
        const configPath = this.configService.getOrThrow("CONFIG_FOLDER");
        const mode = this.importModeService.resolve();
        if (mode === "disabled") return;
        const updateExisting = mode !== "create";
        const strictConfig = this.configService.get<any>(
            "CONFIG_VARIABLE_STRICT",
        );

        let counter = 0;
        const tenantFolder = tenantConfigFolder(configPath, tenantId);
        // Unreachable after TenantService.setupTenant skipped the tenant.
        if (!tenantFolder) {
            throw new Error(`Tenant ID '${tenantId}' is not a folder name`);
        }
        const path = join(tenantFolder, options.subfolder);

        if (!existsSync(path)) {
            return;
        }

        const files = readdirSync(path);

        for (const file of files) {
            const filePath = join(path, file);

            // Filter by extension if provided
            if (
                options.fileExtension &&
                !file.endsWith(options.fileExtension)
            ) {
                continue;
            }

            try {
                // Load data using custom loader or default JSON loader
                let data: T;
                let portableDocument: ConfigDocument | undefined;
                const resourceKind =
                    options.resourceKind ??
                    this.resourceRegistry?.inferKind(options.resourceType);
                const raw = readFileSync(filePath, "utf8");
                if (
                    resourceKind &&
                    this.migrationService &&
                    file.endsWith(".json")
                ) {
                    const payload = this.replacePlaceholders(
                        JSON.parse(raw),
                        "tenant",
                        "resolve",
                        tenantId,
                    ) as Record<string, unknown>;
                    const upgraded = this.migrationService.upgrade(
                        this.migrationService.documentOfFile(
                            resourceKind,
                            payload,
                            `${options.subfolder}/${file}`,
                        ),
                    );
                    const blocking = upgraded.issues.filter(
                        (issue) => issue.severity !== "warning",
                    );
                    if (blocking.length > 0) {
                        throw new Error(
                            `Configuration migration requires input: ${blocking
                                .map(
                                    (issue) =>
                                        `${issue.path}: ${issue.message}`,
                                )
                                .join("; ")}`,
                        );
                    }
                    if (upgraded.document.kind !== resourceKind)
                        throw new Error(
                            `Expected ${resourceKind} configuration`,
                        );
                    portableDocument = upgraded.document;
                    data = this.migrationService.importerSpec(
                        upgraded.document,
                    ) as T;
                } else if (options.loadData) {
                    data = await Promise.resolve(
                        options.loadData(filePath, tenantId),
                    );
                } else {
                    const payload = JSON.parse(raw);
                    data = payload as T;
                }

                // Replace placeholders like ${ENV_VAR} or ${ENV_VAR:default}
                if (!portableDocument)
                    data = this.replacePlaceholders(
                        data,
                        "tenant",
                        "resolve",
                        tenantId,
                    );

                // Validate if validation schema is provided
                if (options.validationSchema) {
                    const validationResult = await this.validateConfig(
                        filePath,
                        file,
                        data,
                        options.validationSchema,
                        { name: tenantId },
                        options.resourceType,
                        options.formatValidationError,
                    );

                    if (!validationResult.isValid) {
                        throw new Error(
                            `Validation failed for ${options.resourceType} ${file}`,
                        );
                    }

                    data = validationResult.data as T;
                }

                // Check if exists
                const exists = await options
                    .checkExists(tenantId, data, file)
                    .catch(() => false);

                if (
                    exists &&
                    portableDocument &&
                    resourceKind &&
                    this.ownershipService
                ) {
                    const stored = await this.ownershipService.get(
                        tenantId,
                        resourceKind,
                        resourceId(portableDocument),
                    );
                    const incomingGeneration =
                        portableDocument.metadata.generation ?? 1;
                    if (incomingGeneration < stored.generation) {
                        throw new Error(
                            `Stale configuration generation ${incomingGeneration}; stored generation is ${stored.generation}`,
                        );
                    }
                }

                if (exists && !updateExisting) {
                    this.logger.debug(
                        `[${tenantId}] ${options.resourceType} ${file} already exists, skipping`,
                    );
                    continue;
                }

                // Delete existing if force is enabled
                if (exists && updateExisting && options.deleteExisting) {
                    await options.deleteExisting(tenantId, data, file);
                }

                // Process and store item
                await options.processItem(tenantId, data, file);
                if (portableDocument && resourceKind && this.ownershipService) {
                    await this.markFileManaged(
                        tenantId,
                        resourceKind,
                        portableDocument,
                        filePath,
                        raw,
                    );
                }
                counter++;
            } catch (error: any) {
                const reason = error?.message || "Unknown error";
                this.logger.error(
                    `[${tenantId}] Failed to import ${options.resourceType} ${file} (${filePath}): ${reason}`,
                );
                if (strictConfig === "abort") {
                    // Abort the entire import process in strict abort mode
                    throw error;
                }
            }
        }

        if (counter > 0) {
            this.logger.log(
                `[${tenantId}] ${counter} ${options.resourceType}(s) imported`,
            );
        }
    }

    private async markFileManaged(
        tenantId: string,
        kind: import("../config-portability/config-resource.types.js").ConfigResourceKind,
        document: ConfigDocument,
        filePath: string,
        raw: string,
    ): Promise<void> {
        await this.ownershipService!.markApplied({
            tenantId,
            kind,
            resourceId: resourceId(document),
            ownership: "file-managed",
            generation: document.metadata.generation ?? 1,
            source: filePath,
            sourceHash: createHash("sha256").update(raw).digest("hex"),
        });
    }

    /**
     * Recursively replace placeholders of the form ${VAR} or ${VAR:default} in all string properties.
     * ${VAR} -> replaced with process.env.VAR if defined; if undefined and no default given, it fails, or with CONFIG_VARIABLE_STRICT=ignore logs a warning and leaves the placeholder intact.
     * ${VAR:default} -> replaced with env value if defined, otherwise with "default".
     *
     * @param scope where the file lives. It decides which variables the file
     * may name (see config-variable-scope.ts); a file that names another one
     * is rejected, whatever CONFIG_VARIABLE_STRICT says.
     * @param tenantId the tenant whose folder holds the file: its files may
     * name the variables of its prefix, EUDIPLO_<TENANT>__. Required, so that
     * no caller restricts a file to the built-in variables by leaving it out.
     * @param escapes what becomes of the escaped form `$${`. `keep` when
     * the result is planned as a configuration bundle, which reads a file:
     * the escaped form stays, the values filled in are escaped, and a
     * placeholder left unresolved stays one, so that the plan can tell it
     * from text (readDocumentFile). Ignored for a tenant kms.json, which has
     * no escaped form: KmsConfigService reads `$${VAR}` as a `$` and a
     * placeholder, so the policy must see that variable too.
     */
    replacePlaceholders<T>(
        input: T,
        scope: Exclude<ConfigFileScope, "global">,
        escapes: Exclude<PlaceholderEscapes, "none">,
        tenantId: string,
    ): T {
        const configured = this.configService.get<any>(
            "CONFIG_VARIABLE_STRICT",
        );
        const strict =
            configured === true ||
            configured === "true" ||
            configured === "abort" ||
            configured === "skip";
        // A kms.json has no ${VAR:default} form: KmsConfigService keeps it as
        // text, so it must not resolve here either.
        if (scope === "tenant-kms" && holdsDefaultPlaceholder(input)) {
            throw new Error(
                "a kms.json does not support ${VAR:default} placeholders",
            );
        }
        // The resolver reads a variable only for a placeholder it found, so
        // the policy sees exactly the names the file uses.
        // Variable name to the reason it is refused.
        const refused = new Map<string, string>();
        const tenant = {
            id: tenantId,
            prefix: this.namespaces.prefix(tenantId),
        };
        const env = new Proxy(process.env, {
            get: (target, name) => {
                if (typeof name !== "string") return undefined;
                const reason = refusedConfigVariable(name, scope, tenant);
                if (reason === undefined) return target[name];
                refused.set(name, reason);
                return undefined;
            },
        });
        const result = resolveConfigVariables(
            input,
            env,
            scope === "tenant-kms" ? "none" : escapes,
        );
        const missing = result.issues
            // A refused variable reads as unset; it is reported as refused.
            .filter((issue) => !refused.has(issue.variable))
            .map((issue) => `${issue.path}: ${issue.message}`);
        // A refused variable fails the file in every mode, a missing one only
        // in strict mode. Both are named at once, so one start shows all.
        if (!strict) for (const message of missing) this.logger.warn(message);
        if (refused.size > 0 || (strict && missing.length > 0))
            throw new Error(
                [...refused.values(), ...(strict ? missing : [])].join("; "),
            );
        return result.value;
    }

    /**
     * Validate configuration against a Zod schema or parse-capable DTO.
     */
    async validateConfig<T extends object>(
        filePath: string,
        file: string,
        payload: any,
        schemaOrDto: any,
        tenant: { name: string },
        resourceType: string,
        formatError?: (error: unknown) => any,
    ): Promise<{ isValid: boolean; data: T }> {
        const schema = resolveValidationSchema(schemaOrDto);
        if (!schema) {
            throw new Error(
                `Validation requested for ${resourceType} ${file} (${filePath}) but no Zod schema was provided`,
            );
        }

        const parsed = schema.safeParse(payload) as
            | { success: true; data: T }
            | { success: false; error: any };

        if (!parsed.success) {
            const formatter =
                formatError ||
                ((error: unknown) => {
                    if (
                        error &&
                        typeof error === "object" &&
                        "path" in error &&
                        "message" in error
                    ) {
                        return error;
                    }
                    return { message: "Invalid config" };
                });

            this.logger.error(
                { errors: parsed.error.issues.map(formatter) },
                `[${tenant.name}] Validation failed for ${resourceType} ${file} (${filePath})`,
            );

            return { isValid: false, data: payload };
        }

        return { isValid: true, data: parsed.data as T };
    }

    /**
     * Extract nested error messages from validation errors
     */
    extractErrorMessages(error: unknown): string[] {
        if (
            error &&
            typeof error === "object" &&
            "message" in error &&
            typeof (error as { message?: unknown }).message === "string"
        ) {
            return [(error as { message: string }).message];
        }

        return ["Invalid config"];
    }

    formatNestedValidationError(error: unknown): string {
        return this.extractErrorMessages(error).join(", ");
    }
}

/** Whether a string inside `value` holds a `${VAR:default}` placeholder. */
function holdsDefaultPlaceholder(value: unknown): boolean {
    if (typeof value === "string") return /\$\{[A-Z0-9_]+:/.test(value);
    if (Array.isArray(value)) return value.some(holdsDefaultPlaceholder);
    if (value && typeof value === "object")
        return Object.values(value).some(holdsDefaultPlaceholder);
    return false;
}
