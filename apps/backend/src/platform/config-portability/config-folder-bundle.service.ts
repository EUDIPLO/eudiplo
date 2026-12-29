import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import {
    isRetiredConfigIssue,
    normalizeDocument,
    RETIRED_TENANT_FOLDER_FILES,
    resourceId,
    schemaUrl,
    serializeDocument,
} from "@eudiplo/config-format/config-format.js";
import { readConfigFileValues } from "@eudiplo/config-format/config-values.js";
import { secretFieldReferences } from "@eudiplo/config-format/secret-fields.js";
import {
    compareCodePoints,
    imageContentType,
    isTenantFolderImage,
    TENANT_FOLDER_IMAGES,
    TENANT_FOLDER_RESOURCES,
    TENANT_FOLDER_TENANT,
    type TenantFolderResource,
} from "@eudiplo/config-format/tenant-folder.js";
import {
    BadRequestException,
    ConflictException,
    Injectable,
    Logger,
    NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { findKmsIdentifierPlaceholderIssues } from "../../crypto/key/kms/kms-identifier-placeholders.js";
import { tenantConfigFolder } from "../../shared/utils/tenant-config-folder.util.js";
import { ConfigImportService } from "../config-import/config-import.service.js";
import {
    ConfigImportOrchestratorService,
    formatBlockingIssue,
} from "../config-import/config-import-orchestrator.service.js";
import { ConfigBundleService } from "./config-bundle.service.js";
import { ConfigBundleApplyService } from "./config-bundle-apply.service.js";
import {
    BareConfigFileError,
    ConfigMigrationService,
} from "./config-migration.service.js";
import { ConfigResourceRegistry } from "./config-resource.registry.js";
import type {
    ConfigBundle,
    ConfigBundleAsset,
    ConfigDocument,
    ConfigImportMode,
    ConfigImportPlan,
    ConfigMigrationIssue,
    ConfigResourceKind,
} from "./config-resource.types.js";
import { generatedSecretsOf } from "./generated-secrets.js";
import { CLIENT_MANAGED_BY_IDENTITY_PROVIDER } from "./idp-managed-clients.js";

/**
 * Body of the `400` that the reattach endpoints answer when a file of the
 * tenant folder cannot be imported. The startup import logs its `message` as
 * "Failed to import tenant".
 */
interface ConfigFolderInvalidFile {
    /**
     * `<file>: <reason>`; for blocking issues, each as the startup import
     * logs it: `<code> in <kind>/<id> at <path>: <message>`.
     */
    message: string;
    /** The file, relative to the tenant folder, with `/` separators. */
    file: string;
    /**
     * The blocking issues of the file, as the plan of a bundle reports them
     * for a document: the migration's required inputs or validation errors,
     * each naming the resource; one `BARE_CONFIG_FILE` issue for a file
     * without the document envelope; else one `CONFIG_FILE_INVALID` issue
     * with the reason, for a file that is no JSON, holds another resource
     * kind or has an unresolved placeholder.
     */
    issues: ConfigMigrationIssue[];
}

/**
 * Every file of the folder that cannot be imported, so that the operator
 * fixes them all before the next start instead of one per start. `file` and
 * `issues` are those of the first of them, kept for callers of the answer
 * that names one file; `message` names every file.
 */
interface ConfigFolderInvalidResponse extends ConfigFolderInvalidFile {
    errorCode: "CONFIG_FOLDER_INVALID";
    /** Every file that cannot be imported, in the order they were read. */
    files: ConfigFolderInvalidFile[];
}

/** A file whose migration stopped with required inputs or errors. */
class BlockingIssuesError extends Error {
    constructor(readonly issues: ConfigMigrationIssue[]) {
        super(issues.map(formatBlockingIssue).join("; "));
    }
}

@Injectable()
export class ConfigFolderBundleService {
    private readonly logger = new Logger(ConfigFolderBundleService.name);

    constructor(
        private readonly configService: ConfigService,
        private readonly configImportService: ConfigImportService,
        private readonly migrationService: ConfigMigrationService,
        private readonly resourceRegistry: ConfigResourceRegistry,
        private readonly applyService: ConfigBundleApplyService,
        orchestrator: ConfigImportOrchestratorService,
        private readonly bundleService: ConfigBundleService,
    ) {
        orchestrator.registerPortableRunner(
            "versioned folder plan/apply",
            (tenantId, mode) => this.applyTenantFolder(tenantId, mode),
        );
    }

    async applyTenantFolder(
        tenantId: string,
        mode: ConfigImportMode,
    ): Promise<void> {
        const tenantRoot = tenantConfigFolder(
            this.configService.getOrThrow<string>("CONFIG_FOLDER"),
            tenantId,
        );
        // Unreachable after TenantService.setupTenant skipped the tenant.
        if (!tenantRoot) {
            throw new Error(`Tenant ID '${tenantId}' is not a folder name`);
        }
        const bundle = this.buildBundle(tenantId, tenantRoot);
        const source = folderSource(tenantRoot);
        let plan: ConfigImportPlan;
        try {
            plan = await this.applyService.apply(
                tenantId,
                bundle,
                mode,
                source,
            );
        } catch (error) {
            this.warnGeneratedSecrets(tenantId, generatedSecretsOf(error));
            throw error;
        }
        this.warnGeneratedSecrets(tenantId, plan.generatedSecrets);
        for (const issue of (plan.issues ?? []).filter(
            (issue) =>
                isRetiredConfigIssue(issue) ||
                issue.code === "WALLET_UNIT_NOT_FOLLOWED",
        )) {
            this.logger.warn(`[${tenantId}] ${issue.message}`);
        }
        for (const item of plan.items) {
            if (item.action !== "skip") continue;
            for (const issue of item.issues) {
                if (
                    issue.code === "RESOURCE_DETACHED" ||
                    issue.code === "STALE_GENERATION" ||
                    issue.code === "KEY_CHAIN_ID_RESERVED" ||
                    issue.code === CLIENT_MANAGED_BY_IDENTITY_PROVIDER
                ) {
                    this.logger.warn(
                        `[${tenantId}] Skipped ${item.kind} '${item.id}' (${issue.code}): ${issue.message}`,
                    );
                }
            }
        }
        const counts = plan.items.reduce<Record<string, number>>(
            (result, item) => {
                result[item.action] = (result[item.action] ?? 0) + 1;
                return result;
            },
            {},
        );
        this.logger.log(
            `[${tenantId}] Startup config ${mode} completed: ${
                Object.entries(counts)
                    .map(([action, count]) => `${count} ${action}`)
                    .join(", ") || "no resources"
            }`,
        );
    }

    /**
     * A startup import has no caller to return generated secrets to. Name each
     * client, never its secret, and say how to get a secret that can be read.
     */
    private warnGeneratedSecrets(
        tenantId: string,
        generatedSecrets: ConfigImportPlan["generatedSecrets"],
    ): void {
        for (const { id } of generatedSecrets ?? []) {
            this.logger.warn(
                `[${tenantId}] Client '${id}' got a generated secret ("secret": "!generate"), which a startup import does not show. To get a new secret, reattach the client: POST /api/config-bundles/resources/Client/${id}/reattach/plan, then /reattach with the plan's fingerprint, or "Apply from file" under Settings > Config Portability.`,
            );
        }
    }

    /** Plans resetting one resource to its version in the startup config folder. */
    async planReattach(
        tenantId: string,
        kind: ConfigResourceKind,
        id: string,
    ): Promise<ConfigImportPlan> {
        const { bundle, source } = this.resourceBundle(tenantId, kind, id);
        return this.bundleService.plan(tenantId, bundle, "upsert", source, {
            reattach: true,
        });
    }

    /**
     * Applies the folder version of one resource and makes it file-managed
     * again, discarding changes made through the API or UI.
     */
    async reattach(
        tenantId: string,
        kind: ConfigResourceKind,
        id: string,
        planFingerprint: string,
        callerRoles?: readonly string[],
    ): Promise<ConfigImportPlan> {
        const { bundle, source } = this.resourceBundle(tenantId, kind, id);
        return this.applyService.apply(
            tenantId,
            bundle,
            "upsert",
            source,
            planFingerprint,
            { reattach: true, callerRoles },
        );
    }

    private resourceBundle(
        tenantId: string,
        kind: ConfigResourceKind,
        id: string,
    ): { bundle: ConfigBundle; source: string } {
        const configFolder = this.configService.get<string>("CONFIG_FOLDER");
        if (!configFolder) {
            throw new ConflictException(
                "No CONFIG_FOLDER is configured, so there is no file version to reattach to.",
            );
        }
        const tenantRoot = tenantConfigFolder(configFolder, tenantId);
        if (!tenantRoot) {
            throw new ConflictException(
                `Tenant ID '${tenantId}' is not a folder name, so it has no config folder to reattach to.`,
            );
        }
        // Only the files of the requested kind, so a file of another kind
        // that does not import does not block this reattach. The plan checks
        // references against the database, not against other folder files.
        const full = this.collectBundle(
            tenantId,
            tenantRoot,
            kind === "Tenant"
                ? [TENANT_FOLDER_TENANT]
                : TENANT_FOLDER_RESOURCES.filter(
                      (resource) => resource.kind === kind,
                  ),
        );
        const index = full.documents.findIndex(
            (document) =>
                normalizeDocument(document).kind === kind &&
                // The document is a file; the request names the stored ID.
                readConfigFileValues(resourceId(document)).value === id,
        );
        if (index === -1) {
            throw new NotFoundException(
                `${kind} '${id}' is not defined in the config folder for tenant '${tenantId}'.`,
            );
        }
        const document = full.documents[index];
        // Only carry the images this document references, so other assets keep their current content.
        const referenced = new Set<string>();
        const collect = (value: unknown): void => {
            if (typeof value === "string") referenced.add(value);
            else if (Array.isArray(value)) value.forEach(collect);
            else if (value && typeof value === "object")
                Object.values(value).forEach(collect);
        };
        collect(document.spec);
        const assets = full.assets.filter((asset) =>
            referenced.has(asset.path.replace(/^images\//, "")),
        );
        const paths = new Set(assets.map((asset) => asset.path));
        return {
            source: folderSource(tenantRoot),
            bundle: {
                manifest: {
                    ...full.manifest,
                    resources: [full.manifest.resources[index]],
                    assets: full.manifest.assets.filter((asset) =>
                        paths.has(asset.path),
                    ),
                },
                documents: [document],
                assets,
            },
        };
    }

    buildBundle(tenantId: string, tenantRoot: string): ConfigBundle {
        const bundle = this.collectBundle(
            tenantId,
            tenantRoot,
            TENANT_FOLDER_RESOURCES,
        );
        // Files of retired kinds, such as registrar.json of 9.x, are skipped
        // with a warning that the plan reports.
        for (const { file, issue } of RETIRED_TENANT_FOLDER_FILES) {
            if (existsSync(join(tenantRoot, file))) {
                bundle.manifest.warnings.push({ ...issue });
            }
        }
        return bundle;
    }

    private collectBundle(
        tenantId: string,
        tenantRoot: string,
        folderResources: readonly TenantFolderResource[],
    ): ConfigBundle {
        const documents: ConfigDocument[] = [];
        const warnings: ConfigMigrationIssue[] = [];
        const invalid: ConfigFolderInvalidFile[] = [];
        let firstError: unknown;

        for (const resource of folderResources) {
            for (const filePath of this.resourceFiles(tenantRoot, resource)) {
                try {
                    const { document, issues } = this.loadResourceDocument(
                        tenantId,
                        resource,
                        filePath,
                    );
                    documents.push(document);
                    warnings.push(...issues);
                } catch (error) {
                    // Read on: the operator fixes every file in one go.
                    firstError ??= error;
                    invalid.push(invalidFile(tenantRoot, filePath, error));
                }
            }
        }
        if (invalid.length > 0) throw invalidFolder(invalid, firstError);

        const assets = this.loadAssets(tenantRoot);
        const resources = documents.map((document) => ({
            kind: document.kind,
            id: resourceId(document),
            $schema: schemaUrl(document.kind),
            path: this.documentPath(tenantRoot, document),
            sha256: sha256(JSON.stringify(serializeDocument(document))),
            ownership: "file-managed" as const,
            generation: document.metadata.generation ?? 1,
        }));
        return {
            manifest: {
                format: "eudiplo.config-bundle",
                formatVersion: 2,
                sourceVersion: "startup-folder",
                exportedAt: new Date(0).toISOString(),
                tenant: tenantId,
                resources,
                assets: assets.map(({ path, contentType, sha256: hash }) => ({
                    path,
                    contentType,
                    sha256: hash,
                })),
                requirements: [],
                warnings,
            },
            documents: documents.map((document) => serializeDocument(document)),
            assets,
        };
    }

    private loadResourceDocument(
        tenantId: string,
        resource: TenantFolderResource,
        filePath: string,
    ): { document: ConfigDocument; issues: ConfigMigrationIssue[] } {
        const rawPayload = this.secretFieldReferencesOf(
            tenantId,
            resource.kind,
            parseJsonFile(filePath),
        ) as ReturnType<typeof parseJsonFile>;
        // Bare and as a document, so that neither form hides one. Checked
        // before the placeholders, and reported with their errors, so that
        // one of them does not hide the other.
        const identifiers =
            resource.kind === "KmsConfig"
                ? [
                      rawPayload,
                      (rawPayload as { spec?: unknown } | null)?.spec,
                  ].flatMap((config) =>
                      findKmsIdentifierPlaceholderIssues(config),
                  )
                : [];
        // Filled in, but still a file: the plan reads the escaped form as
        // stored text. An unset variable fails the file here.
        let resolvedPayload: Record<string, unknown>;
        try {
            resolvedPayload = this.configImportService.replacePlaceholders(
                rawPayload,
                resource.kind === "KmsConfig" ? "tenant-kms" : "tenant",
                "keep",
                tenantId,
            );
        } catch (error) {
            if (identifiers.length === 0) throw error;
            throw new Error(
                [
                    ...identifiers.map((issue) => issue.message),
                    error instanceof Error ? error.message : String(error),
                ].join("; "),
            );
        }
        if (identifiers.length > 0) {
            throw new Error(
                identifiers.map((issue) => issue.message).join("; "),
            );
        }
        // A tenant kms.json keeps its placeholders, as the API stores and
        // shows it: KmsConfigService resolves them when the file is loaded.
        // Resolved here, the plan would show the variables' values and the
        // apply would write them to the file. Resolving above still refuses
        // the variables the file may not use.
        const payload =
            resource.kind === "KmsConfig" ? rawPayload : resolvedPayload;
        const fileName = filePath.split(/[\\/]/).pop()!;
        const input = this.migrationService.documentOfFile(
            resource.kind,
            payload,
            "file" in resource
                ? resource.file
                : `${resource.directory}/${fileName}`,
        );
        const result = this.migrationService.upgradeFile(input);
        if (result.document.kind !== resource.kind) {
            throw new Error(
                `contains ${result.document.kind}, expected ${resource.kind}`,
            );
        }
        const blocking = result.issues.filter(
            (issue) => issue.severity !== "warning",
        );
        if (blocking.length > 0) {
            const owner = {
                kind: result.document.kind,
                id: this.ownerId(result.document, fileName),
            };
            throw new BlockingIssuesError(
                blocking.map((issue) => ({ ...issue, resource: owner })),
            );
        }
        return { document: result.document, issues: result.issues };
    }

    /**
     * A file's document with each whole `${NAME}` of a secret field read as
     * the secret reference `${env:NAME}`, before its placeholders are filled
     * in: a secret field reads its variable when it is used, and the value is
     * never stored (secretFieldReferences).
     *
     * @throws Error naming each `${NAME:default}` in a secret field, which has
     * no default
     */
    private secretFieldReferencesOf(
        tenantId: string,
        kind: ConfigResourceKind,
        payload: unknown,
    ): unknown {
        const spec = (payload as { spec?: unknown } | null)?.spec;
        if (spec === undefined) return payload;
        const read = secretFieldReferences(kind, spec, {
            type: "tenant",
            tenantId,
        });
        if (read.issues.length > 0)
            throw new Error(
                read.issues
                    .map((issue) => `spec.${issue.path}: ${issue.message}`)
                    .join("; "),
            );
        return read.spec === spec
            ? payload
            : { ...(payload as object), spec: read.spec };
    }

    /**
     * The ID of the plan item a bundle would report for a file's document;
     * a document without one is named after its file.
     */
    private ownerId(document: ConfigDocument, fileName: string): string {
        return (
            documentId(document) ??
            this.resourceRegistry.get(document.kind).singletonId ??
            fileName.replace(/\.json$/i, "")
        );
    }

    private resourceFiles(
        tenantRoot: string,
        resource: TenantFolderResource,
    ): string[] {
        if ("file" in resource) {
            const path = join(tenantRoot, resource.file);
            return existsSync(path) ? [path] : [];
        }
        const directory = join(tenantRoot, resource.directory);
        if (!existsSync(directory)) {
            return [];
        }
        return readdirSync(directory, { withFileTypes: true })
            .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
            .map((entry) => join(directory, entry.name))
            .sort(compareCodePoints);
    }

    private loadAssets(tenantRoot: string): ConfigBundleAsset[] {
        const directory = join(tenantRoot, TENANT_FOLDER_IMAGES);
        if (!existsSync(directory)) {
            return [];
        }
        return readdirSync(directory, { withFileTypes: true })
            .filter(
                (entry) => entry.isFile() && isTenantFolderImage(entry.name),
            )
            .map((entry) => {
                const data = readFileSync(join(directory, entry.name));
                return {
                    path: `${TENANT_FOLDER_IMAGES}/${entry.name}`,
                    contentType: imageContentType(entry.name),
                    sha256: sha256(data),
                    data: data.toString("base64"),
                };
            })
            .sort((left, right) => compareCodePoints(left.path, right.path));
    }

    private documentPath(tenantRoot: string, document: ConfigDocument): string {
        const definition = [
            TENANT_FOLDER_TENANT,
            ...TENANT_FOLDER_RESOURCES,
        ].find((candidate) => candidate.kind === document.kind)!;
        if ("file" in definition) {
            return definition.file;
        }
        return `${definition.directory}/${resourceId(document)}.json`;
    }
}

/**
 * Files of the tenant folder cannot be imported. The operator fixes them, so
 * the API answers `400`, not `500`; the startup import logs the message.
 */
function invalidFolder(
    invalid: ConfigFolderInvalidFile[],
    cause: unknown,
): BadRequestException {
    const response: ConfigFolderInvalidResponse = {
        errorCode: "CONFIG_FOLDER_INVALID",
        ...invalid[0],
        message: invalid.map(({ message }) => message).join(" | "),
        files: invalid,
    };
    return new BadRequestException(response, { cause });
}

function invalidFile(
    tenantRoot: string,
    filePath: string,
    error: unknown,
): ConfigFolderInvalidFile {
    const file = relative(tenantRoot, filePath).split(sep).join("/");
    const invalid = (
        reason: string,
        issues: ConfigMigrationIssue[],
    ): ConfigFolderInvalidFile => ({
        message: `${file}: ${reason}`,
        file,
        issues,
    });
    // Its message names the file, which the response names already.
    if (error instanceof BareConfigFileError)
        return invalid(error.issue.message, [error.issue]);
    const reason = error instanceof Error ? error.message : String(error);
    return invalid(
        reason,
        error instanceof BlockingIssuesError
            ? error.issues
            : [
                  {
                      severity: "error",
                      code: "CONFIG_FILE_INVALID",
                      path: "",
                      message: reason,
                  },
              ],
    );
}

/**
 * The parser's message quotes an excerpt of the file, which may be a key or a
 * secret, and the reason reaches API callers, so it is not repeated.
 */
function parseJsonFile(filePath: string): Record<string, unknown> {
    let text: string;
    try {
        text = readFileSync(filePath, "utf8");
    } catch {
        throw new Error("cannot be read");
    }
    try {
        return JSON.parse(text) as Record<string, unknown>;
    } catch {
        throw new Error("is not valid JSON");
    }
}

function documentId(document: ConfigDocument): string | undefined {
    try {
        return resourceId(document);
    } catch {
        return undefined;
    }
}

function folderSource(tenantRoot: string): string {
    return `folder:${tenantRoot}`;
}

function sha256(value: string | Buffer): string {
    return createHash("sha256").update(value).digest("hex");
}
