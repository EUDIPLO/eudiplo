import { z } from "zod";
import { TENANT_ID_PATTERN } from "./config-format.js";
import { parseSecretReference, type SecretReference } from "./config-values.js";
import {
    inTenantVariableSpace,
    tenantVariablePrefix,
} from "./tenant-placeholders.js";

/*
 * The operator's secret policy (`secret-policy.json` in CONFIG_FOLDER): the
 * grants that decide which secret references the files and resources of
 * each tenant, and of the instance, may name. Shared by the backend, which
 * enforces it, and the CLI, which checks tenant folders against it offline.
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
 * The rules of one reference type (`${env:…}`, `${vault:…}`) that decide,
 * from the operator's grants, which references a scope may name. All of it
 * is pure; the backend's sources add the read. A grant pattern describes a
 * set of references; a source with {@link tenantTemplates} also accepts the
 * text before `{tenant}` of a pattern as a pattern, the set that holds the
 * namespaces of all tenants.
 */
export interface SecretSourceRules {
    readonly type: SecretSourceType;

    /** Whether grants of this source may name `{tenant}`. */
    readonly tenantTemplates: boolean;

    /**
     * Why `pattern` is no grant of this source for a scope of `scopeType`,
     * or undefined when it is one. With {@link tenantTemplates}, `pattern`
     * may hold `{tenant}`; the source decides where it may stand.
     */
    validatePattern(
        pattern: string,
        scopeType: SecretScope["type"],
    ): string | undefined;

    /** Whether `reference` lies inside the grant `pattern`. */
    within(
        reference: SecretReference,
        pattern: string,
        scopeType: SecretScope["type"],
    ): boolean;

    /** Whether one reference can lie inside both patterns. */
    overlaps(pattern: string, other: string): boolean;

    /** Whether every reference inside `inner` lies inside `outer`. */
    contains(outer: string, inner: string): boolean;

    /**
     * Why no grant can let a scope of `scopeType` name `reference`, such as a
     * setting of EUDIPLO itself, or undefined.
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

/** The key under `tenants` whose grants apply to every tenant. */
const EVERY_TENANT = "*";
const TENANT_TEMPLATE = "{tenant}";
/** `<Kind>:<path>`, the path with `*` for any array index or key. */
const FIELD_PATTERN = /^[A-Z][A-Za-z]*:[A-Za-z0-9_*]+(?:\.[A-Za-z0-9_*]+)*$/;

const boundGrantSchema = z
    .object({
        ref: z.string(),
        fields: z.array(z.string()).min(1),
        destinations: z.array(z.string()).min(1),
    })
    .strict();

/** Own namespaces per source type, and bound grants. */
const grantsSchema = z
    .object({ bound: z.array(boundGrantSchema).optional() })
    .catchall(z.array(z.string()));

/**
 * The operator's secret policy: which secret references the files and
 * resources of each tenant, and of the instance, may name.
 */
const secretPolicySchema = z
    .object({
        $schema: z.string().optional(),
        instance: grantsSchema.optional(),
        tenants: z.record(z.string(), grantsSchema).optional(),
    })
    .strict();

type RawGrants = z.infer<typeof grantsSchema>;

interface BoundGrant {
    reference: SecretReference;
    /** As written, and split at `:` and `.`. */
    fields: { text: string; parts: string[] }[];
    /** Origins, such as `https://csc.example.eu`. */
    destinations: Set<string>;
}

interface Grants {
    own: Map<SecretSourceType, string[]>;
    bound: BoundGrant[];
}

const NO_GRANTS: Grants = { own: new Map(), bound: [] };

/** Where grants were read from, for the checks across scopes. */
interface GrantScope {
    /** `instance`, `tenants.<id>` or `tenants.*`. */
    path: string;
    scopeType: SecretScope["type"];
    /** The tenant ID of `tenants.<id>`. */
    tenantId?: string;
    grants: Grants;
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

function origin(url: string): string | undefined {
    try {
        const parsed = new URL(url);
        return parsed.protocol === "https:" || parsed.protocol === "http:"
            ? parsed.origin
            : undefined;
    } catch {
        return undefined;
    }
}

/** The text before `{tenant}`: the set holding every tenant's namespace. */
const templateRegion = (pattern: string) =>
    pattern.slice(0, pattern.indexOf(TENANT_TEMPLATE));

/**
 * Decides whether a use may name a secret reference. A scope may name:
 *
 * - a reference inside one of its own namespaces (`tenants.<id>.<source>`,
 *   or `tenants["*"]` with `{tenant}` for every tenant, `instance.<source>`
 *   for the operator's files). The value is the scope's own: it may be sent
 *   wherever the outbound URL policy allows, unless a kind reserves it
 *   ({@link SecretReservations}): then only that kind's fields may name it.
 * - a reference of one of its bound grants, an operator secret the scope may
 *   only use in the listed fields and send to the listed origins.
 *
 * No grant lets a scope name what the source refuses for it, such as a
 * setting of EUDIPLO itself. {@link create} refuses a policy whose tenant
 * namespaces reach into another tenant's or the instance's, or that holds a
 * bound secret inside a tenant's own namespace, where it could be sent
 * anywhere.
 */
export class SecretPolicy<S extends SecretSourceRules = SecretSourceRules> {
    private constructor(
        private readonly sources: ReadonlyMap<SecretSourceType, S>,
        private readonly instance: Grants,
        private readonly tenants: ReadonlyMap<string, Grants>,
        private readonly namespaces: TenantVariableNamespaces,
    ) {}

