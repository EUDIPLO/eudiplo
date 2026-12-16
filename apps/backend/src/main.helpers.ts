import {
    type INestApplication,
    RequestMethod,
    type RouteConflictPolicy,
} from "@nestjs/common";
import type {
    CorsOptions,
    CorsOptionsDelegate,
} from "@nestjs/common/interfaces/external/cors-options.interface.js";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { OpenAPIObject } from "@nestjs/swagger";

/**
 * Two routes with the same method, path, host and version stop the backend at
 * startup instead of one silently never matching. Overlapping routes
 * (`/key-chain/providers` next to `/key-chain/:id`) are allowed: in the right
 * order they are intended, and `test/route-conflicts.e2e-spec.ts` fails when
 * one makes another unreachable. `routeResolutionStrategy: "specificity"`
 * would prevent that at runtime too, but it changes the registration order of
 * every existing route, wallet-facing ones included.
 */
export const ROUTE_CONFLICT_POLICY: RouteConflictPolicy = {
    duplicate: "error",
    shadow: "off",
};

/** Media types of encrypted (JWE) credential and deferred credential requests. */
const ENCRYPTED_REQUEST_MEDIA_TYPES = [
    "application/jwt",
    "application/openid4vci-credential-request+jwt",
];

/**
 * Register the body parsers with explicit size limits. Encrypted credential
 * requests (JWE compact serialization) are read as text; this parser is
 * registered before the JSON parser so it takes precedence for these types.
 */
export function configureBodyParsers(
    app: Pick<NestExpressApplication, "useBodyParser">,
): void {
    app.useBodyParser("text", {
        type: ENCRYPTED_REQUEST_MEDIA_TYPES,
        limit: "10mb",
    });
    app.useBodyParser("json", { limit: "10mb" });
}

/**
 * Routes excluded from the automatic `/api` global prefix.
 * Wallet-facing and infrastructure endpoints stay at the root path for protocol
 * compliance and discoverability. The integrated OAuth2 token endpoint is
 * already mounted under `/api` so firewalls can treat it as part of the admin
 * surface without receiving a duplicate `/api/api` prefix.
 */
export const GLOBAL_PREFIX_EXCLUSIONS: {
    path: string;
    method: RequestMethod;
}[] = [
    // Infrastructure
    { path: "/", method: RequestMethod.GET },
    { path: "health", method: RequestMethod.ALL },
    // Admin authentication
    { path: "api/oauth2/{*path}", method: RequestMethod.ALL },
    // Discovery
    { path: ".well-known/{*path}", method: RequestMethod.ALL },
    // OID4VCI Protocol
    { path: "issuers/:tenantId/vci/{*path}", method: RequestMethod.ALL },
    { path: "issuers/:tenantId/authorize", method: RequestMethod.ALL },
    { path: "issuers/:tenantId/authorize/{*path}", method: RequestMethod.ALL },
    {
        path: "issuers/:tenantId/authorization-servers/{*path}",
        method: RequestMethod.ALL,
    },
    {
        path: "issuers/:tenantId/credentials-metadata/{*path}",
        method: RequestMethod.ALL,
    },
    { path: "issuers/:tenantId/chained-as/{*path}", method: RequestMethod.ALL },
    // OpenID Federation entity configuration
    {
        path: "issuers/:tenantId/.well-known/openid-federation",
        method: RequestMethod.GET,
    },
    // OID4VP Protocol
    { path: "presentations/:sessionId/oid4vp", method: RequestMethod.ALL },
    {
        path: "presentations/:sessionId/oid4vp/{*path}",
        method: RequestMethod.ALL,
    },
    // OpenID Provider (sign-in with a presentation)
    { path: "verifiers/:tenantId/oidc/{*path}", method: RequestMethod.ALL },
    // ISO 18013-7 Annex C Protocol (org-iso-mdoc via DC API)
    {
        path: "presentations/:walletNonce/iso-18013-7",
        method: RequestMethod.ALL,
    },
    // Public Status & Trust Lists
    {
        path: "issuers/:tenantId/status-management/{*path}",
        method: RequestMethod.ALL,
    },
    { path: "issuers/:tenantId/trust-list/{*path}", method: RequestMethod.ALL },
    // Certificate chains that credentials name in x5u
    {
        path: "issuers/:tenantId/key-chains/:keyChainId/certificates/{*path}",
        method: RequestMethod.GET,
    },
    // Public Storage (credential images, logos)
    { path: "storage/:key", method: RequestMethod.GET },
];

/**
 * Filter an OpenAPI document to only include paths matching (or not matching)
 * a given predicate. Also prunes the tag list to only include tags that are
 * actually referenced by the remaining paths.
 */
export function filterOpenApiPaths(
    document: OpenAPIObject,
    predicate: (path: string) => boolean,
): OpenAPIObject {
    const filteredPaths: OpenAPIObject["paths"] = {};
    const usedTags = new Set<string>();

    for (const [path, pathItem] of Object.entries(document.paths)) {
        if (predicate(path)) {
            filteredPaths[path] = pathItem;
            for (const operation of Object.values(
                pathItem as Record<string, any>,
            )) {
                if (operation?.tags) {
                    for (const tag of operation.tags) {
                        usedTags.add(tag);
                    }
                }
            }
        }
    }

    return {
        ...document,
        paths: filteredPaths,
        tags: document.tags?.filter((tag: { name: string }) =>
            usedTags.has(tag.name),
        ),
    };
}

/**
 * Whether a request path belongs to the management API, i.e. lives under the
 * global `/api` prefix. Express routes case-insensitively, so the check does too.
 */
export function isManagementApiPath(path: string): boolean {
    const normalized = path.toLowerCase();
    return normalized === "/api" || normalized.startsWith("/api/");
}

/**
 * Build the CORS options delegate used when `CORS_ORIGINS` is set.
 *
 * Management API routes (`/api/*`) only answer to the configured origins.
 * Wallet-facing protocol, discovery and public endpoints stay open to all
 * origins, because browser-based flows such as the DC API post wallet
 * responses from the relying party's own frontend.
 */
function createCorsOptionsDelegate(
    allowedOrigins: string[],
): CorsOptionsDelegate<{ path: string }> {
    const restricted: CorsOptions = { origin: allowedOrigins };
    const open: CorsOptions = {};
    return (req, callback) => {
        callback(null, isManagementApiPath(req.path) ? restricted : open);
    };
}

/**
 * Enable CORS on the application. Without allowed origins every origin is
 * accepted on every endpoint; otherwise the management API is restricted to
 * the given origins (see {@link createCorsOptionsDelegate}).
 */
export function configureCors(
    app: INestApplication,
    allowedOrigins: string[],
): void {
    if (allowedOrigins.length === 0) {
        app.enableCors();
        return;
    }
    app.enableCors(createCorsOptionsDelegate(allowedOrigins));
}
