import { Injectable } from "@nestjs/common";
import type { ConfigResourceKind } from "./config-resource.types.js";

export interface ConfigResourceRouteMatch {
    kind: ConfigResourceKind;
    id: string;
    create: boolean;
    tenantId?: string;
    /**
     * The route also reaches a resource of another tenant when the caller
     * holds `tenants:manage`; the resource's own tenant then applies.
     */
    crossTenant?: boolean;
}

/**
 * A path segment as the handler receives it: Express decodes route
 * parameters, so `p%69d` names the resource `pid`. A segment that cannot be
 * decoded never reaches a handler (Express answers 400).
 */
export function decodedPathSegment(segment: string): string {
    try {
        return decodeURIComponent(segment);
    } catch {
        // Still matched, so the request stays under the lock: Express
        // answers 400 for it before a handler runs.
        return segment;
    }
}

/**
 * The pattern of a management route, read as Express routes it: the whole
 * path from the optional `api` prefix on, without regard to case, with an
 * optional trailing slash. `:id` stands for one path segment, which the
 * pattern captures as written; see {@link decodedPathSegment}.
 *
 * Every route here goes through this function, so none can miss one of the
 * three. The one exception is the prefix of the bundle operations
 * ({@link BUNDLE_OPERATIONS}), which covers every path below it. A pattern that only looked at the end of a path would take a
 * resource of another kind for its own (`DELETE /api/key-chain/tenant` is no
 * request to the tenant route), and a case-sensitive one would not recognise
 * `/api/Key-Chain/x`, which reaches the same handler.
 *
 * @param route segments separated by `/`, without a leading slash, for
 * example `issuer/credentials/:id`
 */
