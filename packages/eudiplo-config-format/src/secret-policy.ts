import { z } from "zod";
import { TENANT_ID_PATTERN } from "./config-format.js";
import { parseSecretReference, type SecretReference } from "./config-values.js";
import {
    invalidDestinationsMessage,
    readDestinations,
} from "./secret-destinations.js";
import {
    inTenantVariableSpace,
    isTenantKeyVariable,
    TENANT_KEY_VARIABLE,
    tenantVariablePrefix,
} from "./tenant-placeholders.js";

/*
 * Which secret references (`${env:…}`, `${vault:…}`) the files and resources
 * of each tenant, and of the instance, may name. Shared by the backend,
 * which enforces it, and the CLI, which checks tenant folders offline.
 *
 * - The instance (the operator's global files) may name every reference a
 *   source allows: any variable that is no setting of EUDIPLO itself, any
 *   key of a listed Vault mount.
 * - A tenant may name its own references without a grant: the variables of
 *   its prefix, `EUDIPLO_<TENANT>__…` (TenantVariableNamespaces), and the
 *   Vault secrets below `<mount>/eudiplo/<tenant>/` of every listed mount.
 *   The fields that send their value to an address the resource names
 *   (OUTBOUND_SECRET_FIELDS) use them only through a secret of the tenant.
 *   A KMS provider credential is sent to an address of its configuration
 *   too: the backend lets only a caller that manages the tenant's secrets
 *   bring one of the tenant's own references into it through the API
 *   (KmsTenantConfigService).
 * - Beyond those, a tenant may name only the operator secrets that a bound
 *   grant of the policy file (`secret-policy.json` in CONFIG_FOLDER) gives
 *   it, in the listed fields and toward the listed origins.
 */

/**
 * Whose file or resource holds a secret reference: a tenant's, or the
 * operator's for the whole instance (the global `kms.json`).
 */
export type SecretScope =
    | { type: "tenant"; tenantId: string }
    | { type: "instance" };

/** Where a secret reference is used, which decides whether it may be. */
export interface SecretUse {
    scope: SecretScope;
    /**
     * The field that holds the reference, as `<Kind>:<path>` with every
     * position in a list written `*`, for example
     * `KmsConfig:providers.*.clientSecret`.
     */
    field: string;
    /** The URL the value is sent to, when it is sent somewhere. */
    destination?: string;
}

/** The kind of a `<Kind>:<path>` field, or the field when it has no kind. */
export function fieldKind(field: string): string {
    const colon = field.indexOf(":");
    return colon === -1 ? field : field.slice(0, colon);
}

/** The operator's secret policy is not valid. */
export class SecretPolicyError extends Error {
    constructor(readonly issues: string[]) {
        super(`Invalid secret policy: ${issues.join("; ")}`);
        this.name = "SecretPolicyError";
    }
}

/** The source types an adapter can implement; `required` never resolves. */
export type SecretSourceType = Exclude<SecretReference["source"], "required">;

/**
 * The rules of one reference type (`${env:…}`, `${vault:…}`): which
 * references no scope can name, such as a setting of EUDIPLO itself. All of
 * it is pure; the backend's sources add the read.
 */
export interface SecretSourceRules {
    readonly type: SecretSourceType;

    /**
     * Why no scope of `scopeType` can name `reference`, or undefined.
     */
    refusal(
        reference: SecretReference,
        scopeType: SecretScope["type"],
    ): string | undefined;
}

/**
 * Secrets that one kind of resource keeps to itself inside a scope's own
 * namespace.
 *
 * Inside its own namespace a tenant may name any reference in any field, but
 * the roles of the tenant decide who writes which field: a client that may
 * only manage webhook endpoints must not get a secret that only a client
 * with `keys:export` may set, by naming its reference as a webhook's API
 * key. A reservation ties such a reference to the kind that names it.
 */
