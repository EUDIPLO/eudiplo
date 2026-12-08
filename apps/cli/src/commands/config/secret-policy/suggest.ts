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
    type SecretReference,
} from "@eudiplo/config-format/config-values.js";
import {
    kmsNamedSecrets,
    kmsReservedFor,
    type SecretFieldValue,
    secretFieldValues,
} from "@eudiplo/config-format/secret-fields.js";
import {
    isOutboundSecretField,
    isPrivateKeyField,
    type SecretPolicy,
    type SecretScope,
    TENANT_KEY_VAULT_PATH,
    TENANT_VAULT_ROOT,
    tenantVaultPath,
} from "@eudiplo/config-format/secret-policy.js";
import { compareCodePoints } from "@eudiplo/config-format/tenant-folder.js";
import {
    isTenantKeyVariable,
    TENANT_KEY_VARIABLE,
    TenantVariableNamespaceRegistry,
    tenantVariableAllowed,
    tenantVariablePrefix,
    tenantVariableRefusal,
} from "@eudiplo/config-format/tenant-placeholders.js";
import {
    filePointer,
    isObject,
    readSecretFieldPlaceholders,
    specOf,
} from "../secret-fields.js";
import {
    CLI_VALIDATED_REGISTRY,
    kindForSchemaFile,
} from "../validate/registry.js";
import { readSecretPolicy } from "../validate/secret-policy.js";

/**
 * A variable a tenant's files name outside the tenant's own variables, with
 * the name inside them (`EUDIPLO_<TENANT>__…`); for a key chain's private
 * key, a variable outside the tenant's keys, with the name among them
 * (`EUDIPLO_<TENANT>__KEY_…`).
 */
interface SuggestedRename {
    tenant: string;
    variable: string;
    rename: string;
    /** The files that name it, relative to the configuration folder. */
    files: string[];
}

/**
 * A Vault secret a tenant's files name outside the tenant's own,
 * `<mount>/eudiplo/<tenant>/`, with the path to move it to; for a key
 * chain's private key, a secret outside the tenant's keys,
 * `<mount>/eudiplo/<tenant>/keys/`.
 */
interface SuggestedMove {
    tenant: string;
    /** The secret as `<mount>/<path>`, with every key of it. */
    secret: string;
    /** `<mount>/eudiplo/<tenant>/<path>` or `<mount>/eudiplo/<tenant>/keys/<path>`. */
    move: string;
    files: string[];
}

/** Something the backend would refuse that no rename or move fixes. */
interface SecretPolicyProblem {
    file: string;
    path?: string;
    message: string;
}

export interface SecretPolicySuggestion {
    renames: SuggestedRename[];
    moves: SuggestedMove[];
    problems: SecretPolicyProblem[];
}

/** A file of the configuration folder, as far as the suggestion needs it. */
interface ScannedFile {
    /** Relative to the configuration folder. */
    file: string;
    scope: SecretScope;
    /** With `pointer`, the field's JSON pointer from the root of the file. */
    fields: Array<SecretFieldValue & { pointer: string }>;
    /** The variables of `${VAR}` placeholders outside secret fields. */
    variables: Set<string>;
    /** For a kms.json: the secrets it names. */
    kmsSecrets?: Set<string>;
}

/** The identifiers of a tenant kms.json, which may hold no placeholder. */
const KMS_IDENTIFIER = /^(?:defaultProvider|providers\[\d+\]\.id)$/;

/**
 * Every string of `node` with its path as `secretFieldValues` writes it,
 * and as keys and indexes.
 */