export function configRoute(route: string): RegExp {
    const segments = route
        .split("/")
        .map((segment) =>
            segment === ":id"
                ? "([^/]+)"
                : segment.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`),
        );
    return new RegExp(
        String.raw`^\/(?:api\/)?${segments.join(String.raw`\/`)}\/?$`,
        "i",
    );
}

/** Bundle operations, which write no single config resource. */
const BUNDLE_OPERATIONS = /^\/(?:api\/)?config-bundles(?:\/|$)/i;
/** Reconciling changes status values, not a status list's configuration. */
const RECONCILE = configRoute("status-lists/reconcile");
const TENANT = configRoute("tenant");
const TENANT_ITEM = configRoute("tenant/:id");
const ROTATE_SECRET = configRoute("client/:id/rotate-secret");
const KEY_IMPORT = configRoute("key-chain/import");

/**
 * Whether the request imports a key chain. Only POST reaches the import
 * route; with another method the same path names a key chain whose ID is
 * `import`.
 */
export function isKeyImport(method: string, path: string): boolean {
    return method === "POST" && KEY_IMPORT.test(path);
}

const SINGLETON_ROUTES: ReadonlyArray<[RegExp, ConfigResourceKind, string]> = [
    [configRoute("key-chain/providers/config"), "KmsConfig", "kms"],
    [configRoute("key-chain/access/default"), "KeyChainDefaults", "defaults"],
    [configRoute("issuer/config"), "IssuanceConfig", "issuance"],
    [configRoute("session-config"), "Tenant", "tenant"],
    [configRoute("status-list-config"), "Tenant", "tenant"],
];

/**
 * The collection routes with the field of the body that names the resource.
 * Each has an item route below it, with the ID as its last segment.
 */
const RESOURCE_ROUTES: ReadonlyArray<
    [string, ConfigResourceKind, "id" | "clientId"]
> = [
    ["client", "Client", "clientId"],
    ["issuer/credentials", "CredentialConfig", "id"],
    ["issuer/policies", "IssuancePolicy", "id"],
    ["verifier/config", "PresentationConfig", "id"],
    ["issuer/attribute-providers", "AttributeProvider", "id"],
    ["issuer/webhook-endpoints", "WebhookEndpoint", "id"],
    ["key-chain", "KeyChain", "id"],
    ["trust-list", "TrustList", "id"],
    ["federation-trust-anchor", "FederationTrustAnchor", "id"],
    ["status-lists", "StatusList", "id"],
    // Only /secrets itself: the secrets of an OIDC client are below another
    // path.
    ["secrets", "Secret", "id"],
];
const ITEM_ROUTES = RESOURCE_ROUTES.map(
    ([route, kind]) => [configRoute(`${route}/:id`), kind] as const,
);
const COLLECTION_ROUTES = RESOURCE_ROUTES.map(
    ([route, kind, idField]) => [configRoute(route), kind, idField] as const,
);

/**
 * An ID from a request body. The body is not validated yet when it is read
 * here, and every schema of these routes takes a string as ID and coerces
 * nothing. So only a non-empty string names a resource: with anything else
 * the request is refused by validation before a handler runs.
 */
function idOf(value: unknown): string | undefined {
    return typeof value === "string" && value ? value : undefined;
}

/** Bundle operations and reconciling write no config resource. */
function isNotAConfigWrite(method: string, path: string): boolean {
    return (
        BUNDLE_OPERATIONS.test(path) ||
        (method === "POST" && RECONCILE.test(path))
    );
}

function tenantMatch(
    path: string,
    body: Record<string, unknown> | undefined,
): ConfigResourceRouteMatch | undefined {
    const item = TENANT_ITEM.exec(path);
    if (item) {
        return {
            kind: "Tenant",
            id: "tenant",
            create: false,
            tenantId: decodedPathSegment(item[1]),
        };
    }
    if (!TENANT.test(path)) return undefined;
    const tenantId = idOf(body?.id);
    return tenantId
        ? { kind: "Tenant", id: "tenant", create: true, tenantId }
        : undefined;
}

function singletonMatch(
    method: string,
    path: string,
): ConfigResourceRouteMatch | undefined {
    for (const [pattern, kind, id] of SINGLETON_ROUTES) {
        if (pattern.test(path)) return { kind, id, create: method === "POST" };
    }
    return undefined;
}

function itemMatch(path: string): ConfigResourceRouteMatch | undefined {
    const rotateSecret = ROTATE_SECRET.exec(path);
    if (rotateSecret) {
        return {
            kind: "Client",
            id: decodedPathSegment(rotateSecret[1]),
            create: false,
            crossTenant: true,
        };
    }
    for (const [pattern, kind] of ITEM_ROUTES) {
        const result = pattern.exec(path);
        if (result) {
            return { kind, id: decodedPathSegment(result[1]), create: false };
        }
    }
    return undefined;
}

function collectionMatch(
    path: string,
    body: Record<string, unknown> | undefined,
): ConfigResourceRouteMatch | undefined {
    for (const [pattern, kind, idField] of COLLECTION_ROUTES) {
        if (!pattern.test(path)) continue;
        // The routes are disjoint: no other pattern matches this path.
        const id = idOf(body?.[idField]);
        return id ? { kind, id, create: true } : undefined;
    }
    return undefined;
}

/**
 * Tells which config resource a request writes, from its path. The path is
 * read as Express routes it ({@link configRoute}), and the ID as the handler
 * receives it. A path the handler accepts but this does not recognise would
 * skip the file-managed check and the tenant's configuration lock
 * (ConfigGenerationInterceptor).
 */
@Injectable()
export class ConfigResourceRouteService {
    match(
        method: string,
        path: string,
        body?: Record<string, unknown>,
    ): ConfigResourceRouteMatch | undefined {
        if (isNotAConfigWrite(method, path)) return undefined;
        // An import names its key chain in the body, if at all.
        if (isKeyImport(method, path)) {
            const id = idOf(body?.id);
            return id ? { kind: "KeyChain", id, create: true } : undefined;
        }
        return (
            tenantMatch(path, body) ??
            singletonMatch(method, path) ??
            itemMatch(path) ??
            collectionMatch(path, body)
        );
    }
}
