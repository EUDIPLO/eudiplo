import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
    acceptsBareConfigFile,
    bareConfigFileIssue,
    bareDocument,
    type ConfigResourceKind,
    isConfigDocument,
    migrateDocument,
    RETIRED_TENANT_FOLDER_FILES,
    serializeDocument,
} from "@eudiplo/config-format/config-format.js";
import { validateConfigDocument } from "@eudiplo/config-format/config-validator.js";
import { resolveConfigVariables } from "@eudiplo/config-format/config-values.js";
import {
    kmsCatalogueIssues,
    kmsTenantFileHostBoundIssues,
    kmsInstanceSecretRefIssues,
    kmsTenantFileTenantsIssues,
} from "@eudiplo/config-format/kms-catalogue.js";
import {
    invalidDestinationsMessage,
    readDestinations,
} from "@eudiplo/config-format/secret-destinations.js";
import {
    kmsNamedSecrets,
    secretFieldValues,
} from "@eudiplo/config-format/secret-fields.js";
import {
    type SecretPolicy,
    secretSourceIdentity,
} from "@eudiplo/config-format/secret-policy.js";
import { compareCodePoints } from "@eudiplo/config-format/tenant-folder.js";
import {
    TenantVariableNamespaceRegistry,
    tenantVariableAllowed,
    tenantVariablePrefix,
    tenantVariableRefusal,
} from "@eudiplo/config-format/tenant-placeholders.js";
import type { ErrorObject, ValidateFunction } from "ajv";
import Ajv2020Module from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import {
    filePointer,
    readSecretFieldPlaceholders,
    specOf,
} from "../secret-fields.js";
import { CLI_VALIDATED_REGISTRY, kindForSchemaFile } from "./registry.js";
import {
    type FileSecretField,
    secretReferenceIssues,
} from "./secret-policy.js";
import type {
    DirectoryResourceDefinition,
    FixedFileResourceDefinition,
    TenantValidationResult,
    ValidationIssue,
} from "./types.js";

async function discoverTenantDirectories(rootPath: string): Promise<string[]> {
    const entries = await readdir(rootPath, { withFileTypes: true });
    return entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort(compareCodePoints);
}

export async function validateTenantsRoot(
    rootPath: string,
    schemas: Map<string, Record<string, unknown>>,
    env: NodeJS.ProcessEnv,
    options: TenantValidationOptions = {},
): Promise<TenantValidationResult[]> {
    if (!existsSync(rootPath)) {
        throw new Error(`Configuration root not found: ${rootPath}`);
    }

    const tenantIds = await discoverTenantDirectories(rootPath);
    // As the backend, two tenants whose IDs map to one prefix get none.
    const namespaces = new TenantVariableNamespaceRegistry().load(tenantIds);
    const results: TenantValidationResult[] = [];
    for (const tenantId of tenantIds) {
        const prefix = tenantVariablePrefix(tenantId);
        const other = namespaces.sharingPrefix(tenantId);
        const sharing = other === undefined ? [] : [other];
        const result = await validateTenantDirectory(
            join(rootPath, tenantId),
            tenantId,
            schemas,
            env,
            { ...options, sharedPrefix: sharing.length > 0 },
        );
        if (sharing.length > 0) {
            result.errors.unshift({
                file: tenantId,
                message: `The tenant IDs ${[tenantId, ...sharing].join(" and ")} map to the same variable prefix ${prefix}, so neither can name environment variables; rename one of the tenant folders`,
            });
            result.valid = false;
        }
        results.push(result);
    }
    return results;
}

