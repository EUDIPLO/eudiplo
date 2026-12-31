import type { IssuanceService } from "../../../configuration/issuance/issuance.service.js";
import type { AuthorizationServersService } from "../authorization/authorization-servers/authorization-servers.service.js";
import type { AuthorizeService } from "../authorization/authorize/authorize.service.js";
import type { ChainedAsService } from "../authorization/chained-as/chained-as.service.js";
import type { AccessTokenOrigin } from "../authorization/domain/chained-as-session.js";
import {
    authorizationServerIssuer,
    toAuthorizationServerEndpoint,
} from "../domain/authorization-server-endpoint.js";
import type { Oid4vciSettings } from "../oid4vci-settings.js";
import type { CredentialAuthorizationSources } from "../ports/credential-authorization-sources.js";

export class ConfiguredCredentialAuthorizationSources
    implements CredentialAuthorizationSources
{
    constructor(
        private readonly authorization: AuthorizeService,
        private readonly servers: AuthorizationServersService,
        private readonly chained: ChainedAsService,
        private readonly issuance: IssuanceService,
        private readonly settings: Oid4vciSettings,
    ) {}
    async tokenIssuers(tenantId: string) {
        const localIssuer = this.authorization.getAuthzIssuer(tenantId);
        const chainedIssuer = `${this.settings.publicUrl}/issuers/${tenantId}/chained-as`;
        const hasChainedAuthorizationServer =
            await this.servers.hasEnabledChainedAuthorizationServer(tenantId);
        const managedAuthorizationServerIssuers = new Set(
            await this.servers.getAuthorizationServerIssuerUrls(tenantId),
        );
        return {
            localIssuer,
            chainedIssuer,
            hasChainedAuthorizationServer,
            managedAuthorizationServerIssuers,
        };
    }
    async externalServer(tenantId: string, issuer: string) {
        const advertised = (
            await this.servers.getExternalAuthorizationServerUrls(tenantId)
        ).includes(issuer);
        if (!advertised) return { advertised };
        const config = (
            await this.issuance.getIssuanceConfiguration(tenantId)
        ).authorizationServers.find(
            (server) =>
                server.type === "external" &&
                server.enabled !== false &&
                (server as { issuer?: string }).issuer === issuer,
        ) as { id: string; sessionBinding?: { claim: string } } | undefined;
        return {
            advertised,
            configuration: config
                ? { id: config.id, bindingClaim: config.sessionBinding?.claim }
                : undefined,
        };
    }
    async authorizationServerId(tenantId: string, issuer: string) {
        const credentialIssuer = `${this.settings.publicUrl}/issuers/${tenantId}`;
        // A tenant without a stored configuration uses the default
        // built-in entry.
        const { authorizationServers } =
            await this.issuance.getIssuanceConfigurationOrDefault(tenantId, {
                store: false,
            });
        return (authorizationServers ?? []).find((server) => {
            if (server.enabled === false) return false;
            const endpoint = toAuthorizationServerEndpoint(server);
            return (
                endpoint !== undefined &&
                // The chained issuer names no single entry.
                endpoint.kind !== "chained-as" &&
                authorizationServerIssuer(endpoint, credentialIssuer) === issuer
            );
        })?.id;
    }
    async chainedAuthorizationServerId(
        tenantId: string,
        entryId: string | undefined,
        upstreamIssuer: string | undefined,
        upstreamClientId: string | undefined,
    ) {
        if (!entryId || !upstreamIssuer || !upstreamClientId) return undefined;
        const { authorizationServers } =
            await this.issuance.getIssuanceConfigurationOrDefault(tenantId, {
                store: false,
            });
        return (authorizationServers ?? []).find((server) => {
            const { upstream } = server as {
                upstream?: { issuer?: string; clientId?: string };
            };
            return (
                // As the chained server sees it: an entry without `upstream`
                // is none.
                toAuthorizationServerEndpoint(server)?.kind === "chained-as" &&
                server.enabled !== false &&
                server.id === entryId &&
                // Another value means the entry's identity provider or
                // client was replaced since the login.
                upstream?.issuer === upstreamIssuer &&
                upstream?.clientId === upstreamClientId
            );
        })?.id;
    }
    upstreamIdentity(
        tenantId: string,
        issuerState: string,
        token: AccessTokenOrigin,
    ) {
        return this.chained.getUpstreamIdentity(tenantId, issuerState, token);
    }
}
