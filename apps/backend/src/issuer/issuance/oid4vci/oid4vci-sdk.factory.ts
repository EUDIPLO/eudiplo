import { HttpService } from "@nestjs/axios";
import { Inject, Injectable } from "@nestjs/common";
import {
    type DecryptJweCallback,
    Oauth2ResourceServer,
} from "@openid4vc/oauth2";
import { Openid4vciIssuer } from "@openid4vc/openid4vci";
import { type Jwk } from "@owf/jose";
import { CryptoService } from "../../../crypto/crypto.service.js";
import { OutboundUrlPolicyService } from "../../../webhook/outbound-url-policy.service.js";
import { IssuanceService } from "../../configuration/issuance/issuance.service.js";
import {
    authorizationServerFetch,
    getAuthorizationServerJson,
} from "./adapters/authorization-server-http.js";
import {
    type AuthorizationServerTokenSettings,
    builtInAccessTokenSettings,
    hostedAccessTokenLifetimeSeconds,
} from "./authorization/domain/token-grant-rules.js";
import {
    findHostedServerByJwksUri,
    hostedJwksUri,
} from "./domain/authorization-server-endpoint.js";
import { OID4VCI_SETTINGS, type Oid4vciSettings } from "./oid4vci-settings.js";

/**
 * Creates tenant-scoped `@openid4vc` SDK instances wired to EUDIPLO's crypto
 * callbacks.
 */
@Injectable()
export class Oid4vciSdkFactory {
    private readonly publicUrl: string;
    private readonly ownOrigins: string[];
    private readonly fetch: typeof fetch;

    constructor(
        private readonly cryptoService: CryptoService,
        private readonly issuanceService: IssuanceService,
        private readonly outboundUrlPolicy: OutboundUrlPolicyService,
        http: HttpService,
        @Inject(OID4VCI_SETTINGS) settings: Oid4vciSettings,
    ) {
        this.publicUrl = settings.publicUrl;
        this.ownOrigins = [settings.publicUrl, settings.internalUrl].filter(
            (url): url is string => Boolean(url),
        );
        this.fetch = authorizationServerFetch(http, outboundUrlPolicy);
    }

    /**
     * @param decryptJwe Decrypts encrypted credential requests; only callers
     * that parse one need it.
     */
    issuer(
        tenantId: string,
        sessionId?: string,
        decryptJwe?: DecryptJweCallback,
    ): Openid4vciIssuer {
        return new Openid4vciIssuer({
            callbacks: {
                ...this.cryptoService.getCallbackContext(tenantId, sessionId),
                ...(decryptJwe && { decryptJwe }),
            },
            allowedSkewInSeconds: this.cryptoService.allowedSkewInSeconds,
        });
    }

    /**
     * Resource server for access-token checks. JWKS of the tenant's hosted
     * authorization servers (built-in, chained and OID4VP) are read from the
     * local key chains, so the backend need not reach its own `PUBLIC_URL`.
     * Other JWKS and token introspection requests go through the outbound URL
     * policy.
     */
    resourceServer(tenantId: string, sessionId?: string): Oauth2ResourceServer {
        return new Oauth2ResourceServer({
            callbacks: {
                ...this.cryptoService.getCallbackContext(tenantId, sessionId),
                getJwks: async (jwksUri) =>
                    (await this.resolveLocalJwks(tenantId, jwksUri)) ??
                    this.fetchJwks(jwksUri),
                fetch: this.fetch,
            },
            allowedSkewInSeconds: this.cryptoService.allowedSkewInSeconds,
        });
    }

    /**
     * JWKS of the other authorization servers. EUDIPLO's own origins skip the
     * outbound URL policy: a tenant can name the hosted server of another
     * tenant as an external one.
     */
    private fetchJwks(jwksUri: string): Promise<{ keys: Jwk[] }> {
        return getAuthorizationServerJson(this.outboundUrlPolicy, jwksUri, {
            accept: "application/jwk-set+json, application/json",
            trustedOrigins: this.ownOrigins,
        });
    }

    /** Returns undefined for JWKS URIs of no hosted server of the tenant. */
    private async resolveLocalJwks(tenantId: string, jwksUri: string) {
        const token =
            jwksUri ===
            hostedJwksUri({ kind: "built-in" }, this.publicUrl, tenantId)
                ? builtInAccessTokenSettings(
                      await this.issuanceService.getIssuanceConfigurationOrDefault(
                          tenantId,
                          { store: false },
                      ),
                  )
                : await this.hostedTokenSettings(tenantId, jwksUri);
        if (!token) return undefined;
        const keys =
            await this.cryptoService.keyChainService.getAccessTokenVerificationKeys(
                tenantId,
                token.signingKeyId,
                token.lifetimeSeconds,
            );

        return { keys: keys as Jwk[] };
    }

    /** Token settings of the chained or OID4VP server with its keys at `jwksUri`. */
    private async hostedTokenSettings(tenantId: string, jwksUri: string) {
        if (!jwksUri.startsWith(`${this.publicUrl}/`)) return undefined;
        const { authorizationServers } =
            await this.issuanceService.getIssuanceConfiguration(tenantId);
        const server = findHostedServerByJwksUri(
            authorizationServers ?? [],
            jwksUri,
            this.publicUrl,
            tenantId,
        );
        if (!server) return undefined;
        const { token } = server as {
            token?: AuthorizationServerTokenSettings;
        };
        return {
            signingKeyId: token?.signingKeyId,
            lifetimeSeconds: hostedAccessTokenLifetimeSeconds(token),
        };
    }
}