export interface TenantValidationOptions {
    /**
     * Report `${VAR}` placeholders without a value in `unresolved` instead of
     * as errors, and validate the file with the placeholder text in place.
     * `config plan`/`import` use this: the server reports them as
     * SECRET_REQUIRED, so a freshly exported folder can still be planned.
     */
    allowUnresolvedPlaceholders?: boolean;
    /**
     * Check the variables the placeholders name as the backend does when it
     * loads the folder from CONFIG_FOLDER ({@link checkFolderVariable}).
     * `config tenant validate` uses this; `config plan`/`import` do not,
     * because the CLI fills a folder sent to the API from `--allow-env`.
     */
    folderVariablePolicy?: boolean;
    /**
     * Whether another tenant folder maps to the same variable prefix: the
     * tenant then has no variables of its own.
     */
    sharedPrefix?: boolean;
    /**
     * The grants of the instance's secret policy, read with
     * `readSecretPolicy` (`readSecretPolicy("{}")` without a policy file):
     * check every secret reference in a secret field against them, as the
     * backend does when it stores the resource. Without it secret
     * references are not checked.
     */
    secretPolicy?: SecretPolicy;
}

export async function validateTenantDirectory(
    tenantPath: string,
    tenantId: string,
    schemas: Map<string, Record<string, unknown>>,
    env: NodeJS.ProcessEnv,
    options: TenantValidationOptions = {},
): Promise<TenantValidationResult> {
    if (!existsSync(tenantPath)) {
        throw new Error(`Tenant directory not found: ${tenantPath}`);
    }

    const state: TenantValidationState = {
        getValidator: createValidatorFactory(schemas),
        env,
        errors: [],
        unresolved: [],
        warnings: [],
        allowUnresolvedPlaceholders: options.allowUnresolvedPlaceholders,
        folderVariablePolicy: options.folderVariablePolicy,
        tenantPrefix: options.sharedPrefix
            ? undefined
            : tenantVariablePrefix(tenantId),
        tenantId,
        secretPolicy: options.secretPolicy,
        secretFields: [],
        kmsSecrets: new Set(),
        secretSources: new Map(),
        secretDocuments: [],
        resourceCounts: {},
        files: 0,
    };

    for (const entry of CLI_VALIDATED_REGISTRY) {
        if (entry.kind === "file") {
            await validateFixedFileEntry(tenantPath, entry, state);
        } else {
            await validateDirectoryEntry(tenantPath, entry, state);
        }
    }
    if (state.secretPolicy)
        state.errors.push(
            ...secretReferenceIssues(
                state.secretFields,
                state.secretPolicy,
                state.kmsSecrets,
                state.secretSources,
            ),
            ...kmsReservedSecretSources(state),
        );
    // Files of retired kinds are skipped on import, with this warning.
    const warnings: ValidationIssue[] = [
        ...RETIRED_TENANT_FOLDER_FILES.filter(({ file }) =>
            existsSync(join(tenantPath, file)),
        ).map(({ file, issue }) => ({ file, message: issue.message })),
        ...state.warnings,
    ];

    return {
        id: tenantId,
        valid: state.errors.length === 0,
        files: state.files,
        errors: state.errors,
        warnings,
        ...(options.allowUnresolvedPlaceholders
            ? { unresolved: state.unresolved }
            : {}),
        resourceCounts: state.resourceCounts,
    };
}

interface TenantValidationState {
    getValidator: (schemaFile: string) => ValidateFunction;
    env: NodeJS.ProcessEnv;
    errors: ValidationIssue[];
    unresolved: ValidationIssue[];
    warnings: ValidationIssue[];
    allowUnresolvedPlaceholders?: boolean;
    folderVariablePolicy?: boolean;
    /** `EUDIPLO_<TENANT>__`, or undefined when the tenant has none. */
    tenantPrefix?: string;
    tenantId: string;
    secretPolicy?: SecretPolicy;
    /** The secret fields of the valid files, checked once all are read. */
    secretFields: FileSecretField[];
    /** The secrets kms.json names, which other fields may not name. */
    kmsSecrets: Set<string>;
    /**
     * The sources the folder's secret documents read, by identity, with the
     * ID of the secret: other fields may name them only by that ID.
     */
    secretSources: Map<string, string>;
    /** The secret documents that read a source, for the kms.json check. */
    secretDocuments: { file: string; id: string; source: string }[];
    resourceCounts: Record<string, number>;
    files: number;
}

