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
 * Routes under a config resource's path that write no config resource:
 * bundle operations, and reconciling, which changes status values, not a
 * status list's configuration.
 */
function isNotAConfigWrite(method: string, path: string): boolean {
    return (
        /^\/(?:api\/)?config-bundles(?:\/|$)/i.test(path) ||
        (method === "POST" &&
            /^\/(?:api\/)?status-lists\/reconcile\/?$/i.test(path))
    );
}

/**
 * Tells which config resource a request writes, from its path. The path is
 * read as Express routes it: without regard to case, and with the ID decoded.
 * A path the handler accepts but this does not recognise would skip the
 * file-managed check and the tenant's configuration lock
 * (ConfigGenerationInterceptor).
 *
 * Every pattern covers the whole path of its route, from the optional `api`
 * prefix on. A pattern that only looked at the end of a path would take a
 * resource of another kind for its own: `DELETE /api/key-chain/tenant` is no
 * request to the tenant route, and its body names no tenant.
 */
@Injectable()
export class ConfigResourceRouteService {
    match(
        method: string,
        path: string,
        body?: Record<string, unknown>,
    ): ConfigResourceRouteMatch | undefined {
        if (isNotAConfigWrite(method, path)) return undefined;

        const tenantItem = /^\/(?:api\/)?tenant\/([^/]+)\/?$/i.exec(path);
        if (tenantItem) {
            return {
                kind: "Tenant",
                id: "tenant",
                create: false,
                tenantId: decodedPathSegment(tenantItem[1]),
            };
        }
        if (/^\/(?:api\/)?tenant\/?$/i.test(path) && body?.id) {
            return {
                kind: "Tenant",
                id: "tenant",
                create: true,
                tenantId: String(body.id),
            };
        }

        const singletonRoutes: Array<[RegExp, ConfigResourceKind, string]> = [
            [
                /^\/(?:api\/)?key-chain\/providers\/config\/?$/i,
                "KmsConfig",
                "kms",
            ],
            [
                /^\/(?:api\/)?key-chain\/access\/default\/?$/i,
                "KeyChainDefaults",
                "defaults",
            ],
            [/^\/(?:api\/)?issuer\/config\/?$/i, "IssuanceConfig", "issuance"],
            [/^\/(?:api\/)?session-config\/?$/i, "Tenant", "tenant"],
            [/^\/(?:api\/)?status-list-config\/?$/i, "Tenant", "tenant"],
        ];
        for (const [pattern, kind, id] of singletonRoutes) {
            if (pattern.test(path))
                return { kind, id, create: method === "POST" };
        }

        const rotateSecret =
            /^\/(?:api\/)?client\/([^/]+)\/rotate-secret\/?$/i.exec(path);
        if (rotateSecret) {
            return {
                kind: "Client",
                id: decodedPathSegment(rotateSecret[1]),
                create: false,
                crossTenant: true,
            };
        }

        // Only POST reaches the import route; with another method the same
        // path names a key chain whose ID is "import", in any case.
        if (
            method === "POST" &&
            /^\/(?:api\/)?key-chain\/import\/?$/i.test(path)
        ) {
            return body?.id
                ? { kind: "KeyChain", id: String(body.id), create: true }
                : undefined;
        }

        const itemRoutes: Array<[RegExp, ConfigResourceKind]> = [
            [/^\/(?:api\/)?client\/([^/]+)\/?$/i, "Client"],
            [
                /^\/(?:api\/)?issuer\/credentials\/([^/]+)\/?$/i,
                "CredentialConfig",
            ],
            [/^\/(?:api\/)?issuer\/policies\/([^/]+)\/?$/i, "IssuancePolicy"],
            [
                /^\/(?:api\/)?verifier\/config\/([^/]+)\/?$/i,
                "PresentationConfig",
            ],
            [
                /^\/(?:api\/)?issuer\/attribute-providers\/([^/]+)\/?$/i,
                "AttributeProvider",
            ],
            [
                /^\/(?:api\/)?issuer\/webhook-endpoints\/([^/]+)\/?$/i,
                "WebhookEndpoint",
            ],
            [/^\/(?:api\/)?key-chain\/([^/]+)\/?$/i, "KeyChain"],
            [/^\/(?:api\/)?trust-list\/([^/]+)\/?$/i, "TrustList"],
            [
                /^\/(?:api\/)?federation-trust-anchor\/([^/]+)\/?$/i,
                "FederationTrustAnchor",
            ],
            [/^\/(?:api\/)?status-lists\/([^/]+)\/?$/i, "StatusList"],
            // Only /secrets itself: the secrets of an OIDC client are below
            // another path.
            [/^\/(?:api\/)?secrets\/([^/]+)\/?$/i, "Secret"],
        ];
        for (const [pattern, kind] of itemRoutes) {
            const result = pattern.exec(path);
            if (result)
                return {
                    kind,
                    id: decodedPathSegment(result[1]),
                    create: false,
                };
        }

        const collectionRoutes: Array<
            [RegExp, ConfigResourceKind, "id" | "clientId"]
        > = [
            [/^\/(?:api\/)?client\/?$/i, "Client", "clientId"],
            [/^\/(?:api\/)?issuer\/credentials\/?$/i, "CredentialConfig", "id"],
            [/^\/(?:api\/)?issuer\/policies\/?$/i, "IssuancePolicy", "id"],
            [/^\/(?:api\/)?verifier\/config\/?$/i, "PresentationConfig", "id"],
            [
                /^\/(?:api\/)?issuer\/attribute-providers\/?$/i,
                "AttributeProvider",
                "id",
            ],
            [
                /^\/(?:api\/)?issuer\/webhook-endpoints\/?$/i,
                "WebhookEndpoint",
                "id",
            ],
            [/^\/(?:api\/)?key-chain\/?$/i, "KeyChain", "id"],
            [/^\/(?:api\/)?trust-list\/?$/i, "TrustList", "id"],
            [
                /^\/(?:api\/)?federation-trust-anchor\/?$/i,
                "FederationTrustAnchor",
                "id",
            ],
            [/^\/(?:api\/)?status-lists\/?$/i, "StatusList", "id"],
            [/^\/(?:api\/)?secrets\/?$/i, "Secret", "id"],
        ];
        for (const [pattern, kind, idField] of collectionRoutes) {
            const id = body?.[idField];
            if (pattern.test(path) && id) {
                return { kind, id: String(id), create: true };
            }
        }
        return undefined;
    }
}