export interface SecretReservations {
    /**
     * The kind (`KmsConfig`) whose fields alone may name `reference` in the
     * scope of `use`, or undefined when no kind reserves it. May answer
     * undefined for a use in that kind's own fields without looking.
     */
    reservedFor(reference: SecretReference, use: SecretUse): string | undefined;
}

/**
 * The environment variables of each tenant: the prefix its references may
 * name without a grant ({@link tenantVariablePrefix}). The backend withholds
 * the prefix from tenants whose IDs map to the same one.
 */
export interface TenantVariableNamespaces {
    /** The prefix of `tenantId`'s variables, or undefined for none. */
    prefix(tenantId: string): string | undefined;
}

/** Every tenant's prefix as its ID gives it, without knowing other tenants. */
export const NAMESPACES_BY_TENANT_ID: TenantVariableNamespaces = {
    prefix: tenantVariablePrefix,
};

/**
 * The path below a Vault KV mount that holds the secrets of `tenantId`:
 * `eudiplo/<tenant>/`. Undefined for an ID that is no single path segment of
 * the tenant ID pattern, such as one from before 10.0: such a tenant has no
 * Vault secrets of its own.
 */
export function tenantVaultPath(tenantId: string): string | undefined {
    return TENANT_ID_PATTERN.test(tenantId)
        ? `${TENANT_VAULT_ROOT}${tenantId}/`
        : undefined;
}

/** The path below every KV mount under which the tenants' secrets lie. */
export const TENANT_VAULT_ROOT = "eudiplo/";

/**
 * The part of a tenant's own references kept to the private keys of its key
 * chains: the variables `EUDIPLO_<TENANT>__KEY_…` and the Vault secrets below
 * `<mount>/eudiplo/<tenant>/keys/`. Only `KeyChain:keySource.*.d` may name
 * them, and a key chain's private key may name nothing else, so that a client
 * that may write another secret field, such as a webhook's API key, cannot
 * get a key it may not export. The variables are {@link TENANT_KEY_VARIABLE}
 * of tenant-placeholders.
 */
export const TENANT_KEY_VAULT_PATH = "keys/";

/** Whether `field` is the private key `d` of a key chain. */
export const isPrivateKeyField = (field: string) =>
    /^KeyChain:keySource\.[A-Za-z]+\.d$/.test(field);

/**
 * What makes two references name the same secret: the variable of `env`,
 * the mount, path and key of `vault`. The version of a Vault secret is not
 * part of it, since every version is the same secret.
 */
export function secretIdentity(reference: SecretReference): string {
    switch (reference.source) {
        case "env":
            return `env:${reference.variable}`;
        case "vault":
            return `vault:${reference.mount}/${reference.path}#${reference.field}`;
        default:
            return reference.reference;
    }
}

/**
 * The identity ({@link secretIdentity}) of the source a secret of a tenant
 * reads, `{ type: "env", name }` or `{ type: "vault", mount, path, key }`;
 * undefined for a stored secret or a source of another shape. The version
 * of a Vault source is not part of it.
 */
export function secretSourceIdentity(source: unknown): string | undefined {
    const read = source as Record<string, unknown> | null | undefined;
    if (read?.type === "env" && typeof read.name === "string")
        return `env:${read.name}`;
    if (
        read?.type === "vault" &&
        typeof read.mount === "string" &&
        typeof read.path === "string" &&
        typeof read.key === "string"
    )
        return `vault:${read.mount}/${read.path}#${read.key}`;
    return undefined;
}

/**
 * Why a field of a tenant may not name a reference that the tenant's secret
 * `owner` reads as its source: the secret's `uses` and `destinations`
 * decide where that value goes, and a field cannot go around them by naming
 * the source itself.
 */
export function secretSourceRefusal(owner: string): string {
    return `it reads the source of the tenant's secret '${owner}', which a field can use only by naming the secret: { "secretRef": "${owner}" }`;
}