function strings(
    node: unknown,
    path = "",
    at: (string | number)[] = [],
): Array<{ path: string; at: (string | number)[]; value: string }> {
    if (typeof node === "string") return [{ path, at, value: node }];
    if (Array.isArray(node))
        return node.flatMap((item, index) =>
            strings(item, `${path}[${index}]`, [...at, index]),
        );
    if (isObject(node))
        return Object.entries(node).flatMap(([key, item]) =>
            strings(item, path ? `${path}.${key}` : key, [...at, key]),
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
    const kms = kind === "KmsConfig";
    // A whole ${VAR} in a secret field is the reference ${env:VAR}, as the
    // backend reads it, in a kms.json too.
    const read = readSecretFieldPlaceholders(kind, payload, scope);
    for (const issue of read.issues)
        problems.push({
            file,
            path: filePointer(payload, issue.at),
            message: issue.message,
        });
    const spec = specOf(read.payload);
    const fields = secretFieldValues(kind, spec, scope).map((field) => ({
        ...field,
        pointer: filePointer(read.payload, field.at),
    }));
    // Secret fields hold references, not templates; those with a default
    // are reported above.
    const secretPaths = new Set([
        ...read.issues.map((issue) => issue.path),
        ...fields.map((field) => field.path),
    ]);
    const variables = new Set<string>();
    // The global kms.json may name any variable.
    if (scope.type === "tenant")
        for (const { path, at, value } of strings(spec)) {
            if (secretPaths.has(path)) continue;
            const named = placeholderVariables(value, kms);
            // No variable name makes these work; the backend refuses them.
            if (kms && named.length > 0 && KMS_IDENTIFIER.test(path)) {
                problems.push({
                    file,
                    path: filePointer(read.payload, at),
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

/**
 * The references the bound grants of `text`, a secret policy file
 * `SecretPolicy.create` accepted, give each tenant. Only `ref` is read,
 * parsed and compared as `SecretPolicy` compares a bound grant's reference
 * (`parseSecretReference(ref).reference`); the policy checked everything
 * else. `SecretPolicy` does not expose its bound grants.
 */
function boundReferences(text: string | undefined): Map<string, Set<string>> {
    const result = new Map<string, Set<string>>();
    if (!text) return result;
    const json = JSON.parse(text) as { tenants?: unknown };
    if (!isObject(json.tenants)) return result;
    for (const [tenant, grants] of Object.entries(json.tenants)) {
        const bound =
            isObject(grants) && Array.isArray(grants.bound) ? grants.bound : [];
        const references = new Set<string>();
        for (const grant of bound) {
            const parsed =
                isObject(grant) && typeof grant.ref === "string"
                    ? parseSecretReference(grant.ref)
                    : undefined;
            if (parsed?.ok) references.add(parsed.reference.reference);
        }
        result.set(tenant, references);
    }
    return result;
}

type Fix =
    | { type: "rename"; variable: string; rename: string }
    | { type: "move"; secret: string; move: string };

/**
 * Where a key chain's private key `d` that names `reference` outside the
 * tenant's keys finds one: the variable `EUDIPLO_<TENANT>__KEY_<NAME>`, with
 * the tenant's prefix taken off NAME, or the secret
 * `<mount>/eudiplo/<tenant>/keys/<path>`, with the tenant's path taken off.
 * A bound grant does not help here, since `d` may name only the tenant's
 * keys. Undefined when nothing does: the tenant has no prefix or Vault path,
 * the source refuses the reference itself, or it lies among another
 * tenant's Vault secrets.
 */
function privateKeyFixFor(
    reference: SecretReference,
    tenantId: string,
    policy: SecretPolicy,
    prefix: string | undefined,
): Fix | undefined {
    if (reference.source === "env") {
        if (prefix === undefined) return undefined;
        const name = reference.variable.startsWith(prefix)
            ? reference.variable.slice(prefix.length)
            : reference.variable;
        return {
            type: "rename",
            variable: reference.variable,
            rename: `${prefix}${TENANT_KEY_VARIABLE}${name}`,
        };
    }
    if (reference.source !== "vault") return undefined;
    const source = policy.source("vault");
    if (!source || source.refusal(reference, "tenant")) return undefined;
    const own = tenantVaultPath(tenantId);
    if (own === undefined) return undefined;
    let path = reference.path;
    if (`${path}/`.startsWith(own)) path = path.slice(own.length);
    else if (`${path}/`.startsWith(TENANT_VAULT_ROOT)) return undefined;
    return {
        type: "move",
        secret: `${reference.mount}/${reference.path}`,
        move: `${reference.mount}/${own}${TENANT_KEY_VAULT_PATH}${path}`,
    };
}

/**
 * What makes a refused reference of a tenant its own: a variable outside its
 * prefix to rename into it, or a Vault secret outside
 * `<mount>/eudiplo/<tenant>/` to move below it. Undefined when neither
 * helps: the tenant has no prefix, the source refuses the reference itself
 * (no listed mount), a bound grant names it (and keeps it to other fields or
 * origins), it lies among the Vault secrets of the tenants, or it already is
 * the tenant's own (and its kms.json keeps it to its credentials, or it lies
 * among the tenant's keys, which only a key chain's private key may name).
 */
function fixFor(
    reference: SecretReference,
    tenantId: string,
    policy: SecretPolicy,
    prefix: string | undefined,
    bound: ReadonlySet<string>,
): Fix | undefined {
    if (bound.has(reference.reference)) return undefined;
    if (reference.source === "env") {
        if (prefix === undefined || reference.variable.startsWith(prefix))
            return undefined;
        return {
            type: "rename",
            variable: reference.variable,
            rename: `${prefix}${reference.variable}`,
        };
    }
    if (reference.source !== "vault") return undefined;
    const source = policy.source("vault");
    if (!source || source.refusal(reference, "tenant")) return undefined;
    const own = tenantVaultPath(tenantId);
    if (own === undefined || `${reference.path}/`.startsWith(TENANT_VAULT_ROOT))
        return undefined;
    return {
        type: "move",
        secret: `${reference.mount}/${reference.path}`,
        move: `${reference.mount}/${own}${reference.path}`,
    };
}

/**
 * What the files of a configuration folder need so that the backend accepts
 * every secret reference and placeholder of its tenants, now that a tenant
 * names its own secrets without a grant:
 *
 * - `renames`: variables a tenant's files name outside its own,
 *   `EUDIPLO_<TENANT>__…`, with the name inside them; for a key chain's
 *   private key `d`, variables outside the tenant's keys,
 *   `EUDIPLO_<TENANT>__KEY_…`, with the name among them;
 * - `moves`: Vault secrets a tenant's files name outside its own,
 *   `<mount>/eudiplo/<tenant>/`, with the path below it; for `d`, secrets
 *   outside `<mount>/eudiplo/<tenant>/keys/`, with the path below that;
 * - `problems`: what the backend would still refuse, such as a malformed
 *   reference, a Vault reference without a mount in SECRET_VAULT_MOUNTS of
 *   `env`, a reference a bound grant keeps to other fields or origins, a
 *   default in a secret field, tenant folders whose IDs map to one prefix,
 *   a field other than `d` that names the tenant's keys, a placeholder that
 *   names one of the tenant's keys, or a placeholder in an identifier of a
 *   tenant kms.json.
 *
 * The bound grants come from `existing`, the text of the folder's
 * secret-policy.json. A whole `${VAR}` in a secret field is a secret
 * reference, as the backend reads it. Nothing is written.
 *
 * @throws Error when `existing` is no secret policy the backend accepts, or
 * SECRET_VAULT_MOUNTS of `env` no list of mounts
 */
export async function suggestSecretPolicy(
    root: string,
    existing: string | undefined,
    env: Readonly<Record<string, string | undefined>> = {},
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
    const { policy } = readSecretPolicy(existing ?? "{}", namespaces, env);
    const bound = boundReferences(existing);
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

    const renames = new Map<string, SuggestedRename>();
    const moves = new Map<string, SuggestedMove>();
    const rename = (
        tenant: string,
        file: string,
        fix: { variable: string; rename: string },
    ) => {
        // One variable may need two names: one among the keys, one not.
        const key = `${tenant}\u0000${fix.variable}\u0000${fix.rename}`;
        const entry = renames.get(key) ?? {
            tenant,
            variable: fix.variable,
            rename: fix.rename,
            files: [],
        };
        if (!entry.files.includes(file)) entry.files.push(file);
        renames.set(key, entry);
    };
    const move = (
        tenant: string,
        file: string,
        fix: { secret: string; move: string },
    ) => {
        const key = `${tenant}\u0000${fix.secret}\u0000${fix.move}`;
        const entry = moves.get(key) ?? {
            tenant,
            secret: fix.secret,
            move: fix.move,
            files: [],
        };
        if (!entry.files.includes(file)) entry.files.push(file);
        moves.set(key, entry);
    };
    const kmsSecrets = new Map<string, Set<string>>();
    for (const file of scanned)
        if (file.kmsSecrets && file.scope.type === "tenant")
            kmsSecrets.set(file.scope.tenantId, file.kmsSecrets);

    for (const file of scanned) {
        const tenant =
            file.scope.type === "tenant" ? file.scope.tenantId : undefined;
        const reservations = {
            reservedFor: kmsReservedFor.bind(
                undefined,
                (tenant !== undefined && kmsSecrets.get(tenant)) ||
                    new Set<string>(),
            ),
        };
        for (const field of file.fields) {
            const parsed = parseSecretReference(field.value);
            if (!parsed) continue;
            if (!parsed.ok) {
                // The value is not repeated: it may be a secret.
                problems.push({
                    file: file.file,
                    path: field.pointer,
                    message: `a malformed ${parsed.source} reference: ${parsed.message}`,
                });
                continue;
            }
            const reference = parsed.reference;
            const reason = policy.refusal(reference, field.use, reservations);
            if (!reason) continue;
            let fix: Fix | undefined;
            // An outbound field takes no reference of the tenant's own either:
            // no rename or move helps, only a secret of the tenant.
            if (tenant === undefined || isOutboundSecretField(field.use.field))
                fix = undefined;
            else if (isPrivateKeyField(field.use.field))
                fix = privateKeyFixFor(
                    reference,
                    tenant,
                    policy,
                    namespaces.prefix(tenant),
                );
            else
                fix = fixFor(
                    reference,
                    tenant,
                    policy,
                    namespaces.prefix(tenant),
                    bound.get(tenant) ?? new Set(),
                );
            if (tenant !== undefined && fix?.type === "rename")
                rename(tenant, file.file, fix);
            else if (tenant !== undefined && fix?.type === "move")
                move(tenant, file.file, fix);
            else
                problems.push({
                    file: file.file,
                    path: field.pointer,
                    message: `${reference.reference} is refused: ${reason}`,
                });
        }
        if (tenant !== undefined) {
            // A placeholder may also name PUBLIC_URL.
            const prefix = namespaces.prefix(tenant);
            if (prefix !== undefined)
                for (const variable of file.variables) {
                    if (tenantVariableAllowed(variable, prefix)) continue;
                    // One of the tenant's keys: no rename makes a
                    // placeholder that copies it into a value acceptable.
                    if (isTenantKeyVariable(variable, prefix))
                        problems.push({
                            file: file.file,
                            message: tenantVariableRefusal(
                                variable,
                                tenant,
                                prefix,
                            ),
                        });
                    else
                        rename(tenant, file.file, {
                            variable,
                            rename: `${prefix}${variable}`,
                        });
                }
        }
    }

    return {
        renames: [...renames.values()].sort(
            (left, right) =>
                compareCodePoints(left.tenant, right.tenant) ||
                compareCodePoints(left.variable, right.variable) ||
                compareCodePoints(left.rename, right.rename),
        ),
        moves: [...moves.values()].sort(
            (left, right) =>
                compareCodePoints(left.tenant, right.tenant) ||
                compareCodePoints(left.secret, right.secret) ||
                compareCodePoints(left.move, right.move),
        ),
        problems,
    };
}
