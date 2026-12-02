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
    secretFieldValues,
} from "@eudiplo/config-format/secret-fields.js";
import {
    type SecretPolicy,
    type SecretScope,
    secretIdentity,
} from "@eudiplo/config-format/secret-policy.js";
import { compareCodePoints } from "@eudiplo/config-format/tenant-folder.js";
import {
    BUILT_IN_TENANT_VARIABLES,
    CLOUD_CREDENTIAL_VARIABLES,
    templateAllowed,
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
export interface SuggestedGrant {
    /** `instance` or `tenants.<id>`. */
    scope: string;
    source: "env" | "vault";
    pattern: string;
    /** The files that name it, relative to the configuration folder. */
    files: string[];
}

/** A variable `templates.tenant` must list for a `${VAR}` placeholder. */
export interface SuggestedTemplate {
    variable: string;
    files: string[];
}

/** A `${VAR}` placeholder in a secret field, better written as a reference. */
export interface SuggestedRewrite {
    file: string;
    path: string;
    placeholder: string;
    reference: string;
}

/** Something a grant cannot fix. */
export interface SecretPolicyProblem {
    file: string;
    path?: string;
    message: string;
}

export interface SecretPolicySuggestion {
    grants: SuggestedGrant[];
    templates: SuggestedTemplate[];
    rewrites: SuggestedRewrite[];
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
    /** The variables of `${VAR}` placeholders outside rewritten fields. */
    variables: Set<string>;
    rewrites: SuggestedRewrite[];
    /** For a kms.json: the secrets it names. */
    kmsSecrets?: Set<string>;
}

/** A secret field that holds exactly one placeholder, `${VAR}`. */
const WHOLE_PLACEHOLDER = /^\$\{([A-Z0-9_]+)\}$/;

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
    const fields = secretFieldValues(kind, spec, scope);
    const rewrites: SuggestedRewrite[] = [];
    const rewritten = new Set<string>();
    // The global kms.json may name any variable.
    if (scope.type === "tenant")
        for (const field of fields) {
            const match = WHOLE_PLACEHOLDER.exec(field.value);
            if (!match) continue;
            const reference = `\${env:${match[1]}}`;
            rewrites.push({
                file,
                path: field.path,
                placeholder: field.value,
                reference,
            });
            rewritten.add(field.path);
            field.value = reference;
        }
    const variables = new Set<string>();
    // The global kms.json may name any variable.
    if (scope.type === "tenant")
        for (const { path, value } of strings(spec)) {
            if (rewritten.has(path)) continue;
            const named = placeholderVariables(value, kms);
            // No templates.tenant entry allows these; the backend refuses
            // them whatever the policy lists.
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
        rewrites,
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
 * The grants and `templates.tenant` entries the files of a configuration
 * folder need, beyond what `existing` (the text of its secret-policy.json,
 * if any) grants: per tenant the exact `env` variables and `vault` keys its
 * secret fields name, `instance` grants for the global kms.json, and the
 * variables of `${VAR}` placeholders. A secret field that holds a `${VAR}`
 * placeholder gets a rewrite to `${env:VAR}` and its grant instead of a
 * template entry, as a secret belongs in a reference.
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
    const current = existing ? readSecretPolicy(existing) : undefined;
    // Without a file the instance has only the env source and no grants.
    const policy = (current ?? readSecretPolicy("{}")).policy;
    const problems: SecretPolicyProblem[] = [];
    // As the backend, only folders named like a tenant ID are tenants.
    const tenants = (await readdir(root, { withFileTypes: true }))
        .filter(
            (entry) =>
                entry.isDirectory() && TENANT_ID_PATTERN.test(entry.name),
        )
        .map((entry) => entry.name)
        .sort(compareCodePoints);
    const scanned: ScannedFile[] = [];
    for (const tenantId of tenants)
        scanned.push(...(await scanTenant(root, tenantId, problems)));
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

    const templates = new Map<string, SuggestedTemplate>();
    const allowed = current?.tenantTemplates ?? [];
    for (const file of scanned)
        for (const variable of file.variables) {
            if (
                BUILT_IN_TENANT_VARIABLES.includes(variable) ||
                templateAllowed(variable, allowed)
            )
                continue;
            if (CLOUD_CREDENTIAL_VARIABLES.has(variable)) {
                problems.push({
                    file: file.file,
                    message: `\${${variable}} names a cloud credential of the instance; list it in templates.tenant by its exact name only if every tenant may use it`,
                });
                continue;
            }
            const template = templates.get(variable) ?? {
                variable,
                files: [],
            };
            if (!template.files.includes(file.file))
                template.files.push(file.file);
            templates.set(variable, template);
        }

    const suggestion = {
        grants: [...grants.values()],
        templates: [...templates.values()].sort((left, right) =>
            compareCodePoints(left.variable, right.variable),
        ),
        rewrites: scanned.flatMap((file) => file.rewrites),
    };
    const merged = mergePolicy(
        existing ? (JSON.parse(existing) as Record<string, unknown>) : {},
        suggestion.grants,
        suggestion.templates,
    );
    const remaining = remainingProblems(merged, scanned, kmsSecrets);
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

/** `existing` with the grants and templates added, nothing removed. */
function mergePolicy(
    existing: Record<string, unknown>,
    grants: SuggestedGrant[],
    templates: SuggestedTemplate[],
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
    if (templates.length > 0) {
        const section = objectAt(merged, "templates");
        for (const template of templates)
            append(section, "tenant", template.variable);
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
