import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
    type ConfigResourceKind,
    TENANT_ID_PATTERN,
} from "@eudiplo/config-format/config-format.js";
import {
    parseSecretReference,
    resolveConfigVariables,
} from "@eudiplo/config-format/config-values.js";
import {
    kmsNamedSecrets,
    type SecretFieldValue,
    secretFieldReferences,
    secretFieldValues,
} from "@eudiplo/config-format/secret-fields.js";
import {
    type SecretPolicy,
    type SecretScope,
    secretIdentity,
    type TenantVariableNamespaces,
} from "@eudiplo/config-format/secret-policy.js";
import { compareCodePoints } from "@eudiplo/config-format/tenant-folder.js";
import {
    CLOUD_CREDENTIAL_VARIABLES,
    TenantVariableNamespaceRegistry,
    tenantVariableAllowed,
    tenantVariablePrefix,
} from "@eudiplo/config-format/tenant-placeholders.js";
import {
    CLI_VALIDATED_REGISTRY,
    kindForSchemaFile,
} from "../validate/registry.js";
import {
    type FileSecretField,
    isObject,
    readSecretPolicy,
    secretReferenceIssues,
    specOf,
} from "../validate/secret-policy.js";

/** A grant the files need: `<scope>.<source>` gets `pattern`. */
interface SuggestedGrant {
    /** `instance` or `tenants.<id>`. */
    scope: string;
    source: "env" | "vault";
    pattern: string;
    /** The files that name it, relative to the configuration folder. */
    files: string[];
}

/**
 * A variable a tenant's files name outside the tenant's own variables, with
 * the name inside them (`EUDIPLO_<TENANT>__…`) that needs no grant.
 */
interface SuggestedRename {
    tenant: string;
    variable: string;
    rename: string;
    files: string[];
}

/** Something a grant cannot fix. */
interface SecretPolicyProblem {
    file: string;
    path?: string;
    message: string;
}

export interface SecretPolicySuggestion {
    grants: SuggestedGrant[];
    renames: SuggestedRename[];
    /** What the backend would still refuse with the suggested policy. */
    problems: SecretPolicyProblem[];
    /** The policy file with the suggestions merged in. */
    merged: Record<string, unknown>;
    /** Whether the backend would accept {@link merged}. */
    mergedValid: boolean;
}

/** A file of the configuration folder, as far as the suggestion needs it. */
interface ScannedFile {
    /** Relative to the configuration folder. */
    file: string;
    scope: SecretScope;
    fields: SecretFieldValue[];
    /** The variables of `${VAR}` placeholders outside secret fields. */
    variables: Set<string>;
    /** For a kms.json: the secrets it names. */
    kmsSecrets?: Set<string>;
}

/** The identifiers of a tenant kms.json, which may hold no placeholder. */
const KMS_IDENTIFIER = /^(?:defaultProvider|providers\[\d+\]\.id)$/;

/** Every string of `node` with its path as `secretFieldValues` writes it. */
function strings(
    node: unknown,
    path = "",
): Array<{ path: string; value: string }> {
    if (typeof node === "string") return [{ path, value: node }];
    if (Array.isArray(node))
        return node.flatMap((item, index) =>
            strings(item, `${path}[${index}]`),
        );
    if (isObject(node))
        return Object.entries(node).flatMap(([key, item]) =>
            strings(item, path ? `${path}.${key}` : key),
        );
    return [];
}

/** The variables the `${VAR}` placeholders of `value` name. */
function placeholderVariables(value: string, kms: boolean): string[] {
    const named: string[] = [];
    const env = new Proxy(
        {},
        {
            get: (_target, name) => {
                if (typeof name === "string") named.push(name);
                return undefined;
            },
        },
    );
    // A kms.json has no escaped form; the backend reads it the same way.
    resolveConfigVariables(value, env, kms ? "none" : "resolve");
    return named;
}