/**
 * The secret fields whose value a tenant's resource sends to an address it
 * chooses: the API key of a webhook endpoint and of an attribute provider,
 * the upstream client secret of a chained authorization server and the
 * secret access key of the status list publication target.
 *
 * Such a field names a secret of the tenant's own only through a `Secret`
 * resource (`{ "secretRef": "<id>" }`), whose `uses` and `destinations`
 * decide where its value goes. A `${env:…}` or `${vault:…}` reference to
 * the tenant's own variables or Vault secrets is refused there: any client
 * that may write one of these fields could otherwise name a reference that
 * another resource of the tenant uses, point the field at its own server and
 * receive the value. An operator secret that a bound grant of the policy
 * gives the tenant stays a reference: the grant names the field and the
 * origins itself.
 */
export const OUTBOUND_SECRET_FIELDS: readonly string[] = [
    "WebhookEndpoint:auth.config.value",
    "AttributeProvider:auth.config.value",
    "IssuanceConfig:authorizationServers.*.upstream.clientSecret",
    "Tenant:statusListPublication.secretAccessKey",
];

/** Whether `field` sends its value to an address ({@link OUTBOUND_SECRET_FIELDS}). */
export const isOutboundSecretField = (field: string) =>
    OUTBOUND_SECRET_FIELDS.includes(field);

/**
 * Why an outbound field may not name one of the tenant's own references
 * itself ({@link OUTBOUND_SECRET_FIELDS}).
 */
export function outboundReferenceRefusal(field: string): string {
    return `${field} sends its value to an address the resource names, so it uses one of the tenant's own references only through a secret of the tenant: create a Secret that reads this source, lists ${field} in its uses and the origin in its destinations, and write { "secretRef": "<id>" } here`;
}

/** `<Kind>:<path>`, the path with `*` for any array index or key. */
const FIELD_PATTERN = /^[A-Z][A-Za-z]*:[A-Za-z0-9_*]+(?:\.[A-Za-z0-9_*]+)*$/;

const boundGrantSchema = z
    .object({
        ref: z.string(),
        fields: z.array(z.string()).min(1),
        destinations: z.array(z.string()).min(1),
    })
    .strict();

const tenantGrantsSchema = z
    .object({ bound: z.array(boundGrantSchema).optional() })
    .strict();

/**
 * The operator's secret policy: the operator secrets each tenant may use in
 * bound fields.
 */
const secretPolicySchema = z
    .object({
        $schema: z.string().optional(),
        tenants: z.record(z.string(), tenantGrantsSchema).optional(),
    })
    .strict();

interface BoundGrant {
    reference: SecretReference;
    /** As written, and split at `:` and `.`. */
    fields: { text: string; parts: string[] }[];
    /** Origins, such as `https://csc.example.eu`. */
    destinations: Set<string>;
}

const describeScope = (scope: SecretScope) =>
    scope.type === "instance" ? "the instance" : `tenant '${scope.tenantId}'`;

function fieldMatches(pattern: string[], field: string): boolean {
    const parts = field.split(/[:.]/);
    return (
        parts.length === pattern.length &&
        pattern.every((part, index) => part === "*" || part === parts[index])
    );
}