function createValidatorFactory(
    schemas: Map<string, Record<string, unknown>>,
): (schemaFile: string) => ValidateFunction {
    const ajv = new Ajv2020Module.default({ allErrors: true, strict: false });
    addFormatsModule.default(
        ajv as Parameters<typeof addFormatsModule.default>[0],
    );
    for (const [schemaFile, schema] of schemas) {
        ajv.addSchema(schema, schemaFile);
    }
    const validators = new Map<string, ValidateFunction>();
    return (schemaFile: string): ValidateFunction => {
        const cached = validators.get(schemaFile);
        if (cached) {
            return cached;
        }
        const schema = schemas.get(schemaFile);
        if (!schema) {
            throw new Error(`No bundled schema found for "${schemaFile}".`);
        }
        const schemaId =
            typeof schema.$id === "string" ? schema.$id : undefined;
        const validator =
            (schemaId ? ajv.getSchema(schemaId) : undefined) ??
            ajv.compile(schema);
        validators.set(schemaFile, validator);
        return validator;
    };
}

async function validateFixedFileEntry(
    tenantPath: string,
    entry: FixedFileResourceDefinition,
    state: TenantValidationState,
): Promise<void> {
    const filePath = join(tenantPath, entry.file);
    if (!existsSync(filePath)) {
        if (entry.required) {
            state.errors.push({
                file: entry.file,
                message: `Missing required ${entry.resourceType} file`,
            });
        }
        return;
    }

    state.files += 1;
    await recordValidationOutcome(
        filePath,
        entry.file,
        entry.resourceType,
        entry.schemaFile,
        state,
    );
}

async function validateDirectoryEntry(
    tenantPath: string,
    entry: DirectoryResourceDefinition,
    state: TenantValidationState,
): Promise<void> {
    const directoryPath = join(tenantPath, entry.subfolder);
    if (!existsSync(directoryPath)) {
        return;
    }

    const dirEntries = (await readdir(directoryPath, { withFileTypes: true }))
        .filter(
            (dirEntry) => dirEntry.isFile() && dirEntry.name.endsWith(".json"),
        )
        .sort((left, right) => compareCodePoints(left.name, right.name));

    for (const dirEntry of dirEntries) {
        const relativeFile = `${entry.subfolder}/${dirEntry.name}`;
        const filePath = join(directoryPath, dirEntry.name);
        state.files += 1;
        await recordValidationOutcome(
            filePath,
            relativeFile,
            entry.resourceType,
            entry.schemaFile,
            state,
        );
    }
}

async function recordValidationOutcome(
    filePath: string,
    relativeFile: string,
    resourceType: string,
    schemaFile: string,
    state: TenantValidationState,
): Promise<void> {
    const isValid = await validateResourceFile(
        filePath,
        relativeFile,
        schemaFile,
        state,
    );
    if (isValid) {
        state.resourceCounts[resourceType] =
            (state.resourceCounts[resourceType] ?? 0) + 1;
    }
}

