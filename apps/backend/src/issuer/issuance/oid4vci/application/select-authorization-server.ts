import type { SessionOfferRequest } from "../../../../session/domain/session-data.js";
import type { IssuanceConfigRepository } from "../../../configuration/issuance/ports/issuance-config.repository.js";
import {
    advertisedAuthorizationServers,
    authorizationServerIssuer,
    toAuthorizationServerEndpoint,
} from "../domain/authorization-server-endpoint.js";
import { AuthorizationServerNotConfigured } from "../domain/authorization-server-errors.js";

export interface AuthorizationServerSelection {
    /** Issuer identifier put into the credential offer grant. */
    issuer: string;
    /** ID of the selected entry, stored as the session's `authorizationServerId`. */
    sessionServerId: string;
    /**
     * Whether the offer grant names the server. OID4VCI 1.0 section 4.1.1
     * allows `authorization_server` only when the credential issuer metadata
     * lists more than one authorization server.
     */
    nameInOffer: boolean;
}

/**
 * Chooses the authorization server a credential offer points to: the
 * explicitly requested one, or otherwise the first enabled server that can be
 * advertised. Pre-authorized codes are redeemed only by the built-in server,
 * so an offer with one never points to another.
 */
export class SelectAuthorizationServer {
    constructor(
        private readonly issuanceConfigs: Pick<
            IssuanceConfigRepository,
            "getForTenant"
        >,
        private readonly publicUrl: string,
    ) {}

    async execute(
        tenantId: string,
        requested: string | undefined,
        flow: SessionOfferRequest["flow"],
    ): Promise<AuthorizationServerSelection> {
        const config = await this.issuanceConfigs.getForTenant(tenantId);
        const credentialIssuer = `${this.publicUrl}/issuers/${tenantId}`;
        const preAuthorized = flow === "pre_authorized_code";
        const allEnabled = (config.authorizationServers ?? []).filter(
            (server) => server.enabled !== false,
        );
        const enabled = preAuthorized
            ? allEnabled.filter((server) => server.type === "built-in")
            : allEnabled;
        const nameInOffer =
            advertisedAuthorizationServers(
                config.authorizationServers ?? [],
                credentialIssuer,
            ).length > 1;

        if (requested) {
            const used = requestedServer(requested, enabled, credentialIssuer);
            if (used) return { ...used, nameInOffer };
            const otherType = allEnabled.some(
                (server) => server.id === requested,
            );
            throw new AuthorizationServerNotConfigured(
                preAuthorized && otherType
                    ? `Authorization server '${requested}' cannot redeem pre-authorized codes; only the built-in server can. Name the built-in server, or use the authorization_code flow.`
                    : `Authorization server '${requested}' is not configured or enabled`,
            );
        }

        const first = enabled.find((server) =>
            issuerOf(server, credentialIssuer),
        );
        const issuer = first && issuerOf(first, credentialIssuer);
        if (issuer) return { issuer, sessionServerId: first.id, nameInOffer };
        throw new AuthorizationServerNotConfigured(
            preAuthorized && allEnabled.length > 0
                ? "A pre_authorized_code offer needs an enabled built-in authorization server; the issuance configuration has none. Enable it, or use the authorization_code flow."
                : "No enabled authorization server configured",
        );
    }
}

type ConfiguredServer = Parameters<typeof toAuthorizationServerEndpoint>[0];

function issuerOf(
    server: ConfiguredServer,
    credentialIssuer: string,
): string | undefined {
    const endpoint = toAuthorizationServerEndpoint(server);
    return endpoint
        ? authorizationServerIssuer(endpoint, credentialIssuer)
        : undefined;
}

/**
 * The entry an offer names. Tokens and the shared chained endpoint resolve an
 * issuer to its first entry, so that one is stored.
 */
function requestedServer(
    requested: string,
    enabled: ConfiguredServer[],
    credentialIssuer: string,
):
    | Pick<AuthorizationServerSelection, "issuer" | "sessionServerId">
    | undefined {
    const issuer = enabled
        .filter((server) => server.id === requested)
        .map((server) => issuerOf(server, credentialIssuer))
        .find(Boolean);
    const used =
        issuer &&
        enabled.find((server) => issuerOf(server, credentialIssuer) === issuer);
    if (!used) return undefined;
    if (used.type === "chained" && used.id !== requested)
        throw new AuthorizationServerNotConfigured(
            `Authorization server '${requested}' is not used: only the first enabled chained server, '${used.id}', is`,
        );
    return { issuer, sessionServerId: used.id };
}