    /**
     * The policy without a policy file: each tenant may name the variables
     * of its own prefix, and nothing else is granted.
     */
    static empty<S extends SecretSourceRules>(
        sources: readonly S[],
        namespaces: TenantVariableNamespaces = NAMESPACES_BY_TENANT_ID,
    ): SecretPolicy<S> {
        return new SecretPolicy<S>(
            new Map(sources.map((source) => [source.type, source])),
            NO_GRANTS,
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
                parsed.error.issues.map(
                    (issue) =>
                        `${issue.path.join(".") || "(root)"}: ${issue.message}`,
                ),
            );
        }
        const issues: string[] = [];
        const scopes: GrantScope[] = [];
        if (parsed.data.instance)
            scopes.push({
                path: "instance",
                scopeType: "instance",
                grants: readGrants(
                    parsed.data.instance,
                    "instance",
                    "instance",
                    false,
                    bySource,
                    issues,
                ),
            });
        for (const [id, raw] of Object.entries(parsed.data.tenants ?? {})) {
            const path = `tenants.${id}`;
            scopes.push({
                path,
                scopeType: "tenant",
                tenantId: id === EVERY_TENANT ? undefined : id,
                grants: readGrants(
                    raw,
                    path,
                    "tenant",
                    id === EVERY_TENANT,
                    bySource,
                    issues,
                ),
            });
        }
        issues.push(...separationIssues(scopes, bySource));
        if (issues.length > 0) throw new SecretPolicyError(issues);
        const instance = scopes.find((scope) => scope.path === "instance");
        return new SecretPolicy<S>(
            bySource,
            instance?.grants ?? NO_GRANTS,
            new Map(
                scopes
                    .filter((scope) => scope.scopeType === "tenant")
                    .map((scope) => [
                        scope.tenantId ?? EVERY_TENANT,
                        scope.grants,
                    ]),
            ),
            namespaces,
        );
    }

    /** The source of `type`, when this instance has one. */
    source(type: SecretReference["source"]): S | undefined {
        return type === "required"
            ? undefined
            : this.sources.get(type as SecretSourceType);
    }

    /**
     * Why `use` may not name `reference`, or undefined when it may.
     * `reservations` are asked only for a reference of an own namespace.
     */
    refusal(
        reference: SecretReference,
        use: SecretUse,
        reservations?: SecretReservations,
    ): string | undefined {
        const { scope } = use;
        if (reference.source === "required")
            return "${required:…} marks a value that must be supplied and has none";
        const source = this.source(reference.source);
        if (!source)
            return `the source '${reference.source}' is not configured on this instance`;
        const refused = source.refusal(reference, scope.type);
        if (refused) return refused;
        const candidates = this.grantsOf(scope);
        if (
            this.inTenantVariables(reference, scope) ||
            inOwnNamespace(reference, source, candidates, scope.type)
        )
            return reservationRefusal(reference, use, reservations);
        return boundRefusal(reference, use, candidates, this.prefixHint(scope));
    }