async function validateResourceFile(
    filePath: string,
    relativeFile: string,
    schemaFile: string,
    state: TenantValidationState,
): Promise<boolean> {
    const { errors, getValidator } = state;
    const kind = kindForSchemaFile(schemaFile);
    let raw: string;
    try {
        raw = await readFile(filePath, "utf8");
    } catch (error) {
        errors.push({
            file: relativeFile,
            message: `Failed to read file: ${(error as Error).message}`,
        });
        return false;
    }

    let payload: unknown;
    try {
        payload = JSON.parse(raw);
    } catch {
        // The parser's message can quote a secret from the file; do not repeat it.
        errors.push({ file: relativeFile, message: "Invalid JSON" });
        return false;
    }

    const errorsBefore = errors.length;
    // As the backend: a whole ${NAME} in a secret field is ${env:NAME}, a
    // reference checked against the secret policy, not a placeholder.
    const read = readSecretFieldPlaceholders(kind, payload, {
        type: "tenant",
        tenantId: state.tenantId,
    });
    for (const issue of read.issues)
        errors.push({
            file: relativeFile,
            path: filePointer(payload, issue.at),
            message: issue.message,
        });
    payload = read.payload;
    let resolved = resolvePlaceholders(payload, relativeFile, kind, state);
    if (errors.length > errorsBefore) {
        return false;
    }

    // A bare kms.json, which 10.x wrote in this form: wrapped and
    // upgraded as the backend's folder import does (bareFileVersion). Its
    // issues still name paths of the file as written, without `/spec`.
    const bare = !isConfigDocument(resolved);
    const asWritten = (path: string) =>
        bare && (path === "/spec" || path.startsWith("/spec/"))
            ? path.slice("/spec".length) || "/"
            : path;
    if (
        kind &&
        acceptsBareConfigFile(kind) &&
        bare &&
        resolved &&
        typeof resolved === "object" &&
        !Array.isArray(resolved)
    ) {
        resolved = bareDocument(kind, resolved as Record<string, unknown>);
    }

    if (isConfigDocument(resolved)) {
        try {
            const result = migrateDocument(resolved, validateConfigDocument);
            const blocking = result.issues.filter(
                (issue) => issue.severity !== "warning",
            );
            if (blocking.length) {
                for (const issue of blocking)
                    errors.push({
                        file: relativeFile,
                        path: asWritten(issue.path),
                        message: issue.message,
                    });
                return false;
            }
            resolved = serializeDocument(result.document);
        } catch (error) {
            errors.push({
                file: relativeFile,
                message: (error as Error).message,
            });
            return false;
        }
    } else if (kind && !acceptsBareConfigFile(kind)) {
        // The backend refuses a file without the envelope; `config upgrade`
        // writes the document.
        errors.push({
            file: relativeFile,
            message: bareConfigFileIssue(kind).message,
        });
        return false;
    }
    const validate = getValidator(schemaFile);
    if (!validate(resolved)) {
        for (const issue of validate.errors ?? []) {
            errors.push({
                file: relativeFile,
                path: asWritten(formatErrorPath(issue)),
                message: issue.message ?? "Invalid value",
            });
        }
        return false;
    }
    if (
        kind === "Secret" &&
        !destinationsAreOrigins(resolved, relativeFile, errors)
    )
        return false;
    if (kind === "KmsConfig") {
        // As the backend: only the global kms.json assigns providers, and
        // only it holds providers that use the backend's host or AWS
        // identity. The backend keeps such a provider of a 10.x file it
        // imports once, but its key chains fail until it is moved.
        const refused = [
            ...kmsTenantFileTenantsIssues(specOf(resolved)),
            ...kmsTenantFileHostBoundIssues(specOf(resolved)),
        ];
        for (const issue of refused)
            errors.push({
                file: relativeFile,
                path: filePointer(resolved, issue.path),
                message: issue.message,
            });
        if (refused.length > 0) return false;
    }

    if (state.secretPolicy) {
        const scope = { type: "tenant", tenantId: state.tenantId } as const;
        state.secretFields.push(
            ...secretFieldValues(kind, specOf(resolved), scope).map(
                (field) => ({
                    file: relativeFile,
                    // As the file is written: a bare kms.json has no spec.
                    path: filePointer(payload, field.at),
                    field,
                }),
            ),
        );
        // As the backend, from the file before placeholders are resolved.
        if (kind === "KmsConfig")
            for (const secret of kmsNamedSecrets(specOf(payload)))
                state.kmsSecrets.add(secret);
        if (kind === "Secret")
            recordSecretSource(state, relativeFile, specOf(resolved));
    }
    return true;
}

