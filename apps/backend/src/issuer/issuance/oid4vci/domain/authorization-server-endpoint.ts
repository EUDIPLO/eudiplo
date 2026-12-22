import type { ManagedAuthorizationServerData } from "../../../configuration/issuance/domain/issuance-configuration.js";

/** An authorization server hosted by EUDIPLO for the tenant. */
export type HostedAuthorizationServer =
    | { kind: "built-in" }
    | { kind: "oid4vp"; id: string }
    | { kind: "chained-as" };

/** An authorization server entry that can be advertised to wallets. */
export type AuthorizationServerEndpoint =
    | { kind: "external"; issuer: string }
    | HostedAuthorizationServer;

type ConfiguredServer = ManagedAuthorizationServerData & {
    issuer?: unknown;
    upstream?: unknown;
};

/**
 * Classifies a configured authorization server entry. Returns `undefined` for
 * entries that cannot be advertised (for example a chained server without
 * upstream configuration). The `enabled` flag is not evaluated here.
 */
export function toAuthorizationServerEndpoint(
    server: ManagedAuthorizationServerData,
): AuthorizationServerEndpoint | undefined {
    const entry = server as ConfiguredServer;
    switch (entry.type) {
        case "external":
            return typeof entry.issuer === "string" && entry.issuer.length > 0
                ? { kind: "external", issuer: entry.issuer }
                : undefined;
        case "oid4vp":
            return typeof entry.id === "string" && entry.id.length > 0
                ? { kind: "oid4vp", id: entry.id }
                : undefined;
        case "built-in":
            return { kind: "built-in" };
        case "chained":
            return entry.upstream ? { kind: "chained-as" } : undefined;
        default:
            return undefined;
    }
}

/**
 * The issuer identifier wallets use for an authorization server.
 * @param credentialIssuer The tenant's credential issuer URL
 *   (`<PUBLIC_URL>/issuers/<tenantId>`), which is also the built-in AS issuer.
 */
export function authorizationServerIssuer(
    endpoint: AuthorizationServerEndpoint,
    credentialIssuer: string,
): string {
    switch (endpoint.kind) {
        case "external":
            return endpoint.issuer;
        case "built-in":
            return credentialIssuer;
        case "oid4vp":
            return `${credentialIssuer}/authorization-servers/${endpoint.id}`;
        case "chained-as":
            return `${credentialIssuer}/chained-as`;
    }
}

/** Where EUDIPLO publishes the keys of an authorization server it hosts. */
export function hostedJwksUri(
    endpoint: HostedAuthorizationServer,
    publicUrl: string,
    tenantId: string,
): string {
    // The JWKS paths mirror the issuer identifiers below the well-known path.
    return authorizationServerIssuer(
        endpoint,
        `${publicUrl}/.well-known/jwks.json/issuers/${tenantId}`,
    );
}

/** The enabled hosted server of the tenant whose keys are at `jwksUri`. */
export function findHostedServerByJwksUri<
    T extends ManagedAuthorizationServerData,
>(
    servers: readonly T[],
    jwksUri: string,
    publicUrl: string,
    tenantId: string,
): T | undefined {
    return servers.find((server) => {
        if (server.enabled === false) return false;
        const endpoint = toAuthorizationServerEndpoint(server);
        return (
            endpoint !== undefined &&
            endpoint.kind !== "external" &&
            hostedJwksUri(endpoint, publicUrl, tenantId) === jwksUri
        );
    });
}

/** An authorization server as the credential issuer metadata lists it. */
export interface AdvertisedAuthorizationServer {
    issuer: string;
    endpoint: AuthorizationServerEndpoint;
}

/**
 * The authorization servers the credential issuer metadata lists in
 * `authorization_servers`: enabled entries that can be advertised, once per
 * issuer identifier, in configuration order.
 * @param credentialIssuer The tenant's credential issuer URL.
 */
export function advertisedAuthorizationServers(
    servers: readonly ManagedAuthorizationServerData[],
    credentialIssuer: string,
): AdvertisedAuthorizationServer[] {
    const advertised: AdvertisedAuthorizationServer[] = [];
    for (const server of servers) {
        if (server.enabled === false) continue;
        const endpoint = toAuthorizationServerEndpoint(server);
        if (!endpoint) continue;
        const issuer = authorizationServerIssuer(endpoint, credentialIssuer);
        if (advertised.some((entry) => entry.issuer === issuer)) continue;
        advertised.push({ issuer, endpoint });
    }
    return advertised;
}