    /**
     * Whether `use` may not name `reference` only because no grant of its
     * scope names it: the source exists and allows it, it lies in no own
     * namespace and no bound grant of the scope names it. An own-namespace
     * grant would then let the scope name it. Never for a tenant's `env`
     * reference: a tenant has no `env` grants, its variables are those of its
     * prefix.
     */
    lacksGrant(reference: SecretReference, use: SecretUse): boolean {
        if (reference.source === "required") return false;
        if (reference.source === "env" && use.scope.type === "tenant")
            return false;
        const source = this.source(reference.source);
        if (!source || source.refusal(reference, use.scope.type)) return false;
        const candidates = this.grantsOf(use.scope);
        return (
            !this.inTenantVariables(reference, use.scope) &&
            !inOwnNamespace(reference, source, candidates, use.scope.type) &&
            !candidates.some(({ grants }) =>
                grants.bound.some(
                    (grant) =>
                        grant.reference.reference === reference.reference,
                ),
            )
        );
    }

    /** Whether `reference` names a variable of the tenant's own prefix. */
    private inTenantVariables(
        reference: SecretReference,
        scope: SecretScope,
    ): boolean {
        if (reference.source !== "env" || scope.type !== "tenant")
            return false;
        const prefix = this.namespaces.prefix(scope.tenantId);
        return prefix !== undefined && reference.variable.startsWith(prefix);
    }

    /** Where a tenant's own variables are, for a refusal's message. */
    private prefixHint(scope: SecretScope): string | undefined {
        if (scope.type !== "tenant") return undefined;
        const prefix = this.namespaces.prefix(scope.tenantId);
        return prefix
            ? `name a variable starting with ${prefix}, which is the tenant's own`
            : undefined;
    }