async function scanFile(
    root: string,
    file: string,
    kind: ConfigResourceKind | undefined,
    scope: SecretScope,
    problems: SecretPolicyProblem[],
): Promise<ScannedFile | undefined> {
    let text: string;
    try {
        text = await readFile(join(root, file), "utf8");
    } catch (error) {
        problems.push({
            file,
            message: `cannot be read: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`,
        });
        return undefined;
    }
    let payload: unknown;
    try {
        payload = JSON.parse(text);
    } catch {
        // The parser's message can quote a secret from the file.
        problems.push({
            file,
            message: "Invalid JSON; run eudiplo config validate",
        });
        return undefined;
    }
    const spec = specOf(payload);
    const kms = kind === "KmsConfig";
    // A whole ${VAR} in a secret field of a tenant file is the reference
    // ${env:VAR}, as the backend reads it (secretFieldReferences, which
    // leaves a kms.json alone). The global kms.json may name any variable.
    const read =
        scope.type === "tenant"
            ? secretFieldReferences(kind, spec, scope)
            : { spec, issues: [] };
    for (const issue of read.issues)
        problems.push({ file, path: issue.path, message: issue.message });
    const fields = secretFieldValues(kind, read.spec, scope);
    // The rewritten fields and those with a default name no template.
    const rewritten = new Set([
        ...read.issues.map((issue) => issue.path),
        ...secretFieldValues(kind, spec, scope)
            .filter((field, index) => field.value !== fields[index]?.value)
            .map((field) => field.path),
    ]);
    const variables = new Set<string>();
    // The global kms.json may name any variable.
    if (scope.type === "tenant")
        for (const { path, value } of strings(spec)) {
            if (rewritten.has(path)) continue;
            const named = placeholderVariables(value, kms);
            // No variable name makes these work; the backend refuses them.
            if (kms && named.length > 0 && KMS_IDENTIFIER.test(path)) {
                problems.push({
                    file,
                    path,
                    message:
                        "the identifiers of a tenant kms.json cannot hold a placeholder",
                });
                continue;
            }
            for (const variable of named) variables.add(variable);
        }
    return {
        file,
        scope,
        fields,
        variables,
        ...(kms ? { kmsSecrets: kmsNamedSecrets(spec) } : {}),
    };
}

async function scanTenant(
    root: string,
    tenantId: string,
    problems: SecretPolicyProblem[],
): Promise<ScannedFile[]> {
    const scope: SecretScope = { type: "tenant", tenantId };
    const files: Array<{ file: string; kind?: ConfigResourceKind }> = [];
    for (const entry of CLI_VALIDATED_REGISTRY) {
        const kind = kindForSchemaFile(entry.schemaFile);
        if (entry.kind === "file") {
            if (existsSync(join(root, tenantId, entry.file)))
                files.push({ file: `${tenantId}/${entry.file}`, kind });
            continue;
        }
        const folder = join(root, tenantId, entry.subfolder);
        if (!existsSync(folder)) continue;
        const names = (await readdir(folder, { withFileTypes: true }))
            .filter((item) => item.isFile() && item.name.endsWith(".json"))
            .map((item) => item.name)
            .sort(compareCodePoints);
        for (const name of names)
            files.push({
                file: `${tenantId}/${entry.subfolder}/${name}`,
                kind,
            });
    }
    const scanned: ScannedFile[] = [];
    for (const { file, kind } of files) {
        const result = await scanFile(root, file, kind, scope, problems);
        if (result) scanned.push(result);
    }
    return scanned;
}

/** The grant pattern that covers exactly `reference`. */
function exactPattern(value: string): SuggestedGrant["pattern"] | undefined {
    const parsed = parseSecretReference(value);
    if (!parsed?.ok) return undefined;
    const reference = parsed.reference;
    if (reference.source === "env") return reference.variable;
    if (reference.source === "vault")
        return `${reference.mount}/${reference.path}#${reference.field}`;
    return undefined;
}

const scopeKey = (scope: SecretScope) =>
    scope.type === "instance" ? "instance" : `tenants.${scope.tenantId}`;

/**
 * What the files of a configuration folder need beyond what `existing` (the
 * text of its secret-policy.json, if any) grants: per tenant the exact
 * `vault` keys its secret fields name, `instance` grants for the global
 * kms.json, and the renames of the variables a tenant's files name outside
 * its own, `EUDIPLO_<TENANT>__…`, which need no grant. A whole `${VAR}` in a
 * secret field is a secret reference, as the backend reads it.
 *
 * Existing entries are never removed. The merged policy is checked as the
 * backend checks it, and every reference it would still refuse is listed
 * in `problems`, such as one a source refuses. When the backend would
 * refuse the merged policy itself, such as for a secret two tenants name,
 * `problems` holds that refusal and not the references, which cannot be
 * checked against a refused policy.
 *
 * @throws Error when `existing` is no valid secret policy
 */
