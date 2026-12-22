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
    /** Value stored as the session's `authorizationServerId`. */
    sessionServerId?: string;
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
            for (const server of enabled) {
                if (server.id !== requested) continue;
                const endpoint = toAuthorizationServerEndpoint(server);
                if (endpoint) {
                    const issuer = authorizationServerIssuer(
                        endpoint,
                        credentialIssuer,
                    );
                    // Historical behavior: an explicit selection stores the
                    // resolved issuer URL, not the configured server id.
                    return { issuer, sessionServerId: issuer, nameInOffer };
                }
            }
            if (
                preAuthorized &&
                allEnabled.some((server) => server.id === requested)
            )
                throw new AuthorizationServerNotConfigured(
                    `Authorization server '${requested}' cannot redeem pre-authorized codes; only the built-in server can. Name the built-in server, or use the authorization_code flow.`,
                );
            throw new AuthorizationServerNotConfigured(
                `Authorization server '${requested}' is not configured or enabled`,
            );
        }

        for (const server of enabled) {
            const endpoint = toAuthorizationServerEndpoint(server);
            if (endpoint) {
                return {
                    issuer: authorizationServerIssuer(
                        endpoint,
                        credentialIssuer,
                    ),
                    sessionServerId: enabled[0]?.id,
                    nameInOffer,
                };
            }
        }
        throw new AuthorizationServerNotConfigured(
            preAuthorized && allEnabled.length > 0
                ? "A pre_authorized_code offer needs an enabled built-in authorization server; the issuance configuration has none. Enable it, or use the authorization_code flow."
                : "No enabled authorization server configured",
        );
    }
}