    /**
     * The grants that apply to `scope`, with the tenant ID `{tenant}`
     * stands for.
     */
    private grantsOf(scope: SecretScope): Candidates {
        if (scope.type === "instance") return [{ grants: this.instance }];
        if (scope.tenantId === EVERY_TENANT) return [];
        const own = {
            grants: this.tenants.get(scope.tenantId) ?? NO_GRANTS,
        };
        // {tenant} only stands for an ID that is one path segment of
        // letters, digits, _ and -: an ID from before 10.0 such as
        // `a/../b` gets none of these.
        if (!TENANT_ID_PATTERN.test(scope.tenantId)) return [own];
        return [
            own,
            {
                grants: this.tenants.get(EVERY_TENANT) ?? NO_GRANTS,
                tenant: scope.tenantId,
            },
        ];
    }
}

type Candidates = { grants: Grants; tenant?: string }[];

/** Whether `reference` lies inside an own namespace of the candidates. */
function inOwnNamespace(
    reference: SecretReference,
    source: SecretSourceRules,
    candidates: Candidates,
    scopeType: SecretScope["type"],
): boolean {
    return candidates.some(({ grants, tenant }) =>
        (grants.own.get(source.type) ?? []).some((pattern) =>
            source.within(
                reference,
                tenant === undefined
                    ? pattern
                    : pattern.replaceAll(TENANT_TEMPLATE, tenant),
                scopeType,
            ),
        ),
    );
}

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

/** Why no bound grant of the candidates allows `use`, or undefined. */
function boundRefusal(
    reference: SecretReference,
    use: SecretUse,
    candidates: Candidates,
    hint?: string,
): string | undefined {
    const scope = describeScope(use.scope);
    const bound = candidates.flatMap(({ grants }) =>
        grants.bound.filter(
            (grant) => grant.reference.reference === reference.reference,
        ),
    );
    if (bound.length === 0)
        return `no grant of ${scope} covers it${reference.source === "env" && hint ? `; ${hint}` : ""}`;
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

/** Reads and checks the grants of one scope. */
function readGrants(
    raw: RawGrants,
    path: string,
    scopeType: SecretScope["type"],
    everyTenant: boolean,
    sources: ReadonlyMap<SecretSourceType, SecretSourceRules>,
    issues: string[],
): Grants {
    const own = new Map<SecretSourceType, string[]>();
    for (const [key, value] of Object.entries(raw)) {
        if (key === "bound") continue;
        if (key === "env" && scopeType === "tenant") {
            issues.push(
                `${path}.env: a tenant's variables are those starting with EUDIPLO_<TENANT>__ and need no grant; rename the variables and remove this list`,
            );
            continue;
        }
        const source = sources.get(key as SecretSourceType);
        if (!source) {
            issues.push(
                `${path}.${key}: unknown source; use one of ${[...sources.keys()].join(", ") || "(none)"} or bound`,
            );
            continue;
        }
        const patterns = (value as string[]).filter((pattern) => {
            const problem =
                ownPatternProblem(pattern, source, scopeType, everyTenant) ??
                (source.type === "env"
                    ? tenantSpaceProblem(pattern.replace(/\*$/, ""))
                    : undefined);
            if (problem)
                issues.push(`${path}.${key}: '${pattern}': ${problem}`);
            return !problem;
        });
        own.set(source.type, patterns);
    }
    const bound = (raw.bound ?? []).flatMap((grant, index) => {
        const read = readBoundGrant(
            grant,
            `${path}.bound.${index}`,
            scopeType,
            sources,
        );
        issues.push(...read.issues);
        return read.grant ? [read.grant] : [];
    });
    return { own, bound };
}

function ownPatternProblem(
    pattern: string,
    source: SecretSourceRules,
    scopeType: SecretScope["type"],
    everyTenant: boolean,
): string | undefined {
    const templated = pattern.includes(TENANT_TEMPLATE);
    if (templated && !(source.tenantTemplates && everyTenant)) {
        const which = source.tenantTemplates
            ? ""
            : ` of a source other than ${source.type}`;
        return `names ${TENANT_TEMPLATE}, which only grants in tenants["${EVERY_TENANT}"]${which} can`;
    }
    // Without a separator after it, the namespace of tenant `a` would hold
    // that of tenant `ab`.
    if (
        templated &&
        pattern
            .split(TENANT_TEMPLATE)
            .slice(1)
            .some((rest) => rest === "" || /^[a-z0-9_-]/.test(rest))
    )
        return `needs a separator after ${TENANT_TEMPLATE}, such as /, that no tenant ID contains`;
    if (everyTenant && !templated)
        return source.tenantTemplates
            ? `would give every tenant the same secrets; name ${TENANT_TEMPLATE} in it, or make it a bound grant`
            : `would give every tenant the same secrets, and ${source.type} has no ${TENANT_TEMPLATE} namespaces; grant it per tenant, or make it a bound grant`;
    return source.validatePattern(pattern, scopeType);
}

/**
 * Why an operator grant of `name` (a variable or the fixed part of a prefix)
 * would hand a tenant the operator's secret: it lies inside a tenant's
 * namespace, which that tenant names without a grant. A broader instance
 * grant, such as `EUDIPLO_*` or `*`, holds whole tenant namespaces: the
 * instance may name the tenants' variables, which is no secret of the
 * operator's that a tenant gains.
 */
function tenantSpaceProblem(name: string): string | undefined {
    return inTenantVariableSpace(name)
        ? "lies inside the variables of a tenant (EUDIPLO_<TENANT>__), which that tenant can name; use a name outside them"
        : undefined;
}

function readBoundGrant(
    grant: z.infer<typeof boundGrantSchema>,
    at: string,
    scopeType: SecretScope["type"],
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
        source.refusal(reference, scopeType) ??
        (reference.source === "env"
            ? tenantSpaceProblem(reference.variable)
            : undefined);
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
        return true;
    });
    const destinations = new Set<string>();
    for (const destination of grant.destinations) {
        const found = origin(destination);
        if (found && found === destination.replace(/\/$/, ""))
            destinations.add(found);
        else
            issues.push(
                `${at}.destinations: '${destination}' is no origin; write scheme, host and port only, for example https://csc.example.eu`,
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

/**
 * Refuses grants that would let one scope name another's secrets:
 *
 * - namespaces of two named tenants that overlap;
 * - a named tenant's namespace that reaches into the `{tenant}` namespaces
 *   of `tenants["*"]` beyond its own;
 * - a tenant namespace (named or `{tenant}`) that reaches into an instance
 *   namespace it does not lie inside of entirely;
 * - a bound secret inside any tenant's own namespace, where it could be
 *   sent anywhere instead of only to its destinations.
 */
function separationIssues(
    scopes: GrantScope[],
    sources: ReadonlyMap<SecretSourceType, SecretSourceRules>,
): string[] {
    const named = scopes.filter((scope) => scope.tenantId !== undefined);
    const everyTenant = scopes.find(
        (scope) => scope.path === `tenants.${EVERY_TENANT}`,
    );
    const instance = scopes.find((scope) => scope.scopeType === "instance");
    return [...sources].flatMap(([type, source]) => {
        const own = (scope: GrantScope | undefined) =>
            scope?.grants.own.get(type) ?? [];
        const templates = own(everyTenant);
        const between = named.flatMap((scope, index) =>
            own(scope).flatMap((pattern) => [
                ...named
                    .slice(index + 1)
                    .flatMap((other) =>
                        tenantOverlaps(
                            source,
                            scope,
                            pattern,
                            other,
                            own(other),
                        ),
                    ),
                ...templates.flatMap((template) =>
                    templateReach(source, scope, pattern, template),
                ),
            ]),
        );
        // Every tenant namespace: as written, and for a template the set
        // that holds the namespaces of all tenants.
        const namespaces = [
            ...named.flatMap((scope) =>
                own(scope).map((pattern) => ({
                    label: `${scope.path}.${type} '${pattern}'`,
                    pattern,
                })),
            ),
            ...templates.map((template) => ({
                label: `tenants.${EVERY_TENANT}.${type} '${template}'`,
                pattern: templateRegion(template),
            })),
        ];
        const outward = namespaces.flatMap(({ label, pattern }) => [
            ...own(instance)
                .filter(
                    (instancePattern) =>
                        source.overlaps(pattern, instancePattern) &&
                        !source.contains(instancePattern, pattern),
                )
                .map(
                    (instancePattern) =>
                        `${label} reaches into instance.${type} '${instancePattern}', so a tenant could name secrets of the instance`,
                ),
            ...boundInside(source, scopes, label, pattern),
        ]);
        return [...between, ...outward];
    });
}

function tenantOverlaps(
    source: SecretSourceRules,
    scope: GrantScope,
    pattern: string,
    other: GrantScope,
    otherPatterns: string[],
): string[] {
    return otherPatterns
        .filter((otherPattern) => source.overlaps(pattern, otherPattern))
        .map(
            (otherPattern) =>
                `${scope.path}.${source.type} '${pattern}' and ${other.path}.${source.type} '${otherPattern}' overlap, so each tenant could name the other's secrets`,
        );
}

/** A named tenant's pattern reaching beyond its own `{tenant}` namespace. */
function templateReach(
    source: SecretSourceRules,
    scope: GrantScope,
    pattern: string,
    template: string,
): string[] {
    const tenantId = scope.tenantId ?? "";
    const mine = template.replaceAll(TENANT_TEMPLATE, tenantId);
    const insideOwn =
        TENANT_ID_PATTERN.test(tenantId) && source.contains(mine, pattern);
    if (!source.overlaps(pattern, templateRegion(template)) || insideOwn)
        return [];
    return [
        `${scope.path}.${source.type} '${pattern}' reaches into the namespaces of other tenants of tenants.${EVERY_TENANT}.${source.type} '${template}'`,
    ];
}

/** Bound secrets of any scope that lie inside a tenant namespace. */
function boundInside(
    source: SecretSourceRules,
    scopes: GrantScope[],
    label: string,
    pattern: string,
): string[] {
    return scopes.flatMap((holder) =>
        holder.grants.bound
            .filter(
                (grant) =>
                    grant.reference.source === source.type &&
                    source.within(grant.reference, pattern, "tenant"),
            )
            .map(
                (grant) =>
                    `${holder.path}.bound: ${grant.reference.reference} lies inside ${label}, where it could be sent anywhere; keep bound secrets out of tenant namespaces`,
            ),
    );
}