export async function suggestSecretPolicy(
    root: string,
    existing: string | undefined,
): Promise<SecretPolicySuggestion> {
    // As the backend, only folders named like a tenant ID are tenants.
    const tenants = (await readdir(root, { withFileTypes: true }))
        .filter(
            (entry) =>
                entry.isDirectory() && TENANT_ID_PATTERN.test(entry.name),
        )
        .map((entry) => entry.name)
        .sort(compareCodePoints);
    // As the backend, two tenants whose IDs map to one prefix get none.
    const namespaces = new TenantVariableNamespaceRegistry().load(tenants);
    const current = existing
        ? readSecretPolicy(existing, namespaces)
        : undefined;
    // Without a file the instance has only the env source and no grants.
    const policy = (current ?? readSecretPolicy("{}", namespaces)).policy;
    const problems: SecretPolicyProblem[] = [];
    const scanned: ScannedFile[] = [];
    for (const tenantId of tenants)
        scanned.push(...(await scanTenant(root, tenantId, problems)));
    for (const tenantId of tenants) {
        const other = namespaces.sharingPrefix(tenantId);
        if (other !== undefined && tenantId < other)
            problems.push({
                file: `${tenantId}, ${other}`,
                message: `the tenant IDs ${tenantId} and ${other} map to the same variable prefix ${tenantVariablePrefix(tenantId)}, so neither can name environment variables; rename a tenant folder`,
            });
    }
    const prefixOf = (tenantId: string) => namespaces.prefix(tenantId);
    const renames = new Map<string, SuggestedRename>();
    const rename = (file: ScannedFile, variable: string) => {
        if (file.scope.type !== "tenant") return;
        const prefix = prefixOf(file.scope.tenantId);
        if (prefix === undefined || tenantVariableAllowed(variable, prefix))
            return;
        const key = `${file.scope.tenantId}\u0000${variable}`;
        const entry = renames.get(key) ?? {
            tenant: file.scope.tenantId,
            variable,
            rename: `${prefix}${variable}`,
            files: [],
        };
        if (!entry.files.includes(file.file)) entry.files.push(file.file);
        renames.set(key, entry);
    };
    if (existsSync(join(root, "kms.json"))) {
        const instance = await scanFile(
            root,
            "kms.json",
            "KmsConfig",
            { type: "instance" },
            problems,
        );
        if (instance) scanned.push(instance);
    }

    const kmsSecrets = kmsSecretsByTenant(scanned);
    const instanceSecrets = kmsSecrets.get("instance") ?? new Set<string>();
    const grants = new Map<string, SuggestedGrant>();
    /** Fields left to the operator, not reported again as refused. */
    const decided = new Set<string>();
    for (const file of scanned)
        for (const field of file.fields) {
            const parsed = parseSecretReference(field.value);
            if (
                file.scope.type === "tenant" &&
                parsed?.ok &&
                parsed.reference.source === "env" &&
                !parsed.reference.variable.startsWith(
                    prefixOf(file.scope.tenantId) ?? "\u0000",
                )
            ) {
                rename(file, parsed.reference.variable);
                decided.add(`${file.file}\u0000${field.path}`);
                continue;
            }
            const needed = neededGrant(field, policy, instanceSecrets);
            if (!needed) continue;
            if ("decision" in needed) {
                decided.add(`${file.file}\u0000${field.path}`);
                problems.push({
                    file: file.file,
                    path: field.path,
                    message: needed.decision,
                });
                continue;
            }
            const key = `${scopeKey(file.scope)}\u0000${needed.source}\u0000${needed.pattern}`;
            const grant = grants.get(key) ?? {
                scope: scopeKey(file.scope),
                ...needed,
                files: [],
            };
            if (!grant.files.includes(file.file)) grant.files.push(file.file);
            grants.set(key, grant);
        }

    for (const file of scanned)
        for (const variable of file.variables) rename(file, variable);

    const suggestion = {
        grants: [...grants.values()],
        renames: [...renames.values()].sort(
            (left, right) =>
                compareCodePoints(left.tenant, right.tenant) ||
                compareCodePoints(left.variable, right.variable),
        ),
    };
    const merged = mergePolicy(
        existing ? (JSON.parse(existing) as Record<string, unknown>) : {},
        suggestion.grants,
    );
    const remaining = remainingProblems(
        merged,
        scanned,
        kmsSecrets,
        namespaces,
    );
    problems.push(
        ...remaining.problems.filter(
            (problem) => !decided.has(`${problem.file}\u0000${problem.path}`),
        ),
    );
    return { ...suggestion, problems, merged, mergedValid: remaining.valid };
}