/** Notes the source a secret document reads, as the backend looks it up. */
function recordSecretSource(
    state: TenantValidationState,
    file: string,
    spec: unknown,
) {
    const id = (spec as { id?: unknown } | undefined)?.id;
    const source = secretSourceIdentity(
        (spec as { source?: unknown } | undefined)?.source,
    );
    if (typeof id !== "string" || source === undefined) return;
    state.secretSources.set(source, id);
    state.secretDocuments.push({ file, id, source });
}

/**
 * The secret documents that read a source the tenant's kms.json names: the
 * backend refuses them whatever their `uses`, since the KMS credential
 * would stop being read once the secret exists.
 */
function kmsReservedSecretSources(
    state: TenantValidationState,
): ValidationIssue[] {
    return state.secretDocuments
        .filter(({ source }) => state.kmsSecrets.has(source))
        .map(({ file, id }) => ({
            file,
            path: "/spec/source",
            message: `secret '${id}' reads a source the tenant's kms.json names: tenant '${state.tenantId}' keeps it to the fields of KmsConfig, not Secret:source`,
        }));
}

/**
 * Whether every entry of a secret document's `destinations` is an origin, as
 * the backend requires; reports each one that is not.
 */
function destinationsAreOrigins(
    document: unknown,
    file: string,
    errors: ValidationIssue[],
): boolean {
    const destinations = (specOf(document) as { destinations?: unknown })
        ?.destinations;
    if (!Array.isArray(destinations)) return true;
    let valid = true;
    destinations.forEach((entry: string, index) => {
        if (!("invalid" in readDestinations([entry]))) return;
        valid = false;
        errors.push({
            file,
            path: filePointer(document, ["destinations", index]),
            message: invalidDestinationsMessage([entry]),
        });
    });
    return valid;
}

/**
 * The JSON pointer of the value a schema error is about, as the backend's
 * validation writes it (validateConfigDocument): `/` for the root.
 */
function formatErrorPath(issue: ErrorObject): string {
    return issue.instancePath || "/";
}

/**
 * Resolves ${VAR} / ${VAR:default} placeholders for schema validation without ever
 * emitting resolved secret values in error output; unresolved required placeholders
 * are reported by reference to their variable name only.
 */
function resolvePlaceholders(
    value: unknown,
    file: string,
    kind: ConfigResourceKind | undefined,
    state: TenantValidationState,
): unknown {
    const kms = kind === "KmsConfig";
    // The resolver reads a variable only for a placeholder it found, also one
    // with a default, so the check sees exactly the names the file uses.
    const named = new Set<string>();
    const env = new Proxy(state.env, {
        get: (target, name) => {
            if (typeof name !== "string") return undefined;
            named.add(name);
            return target[name];
        },
    });
    // A kms.json has no escaped form; the backend reads it the same way.
    const result = resolveConfigVariables(value, env, kms ? "none" : "resolve");
    const refused = new Set<string>();
    if (state.folderVariablePolicy)
        for (const variable of [...named].sort(compareCodePoints)) {
            if (tenantVariableAllowed(variable, state.tenantPrefix)) continue;
            refused.add(variable);
            state.errors.push({
                file,
                message: tenantVariableRefusal(
                    variable,
                    state.tenantId,
                    state.tenantPrefix,
                ),
                variable,
            });
        }
    const placeholderIssues = state.allowUnresolvedPlaceholders
        ? state.unresolved
        : state.errors;
    // As in the backend, a refused variable is not also a missing one.
    for (const issue of result.issues)
        if (!refused.has(issue.variable))
            placeholderIssues.push({
                file,
                path: issue.path,
                message: issue.message,
                variable: issue.variable,
            });
    return result.value;
}

