import type { IncomingMessage, ServerResponse } from "node:http";
import {
    type INestApplication,
    Logger,
    RequestMethod,
    type RouteConflictPolicy,
    type SecurityHeadersOptions,
} from "@nestjs/common";
import type {
    CorsOptions,
    CorsOptionsDelegate,
} from "@nestjs/common/interfaces/external/cors-options.interface.js";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { type OpenAPIObject, SwaggerModule } from "@nestjs/swagger";
import { cleanupOpenApiDoc } from "nestjs-zod";
import type { AuthSettings } from "./auth/auth-settings.js";
import { oid4vciBodyParseErrorHandler } from "./oid4vci-body-parse-error.middleware.js";
import { StandardSchemaOpenApi } from "./shared/common/zod/standard-schema-openapi.js";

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
 * A JSON body that does not parse at the wallet-facing OID4VCI endpoints is
 * answered with the endpoint's OID4VCI error code
 * (`oid4vciBodyParseErrorHandler`), right after the JSON parser refuses it.
 */
export function configureBodyParsers(
    app: Pick<NestExpressApplication, "useBodyParser" | "use">,
): void {
    app.useBodyParser("text", {
        type: ENCRYPTED_REQUEST_MEDIA_TYPES,
        limit: "10mb",
    });
    app.useBodyParser("json", { limit: "10mb" });
    app.use(oid4vciBodyParseErrorHandler);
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
    // CRLs that document signer certificates name as distribution point
    {
        path: "issuers/:tenantId/key-chains/:keyChainId/crl",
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
 * Security response headers (`app.useSecurityHeaders()`), helmet 8's defaults
 * except where they would break how EUDIPLO is used:
 *
 * - no `upgrade-insecure-requests`: it rewrites the Swagger UI's own requests
 *   to HTTPS when the backend is served over plain HTTP, as behind a proxy;
 * - `Cross-Origin-Resource-Policy: cross-origin`: the web client and wallets
 *   load logos from `/storage` on another origin with `<img>`;
 * - no `Cross-Origin-Opener-Policy`: a relying party may open the OIDC
 *   sign-in in a popup and needs `window.opener` back after the callback;
 * - `Strict-Transport-Security` only when the backend terminates TLS itself,
 *   without `includeSubDomains`; behind a proxy, the proxy sets it.
 *
 * Pages that need a stricter policy, such as the OIDC sign-in page, set
 * their own headers.
 */
export function securityHeadersOptions(
    tlsEnabled: boolean,
): SecurityHeadersOptions {
    return {
        contentSecurityPolicy: {
            directives: { upgradeInsecureRequests: null },
        },
        crossOriginOpenerPolicy: false,
        crossOriginResourcePolicy: { policy: "cross-origin" },
        strictTransportSecurity: tlsEnabled
            ? { maxAge: 31_536_000, includeSubDomains: false }
            : false,
    };
}

/** Paths of the Swagger UI: the management API and the protocol API. */
const DOCS_PATHS = ["/api/docs", "/docs"];

/**
 * Add origins to the `connect-src` directive of a Content-Security-Policy,
 * creating it with `'self'` when the policy has none.
 */
export function withConnectSources(
    policy: string,
    origins: readonly string[],
): string {
    if (origins.length === 0) return policy;
    const directives = policy.split(";").map((directive) => directive.trim());
    const index = directives.findIndex((directive) =>
        directive.startsWith("connect-src "),
    );
    if (index === -1) {
        return [...directives, `connect-src 'self' ${origins.join(" ")}`].join(
            ";",
        );
    }
    const sources = directives[index].split(/\s+/).slice(1);
    const added = origins.filter((origin) => !sources.includes(origin));
    directives[index] = ["connect-src", ...sources, ...added].join(" ");
    return directives.join(";");
}

/**
 * The URLs the Swagger UI connects to besides its own origin: the token
 * endpoint under `PUBLIC_URL`, and with an external OIDC provider its public
 * and internal issuer (discovery document and token endpoint).
 */
export function docsConnectUrls(
    publicUrl: string,
    authSettings: AuthSettings,
): string[] {
    if (authSettings.mode === "builtin") return [publicUrl];
    return [publicUrl, authSettings.issuer, authSettings.internalIssuer];
}

/**
 * Headers of the Swagger UI: no caching, and a Content-Security-Policy whose
 * `connect-src` allows the origins of `connectUrls` as well. The Swagger UI
 * posts to the token endpoint under `PUBLIC_URL`, which may be another origin
 * than the one the docs are opened on, and with an external OIDC provider it
 * fetches the provider's discovery document and token endpoint from the
 * browser. Call after `app.useSecurityHeaders()`. The URLs are parsed once;
 * one that is not a URL is left out with a warning, so the Swagger UI cannot
 * reach it but the backend starts as before.
 */
export function configureDocsHeaders(
    app: Pick<INestApplication, "use">,
    connectUrls: readonly string[],
    logger: Pick<Logger, "warn"> = new Logger("SwaggerUI"),
): void {
    const origins = new Set<string>();
    for (const url of connectUrls.filter(Boolean)) {
        try {
            origins.add(new URL(url).origin);
        } catch {
            logger.warn(
                `"${url}" is not a URL; the Swagger UI cannot connect to it`,
            );
        }
    }
    for (const path of DOCS_PATHS) {
        app.use(
            path,
            (_req: IncomingMessage, res: ServerResponse, next: () => void) => {
                res.setHeader(
                    "Cache-Control",
                    "no-cache, no-store, must-revalidate",
                );
                res.setHeader("Pragma", "no-cache");
                res.setHeader("Expires", "0");
                const policy = res.getHeader("Content-Security-Policy");
                if (typeof policy === "string") {
                    res.setHeader(
                        "Content-Security-Policy",
                        withConnectSources(policy, [...origins]),
                    );
                }
                next();
            },
        );
    }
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

/**
 * The OpenAPI document of the application. Schemas of `createZodDto` classes
 * come from nestjs-zod, those of parameters validated with a zod schema
 * (`@Body({ schema })`) from {@link StandardSchemaOpenApi}, so both take the
 * same OpenAPI 3.1 form while modules move from one to the other.
 */
export function createOpenApiDocument(
    app: INestApplication,
    config: Omit<OpenAPIObject, "paths">,
): OpenAPIObject {
    const standardSchemas = new StandardSchemaOpenApi();
    const document = SwaggerModule.createDocument(app, config, {
        standardSchemaConverter: standardSchemas.converter,
    });
    return standardSchemas.apply(cleanupOpenApiDoc(document));
}

/** How the start of the backend names the sign-in mode of the management API. */
export function signInMode(mode: AuthSettings["mode"]): string {
    return mode === "builtin"
        ? "Integrated OAuth2 (Client Credentials)"
        : `External OIDC (${mode})`;
}

/**
 * The start of the backend in one line, for `LOG_FORMAT=json`: the banner of
 * the default format spans many lines.
 */
export function startupMessage(start: {
    version: string;
    port: string | number;
    baseUrl: string;
    tlsEnabled: boolean;
    authMode: AuthSettings["mode"];
}): string {
    return `EUDIPLO ${start.version} started on port ${start.port} (${start.baseUrl}), TLS: ${start.tlsEnabled ? "Enabled" : "Disabled"}, Mode: ${signInMode(start.authMode)}`;
}