/** The origin of an http(s) URL, or undefined for anything else. */
export function origin(url: string): string | undefined {
    try {
        const parsed = new URL(url);
        return parsed.protocol === "https:" || parsed.protocol === "http:"
            ? parsed.origin
            : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Decides whether a use may name a secret reference.
 *
 * - The instance may name every reference its sources allow.
 * - A tenant may name its own references (variables of its prefix, Vault
 *   secrets below `<mount>/eudiplo/<tenant>/`) in the fields that send no
 *   value to an address of their choosing, unless a kind reserves it
 *   ({@link SecretReservations}). The outbound fields
 *   ({@link OUTBOUND_SECRET_FIELDS}) use them only through a secret of the
 *   tenant.
 * - A tenant may name an operator secret a bound grant gives it, only in the
 *   listed fields and toward the listed origins.
 *
 * No use may name what the source refuses, such as a setting of EUDIPLO
 * itself. {@link create} refuses a bound secret that lies among a tenant's
 * own references, where that tenant could send it anywhere.
 */
export class SecretPolicy<S extends SecretSourceRules = SecretSourceRules> {
    private constructor(
        private readonly sources: ReadonlyMap<SecretSourceType, S>,
        private readonly bound: ReadonlyMap<string, BoundGrant[]>,
        private readonly namespaces: TenantVariableNamespaces,
    ) {}

    /** The policy without a policy file: no bound grants. */
    static empty<S extends SecretSourceRules>(
        sources: readonly S[],
        namespaces: TenantVariableNamespaces = NAMESPACES_BY_TENANT_ID,
    ): SecretPolicy<S> {
        return new SecretPolicy<S>(
            new Map(sources.map((source) => [source.type, source])),
            new Map(),
            namespaces,
        );
    }

    /**
     * @throws SecretPolicyError naming every problem of `input`. Messages
     * name paths and patterns, never a value written where a reference
     * belongs.
     */
    static create<S extends SecretSourceRules>(
        input: unknown,
        sources: readonly S[],
        namespaces: TenantVariableNamespaces = NAMESPACES_BY_TENANT_ID,
    ): SecretPolicy<S> {
        const bySource = new Map(
            sources.map((source) => [source.type, source]),
        );
        const parsed = secretPolicySchema.safeParse(input);
        if (!parsed.success) {
            throw new SecretPolicyError(
                parsed.error.issues.map((issue) => policyIssue(issue)),
            );
        }
        const issues: string[] = [];
        const bound = new Map<string, BoundGrant[]>();
        for (const [id, raw] of Object.entries(parsed.data.tenants ?? {})) {
            if (id === "*") {
                issues.push(
                    "tenants.*: grants for every tenant were removed: each tenant's own references need no grant; give bound grants per tenant",
                );
                continue;
            }
            const grants = (raw.bound ?? []).flatMap((grant, index) => {
                const read = readBoundGrant(
                    grant,
                    `tenants.${id}.bound.${index}`,
                    bySource,
                );
                issues.push(...read.issues);
                return read.grant ? [read.grant] : [];
            });
            bound.set(id, grants);
        }
        if (issues.length > 0) throw new SecretPolicyError(issues);
        return new SecretPolicy<S>(bySource, bound, namespaces);
    }

    /** The source of `type`, when this instance has one. */
    source(type: SecretReference["source"]): S | undefined {
        return type === "required"
            ? undefined
            : this.sources.get(type as SecretSourceType);
    }

    /**
     * Why `use` may not name `reference`, or undefined when it may.
     * `reservations` are asked only for a tenant's own reference.
     */
    refusal(
        reference: SecretReference,
        use: SecretUse,
        reservations?: SecretReservations,
    ): string | undefined {
        const { scope } = use;
        const refused = this.sourceRefusal(reference, scope);
        if (refused) return refused;
        if (scope.type === "instance")
            return tenantsOwnProblem(reference, "instance");
        const key = this.keyNamespace(reference, scope.tenantId);
        if (isPrivateKeyField(use.field)) {
            if (key) return undefined;
            return `a key chain's private key is kept among the tenant's keys: ${this.keyHint(reference, scope.tenantId)}`;
        }
        if (key)
            return `${describeScope(scope)} keeps it to the private keys of key chains (KeyChain:keySource.*.d), not ${use.field}`;
        if (this.isTenantsOwn(reference, scope.tenantId))
            return isOutboundSecretField(use.field)
                ? outboundReferenceRefusal(use.field)
                : reservationRefusal(reference, use, reservations);
        return boundRefusal(
            reference,
            use,
            this.bound.get(scope.tenantId) ?? [],
            isOutboundSecretField(use.field)
                ? `name a secret of the tenant instead: { "secretRef": "<id>" }`
                : this.ownHint(reference, scope.tenantId),
        );
    }

    /**
     * Why the tenant `tenantId` may not define a secret of its own that
     * reads `reference` and may be used in `fields`, or undefined when it
     * may. Only one of the tenant's own references passes, outside the part
     * kept to private keys: a bound grant lets a tenant use an operator
     * secret in one field toward one origin, not decide where it goes.
     * `reservations` are asked for every field.
     */
    ownRefusal(
        reference: SecretReference,
        tenantId: string,
        fields: readonly string[],
        reservations?: SecretReservations,
    ): string | undefined {
        const scope: SecretScope = { type: "tenant", tenantId };
        const refused = this.sourceRefusal(reference, scope);
        if (refused) return refused;
        if (this.keyNamespace(reference, tenantId))
            return `${describeScope(scope)} keeps it to the private keys of key chains (KeyChain:keySource.*.d)`;
        if (!this.isTenantsOwn(reference, tenantId)) {
            const hint = this.ownHint(reference, tenantId);
            return `it is no reference of ${describeScope(scope)} itself${hint ? `; ${hint}` : ""}`;
        }
        for (const field of fields) {
            const reserved = reservationRefusal(
                reference,
                { scope, field },
                reservations,
            );
            if (reserved) return reserved;
        }
        return undefined;
    }

    /** Why no grant can let `scope` name `reference`, or undefined. */
    private sourceRefusal(
        reference: SecretReference,
        scope: SecretScope,
    ): string | undefined {
        if (reference.source === "required")
            return "${required:…} marks a value that must be supplied and has none";
        const source = this.source(reference.source);
        if (!source)
            return `the source '${reference.source}' is not configured on this instance`;
        return source.refusal(reference, scope.type);
    }

    /**
     * Whether `reference` is one of the tenant's own references: a variable
     * of its prefix, or a Vault secret below `<mount>/eudiplo/<tenant>/`.
     * Says nothing about whether a use may name it ({@link refusal}).
     */
    isTenantsOwn(reference: SecretReference, tenantId: string): boolean {
        if (reference.source === "env") {
            const prefix = this.namespaces.prefix(tenantId);
            return prefix !== undefined && reference.variable.startsWith(prefix);
        }
        if (reference.source === "vault") {
            const path = tenantVaultPath(tenantId);
            return path !== undefined && `${reference.path}/`.startsWith(path);
        }
        return false;
    }

    /**
     * Whether `reference` lies in the part of the tenant's own references
     * kept to private keys ({@link TENANT_KEY_VARIABLE}).
     */
    private keyNamespace(reference: SecretReference, tenantId: string): boolean {
        if (reference.source === "env") {
            return isTenantKeyVariable(
                reference.variable,
                this.namespaces.prefix(tenantId),
            );
        }
        if (reference.source === "vault") {
            const path = tenantVaultPath(tenantId);
            return (
                path !== undefined &&
                `${reference.path}/`.startsWith(`${path}${TENANT_KEY_VAULT_PATH}`)
            );
        }
        return false;
    }

    /** Where a tenant's private keys are, for a refusal's message. */
    private keyHint(reference: SecretReference, tenantId: string): string {
        const prefix = this.namespaces.prefix(tenantId);
        const path = tenantVaultPath(tenantId);
        if (reference.source === "vault" && path)
            return `name a secret below ${reference.mount}/${path}${TENANT_KEY_VAULT_PATH}`;
        return prefix
            ? `name a variable starting with ${prefix}${TENANT_KEY_VARIABLE}`
            : "the tenant has no references of its own";
    }

    /** Where a tenant's own references are, for a refusal's message. */
    private ownHint(
        reference: SecretReference,
        tenantId: string,
    ): string | undefined {
        if (reference.source === "env") {
            const prefix = this.namespaces.prefix(tenantId);
            return prefix
                ? `name a variable starting with ${prefix}, which is the tenant's own`
                : undefined;
        }
        if (reference.source === "vault") {
            const path = tenantVaultPath(tenantId);
            return path
                ? `name a secret below ${reference.mount}/${path}, which is the tenant's own`
                : undefined;
        }
        return undefined;
    }
}

/** A schema issue of the file, with what replaced a removed key. */
function policyIssue(issue: {
    code: string;
    path: PropertyKey[];
    message: string;
    keys?: string[];
}): string {
    const path = issue.path.map(String).join(".") || "(root)";
    if (issue.code === "unrecognized_keys") {
        const keys = issue.keys ?? [];
        const removed = keys.filter((key) => Object.hasOwn(REMOVED_KEYS, key));
        if (removed.length > 0) {
            const unknown = keys.filter((key) => !removed.includes(key));
            return `${path}: ${[
                ...removed.map((key) => REMOVED_KEYS[key]),
                ...(unknown.length > 0
                    ? [`unknown keys ${unknown.map((key) => `'${key}'`).join(", ")}`]
                    : []),
            ].join("; ")}`;
        }
    }
    return `${path}: ${issue.message}`;
}

/** Keys of earlier 11.0 previews, with what replaced them. */
const REMOVED_KEYS: Record<string, string> = {
    instance:
        "instance was removed: the operator's global files may name every variable that is no setting of EUDIPLO, and every key of a listed Vault mount, outside the tenants' references",
    sources:
        "sources was removed: configure Vault with the SECRET_VAULT_* environment variables",
    env: "env grants were removed: a tenant's variables are those starting with EUDIPLO_<TENANT>__ and need no grant",
    vault: "vault grants were removed: a tenant's Vault secrets are those below <mount>/eudiplo/<tenant>/ and need no grant",
    templates:
        "templates.tenant was removed: the files of a tenant folder may name PUBLIC_URL and the variables starting with EUDIPLO_<TENANT>__",
};

/** Why a kind that reserves `reference` keeps `use` from naming it. */
function reservationRefusal(
    reference: SecretReference,
    use: SecretUse,
    reservations: SecretReservations | undefined,
): string | undefined {
    if (!reservations) return undefined;
    const reservedFor = reservations.reservedFor(reference, use);
    if (reservedFor === undefined || fieldKind(use.field) === reservedFor)
        return undefined;
    return `${describeScope(use.scope)} keeps it to the fields of ${reservedFor}, not ${use.field}`;
}

/** Why no bound grant allows `use`, or undefined. */
function boundRefusal(
    reference: SecretReference,
    use: SecretUse,
    grants: BoundGrant[],
    hint?: string,
): string | undefined {
    const scope = describeScope(use.scope);
    const bound = grants.filter(
        (grant) => grant.reference.reference === reference.reference,
    );
    if (bound.length === 0)
        return `no grant of ${scope} covers it${hint ? `; ${hint}` : ""}`;
    const inField = bound.filter((grant) =>
        grant.fields.some((field) => fieldMatches(field.parts, use.field)),
    );
    if (inField.length === 0) {
        const fields = bound
            .flatMap((grant) => grant.fields.map((field) => field.text))
            .join(", ");
        return `${scope} may use it only in ${fields}, not in ${use.field}`;
    }
    const target = use.destination ? origin(use.destination) : undefined;
    if (
        target !== undefined &&
        inField.some((grant) => grant.destinations.has(target))
    )
        return undefined;
    const allowed = [
        ...new Set(inField.flatMap((grant) => [...grant.destinations])),
    ].join(", ");
    const actual = use.destination
        ? `, not to ${target ?? "this address"}`
        : "";
    return `${scope} may send it only to ${allowed}${actual}`;
}

/**
 * Why an operator secret would be a tenant's own, which that tenant names
 * without a grant and could send anywhere: the secret of a bound grant, or
 * one the instance names (`instance`). The instance's secrets stay outside
 * the space of every tenant, even of tenants that do not exist yet: a
 * secret at `<mount>/eudiplo/global/` would be handed to a tenant created
 * with the ID `global`.
 */
function tenantsOwnProblem(
    reference: SecretReference,
    holder: "bound" | "instance" = "bound",
): string | undefined {
    let tenants: string | undefined;
    if (reference.source === "env" && inTenantVariableSpace(reference.variable))
        tenants = "EUDIPLO_<TENANT>__…";
    else if (
        reference.source === "vault" &&
        reference.path.startsWith(TENANT_VAULT_ROOT)
    )
        tenants = `${reference.mount}/${TENANT_VAULT_ROOT}<tenant>/`;
    if (tenants === undefined) return undefined;
    if (holder === "instance")
        return `lies among the references of a tenant (${tenants}), which a tenant created with that ID could name; keep the instance's secrets outside them`;
    if (reference.source === "vault")
        return `lies below ${reference.mount}/${TENANT_VAULT_ROOT}, where the tenants' own Vault secrets are; keep operator secrets outside it`;
    return "lies inside the variables of a tenant (EUDIPLO_<TENANT>__), which that tenant can name; use a name outside them";
}

/**
 * Whether the field pattern `parts` of a bound grant covers the private key
 * of a key chain ({@link isPrivateKeyField}), with any key source for `*`.
 */
function coversPrivateKey(parts: string[]): boolean {
    const field = `KeyChain:keySource.${parts[2] === "*" ? "jwk" : parts[2]}.d`;
    return fieldMatches(parts, field) && isPrivateKeyField(field);
}

function readBoundGrant(
    grant: z.infer<typeof boundGrantSchema>,
    at: string,
    sources: ReadonlyMap<SecretSourceType, SecretSourceRules>,
): { grant?: BoundGrant; issues: string[] } {
    const parsed = parseSecretReference(grant.ref);
    // The value is not repeated: it may be a secret written by mistake.
    if (!parsed) return { issues: [`${at}.ref: is no secret reference`] };
    if (!parsed.ok) return { issues: [`${at}.ref: ${parsed.message}`] };
    const reference = parsed.reference;
    const source =
        reference.source === "required"
            ? undefined
            : sources.get(reference.source);
    if (!source)
        return {
            issues: [
                `${at}.ref: the source '${reference.source}' cannot be granted`,
            ],
        };
    const refused =
        source.refusal(reference, "tenant") ?? tenantsOwnProblem(reference);
    if (refused) return { issues: [`${at}.ref: ${refused}`] };
    const issues: string[] = [];
    const fields = grant.fields.filter((field) => {
        if (!FIELD_PATTERN.test(field)) {
            issues.push(
                `${at}.fields: '${field}' is no field; write <Kind>:<path>, for example KmsConfig:providers.*.clientSecret`,
            );
            return false;
        }
        if (field.split(/[:.]/).some((part) => /^\d+$/.test(part))) {
            issues.push(
                `${at}.fields: '${field}' names a position in a list, which changes when the list is reordered and which a tenant chooses; write * in its place`,
            );
            return false;
        }
        if (coversPrivateKey(field.split(/[:.]/))) {
            issues.push(
                `${at}.fields: '${field}': a key chain's private key cannot be granted; name one of the tenant's keys, EUDIPLO_<TENANT>__${TENANT_KEY_VARIABLE}… or <mount>/${TENANT_VAULT_ROOT}<tenant>/${TENANT_KEY_VAULT_PATH}`,
            );
            return false;
        }
        return true;
    });
    // Read as a tenant's secret reads its destinations: an origin as URL
    // writes it, so a grant matches the origin of the address it is sent to.
    const destinations = new Set<string>();
    for (const destination of grant.destinations) {
        const read = readDestinations([destination]);
        if ("origins" in read) destinations.add(read.origins[0]);
        else
            issues.push(
                `${at}.destinations: ${invalidDestinationsMessage(read.invalid)}`,
            );
    }
    return {
        grant: {
            reference,
            fields: fields.map((field) => ({
                text: field,
                parts: field.split(/[:.]/),
            })),
            destinations,
        },
        issues,
    };
}