/**
 * Checks the secret references of the global `kms.json` of a configuration
 * folder (`<CONFIG_FOLDER>/kms.json`) as the backend does for the instance:
 * it may name any variable and any key of a listed Vault mount
 * (SECRET_VAULT_MOUNTS), so what remains are malformed references, Vault
 * references without a listed mount, and credentials with a default. Its
 * other `${VAR}` placeholders are resolved from `env`. Of the rest of the
 * file, only its `tenants` are checked (kmsCatalogueIssues), with a warning
 * for each entry that names no tenant folder, and that no credential names
 * a secret of a tenant (kmsInstanceSecretRefIssues).
 *
 * @returns undefined when the folder has no global kms.json
 */
export async function validateInstanceKms(
    rootPath: string,
    env: NodeJS.ProcessEnv,
    secretPolicy: SecretPolicy,
): Promise<TenantValidationResult | undefined> {
    const file = "kms.json";
    let raw: string;
    try {
        raw = await readFile(join(rootPath, file), "utf8");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
            return undefined;
        throw error;
    }
    const errors: ValidationIssue[] = [];
    const warnings: ValidationIssue[] = [];
    let payload: unknown;
    try {
        payload = JSON.parse(raw);
    } catch {
        // The parser's message can quote a secret from the file.
        payload = undefined;
        errors.push({ file, message: "Invalid JSON" });
    }
    if (errors.length === 0) {
        // As the backend: a whole ${NAME} in a credential is ${env:NAME},
        // which the instance may name for any variable but EUDIPLO's own
        // settings.
        const read = readSecretFieldPlaceholders("KmsConfig", payload, {
            type: "instance",
        });
        for (const issue of read.issues)
            errors.push({
                file,
                path: filePointer(payload, issue.at),
                message: issue.message,
            });
        // Only the references matter here: a placeholder without a value
        // stays text, which is no reference, and the file is not validated
        // further.
        const resolved = resolveConfigVariables(read.payload, env, "none");
        const fields = secretFieldValues("KmsConfig", specOf(resolved.value), {
            type: "instance",
        }).map((field) => ({
            file,
            path: filePointer(resolved.value, field.at),
            field,
        }));
        errors.push(...secretReferenceIssues(fields, secretPolicy, new Set()));
        const spec = specOf(read.payload);
        // As the backend: the instance has no secrets of a tenant to name.
        for (const issue of [
            ...kmsCatalogueIssues(spec),
            ...kmsInstanceSecretRefIssues(spec),
        ])
            errors.push({
                file,
                path: filePointer(read.payload, issue.path),
                message: issue.message,
            });
        warnings.push(
            ...(await unknownCatalogueTenants(rootPath, spec)).map(
                ({ index, providerId, tenantId }) => ({
                    file,
                    message: `providers[${index}] ('${providerId}').tenants names '${tenantId}', which is no tenant folder of this configuration folder. The provider is only given to a tenant with this ID, which the folder does not create.`,
                }),
            ),
        );
    }
    return {
        id: "instance",
        instance: true,
        valid: errors.length === 0,
        files: 1,
        errors,
        warnings,
        resourceCounts: {},
    };
}

/**
 * The entries of `tenants` in the global `kms.json` that name no tenant
 * folder of the configuration folder. A tenant may also be created through
 * the API, so this is a warning.
 */
async function unknownCatalogueTenants(
    rootPath: string,
    spec: unknown,
): Promise<{ index: number; providerId: string; tenantId: string }[]> {
    const providers = (spec as { providers?: unknown } | null)?.providers;
    if (!Array.isArray(providers)) return [];
    const folders = new Set(await discoverTenantDirectories(rootPath));
    return providers.flatMap((provider, index) => {
        const { id, tenants } = (provider ?? {}) as {
            id?: unknown;
            tenants?: unknown;
        };
        if (!Array.isArray(tenants)) return [];
        return tenants.flatMap((tenantId) =>
            typeof tenantId === "string" && !folders.has(tenantId)
                ? [{ index, providerId: String(id), tenantId }]
                : [],
        );
    });
}