/** The secrets each kms.json names, by scope key (`instance` for the global one). */
function kmsSecretsByTenant(scanned: ScannedFile[]): Map<string, Set<string>> {
    const result = new Map<string, Set<string>>();
    for (const file of scanned)
        if (file.kmsSecrets) result.set(scopeKey(file.scope), file.kmsSecrets);
    return result;
}

/**
 * The own-namespace grant `field` needs: only when no grant of its scope
 * names its reference ({@link SecretPolicy.lacksGrant}). Undefined when the
 * field holds no well-formed `env` or `vault` reference, or when a grant
 * would not help, such as for a source the instance lacks or a bound grant
 * that limits where the secret may go; the check of the merged policy
 * reports those.
 *
 * A tenant gets no suggestion for a secret of the instance: a cloud
 * credential, a secret the instance's grants cover, or one the global
 * kms.json names. An own-namespace grant would let the tenant send it to
 * any address, so that is the operator's decision (`decision`).
 */
function neededGrant(
    field: SecretFieldValue,
    policy: SecretPolicy,
    instanceSecrets: ReadonlySet<string>,
):
    | Pick<SuggestedGrant, "source" | "pattern">
    | { decision: string }
    | undefined {
    const parsed = parseSecretReference(field.value);
    if (!parsed?.ok) return undefined;
    const reference = parsed.reference;
    if (reference.source === "required") return undefined;
    if (!policy.lacksGrant(reference, field.use)) return undefined;
    const pattern = exactPattern(field.value);
    if (!pattern) return undefined;
    if (field.use.scope.type === "tenant") {
        const instanceOwns =
            (reference.source === "env" &&
                CLOUD_CREDENTIAL_VARIABLES.has(reference.variable)) ||
            instanceSecrets.has(secretIdentity(reference)) ||
            policy.refusal(reference, {
                ...field.use,
                scope: { type: "instance" },
            }) === undefined;
        if (instanceOwns)
            return {
                decision: `${reference.reference} is a secret of the instance; no grant is suggested, as a tenant grant would let the tenant send it to any address. Grant it yourself, by its exact name or as a bound grant, only if the tenant may use it`,
            };
    }
    return { source: reference.source, pattern };
}

/** `existing` with the grants added, nothing removed. */
function mergePolicy(
    existing: Record<string, unknown>,
    grants: SuggestedGrant[],
): Record<string, unknown> {
    const merged = structuredClone(existing);
    const objectAt = (
        parent: Record<string, unknown>,
        key: string,
    ): Record<string, unknown> => {
        if (!Object.hasOwn(parent, key) || !isObject(parent[key]))
            Object.defineProperty(parent, key, {
                value: {},
                enumerable: true,
                writable: true,
                configurable: true,
            });
        return parent[key] as Record<string, unknown>;
    };
    const append = (
        parent: Record<string, unknown>,
        key: string,
        value: string,
    ) => {
        const list =
            Object.hasOwn(parent, key) && Array.isArray(parent[key])
                ? (parent[key] as unknown[])
                : [];
        if (!list.includes(value)) list.push(value);
        parent[key] = list;
    };
    for (const grant of grants) {
        const scope =
            grant.scope === "instance"
                ? objectAt(merged, "instance")
                : objectAt(
                      objectAt(merged, "tenants"),
                      grant.scope.slice("tenants.".length),
                  );
        append(scope, grant.source, grant.pattern);
    }
    return merged;
}

/**
 * What the backend would still refuse with the `merged` policy, and whether
 * it would accept the policy at all.
 */
function remainingProblems(
    merged: Record<string, unknown>,
    scanned: ScannedFile[],
    kmsSecrets: Map<string, Set<string>>,
    namespaces: TenantVariableNamespaces,
): { valid: boolean; problems: SecretPolicyProblem[] } {
    let policy: SecretPolicy;
    try {
        policy = readSecretPolicy(JSON.stringify(merged)).policy;
    } catch (error) {
        return {
            valid: false,
            problems: [
                {
                    file: "secret-policy.json",
                    message: `the backend would refuse the policy with these grants: ${(error as Error).message}`,
                },
            ],
        };
    }
    const problems = scanned.flatMap((file) =>
        secretReferenceIssues(
            file.fields.map(
                (field): FileSecretField => ({ file: file.file, field }),
            ),
            policy,
            kmsSecrets.get(scopeKey(file.scope)) ?? new Set(),
        ),
    );
    return { valid: true, problems };
}
