import {
    Inject,
    Injectable,
    Logger,
    UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
    decodeProtectedHeader,
    type JWTVerifyGetKey,
    type JWTVerifyOptions,
    jwtVerify,
} from "jose";
import { OutboundUrlPolicyService } from "../webhook/outbound-url-policy.service.js";
import { jwksFetcher } from "./adapters/jwks-fetcher.js";
import { JwksKeySet } from "./adapters/jwks-key-set.js";
import {
    AUTH_SETTINGS,
    type AuthSettings,
    type ExternalAuthSettings,
} from "./auth-settings.js";
import { CLIENTS_PROVIDER, ClientsProvider } from "./client/client.provider.js";
import type { ClientData } from "./client/domain/client-data.js";
import {
    accessTokenTypeRefusal,
    idTokenClaimRefusal,
    keycloakClientRefusal,
    keycloakTokenTypeRefusal,
    NOT_A_JWT_MESSAGE,
} from "./domain/access-token-shape.js";
import { claimValue, roleNames } from "./domain/token-claims.js";
import { ACCESS_TOKEN_LIFETIME_SECONDS } from "./jwt.service.js";
import {
    OIDC_ISSUER_METADATA,
    type OidcIssuerMetadata,
} from "./ports/oidc-issuer-metadata.js";
import { effectiveRoles, type Role } from "./roles/role.enum.js";
import { TenantNotFound } from "./tenant/domain/tenant-data.js";
import { TenantService } from "./tenant/tenant.service.js";
import { InternalTokenPayload, TokenPayload } from "./token.decorator.js";

/** What the signature check of an external token compares. */
export interface ExternalTokenChecks {
    issuer: string;
    jwksUri: string;
    /** Checked only when set. */
    audience?: string;
    algorithms: string[];
    /** Origins the operator configured, which skip the outbound URL policy. */
    trustedOrigins: string[];
}

/**
 * Keycloak: the realm's issuer and keys under the internal issuer URL. Other
 * providers: the issuer and keys of the discovery document, which startup
 * loaded, or `OIDC_JWKS_URI`. The audience is required for other providers
 * and checked for Keycloak when it is set.
 */
export function externalTokenChecks(
    settings: ExternalAuthSettings,
    issuerMetadata: OidcIssuerMetadata | null,
): ExternalTokenChecks {
    const algorithms = [settings.algorithm];
    const trustedOrigins = [
        ...new Set(
            [settings.issuer, settings.internalIssuer, settings.jwksUri]
                .filter((url) => url !== undefined)
                .map((url) => new URL(url).origin),
        ),
    ];
    if (settings.mode === "keycloak") {
        return {
            issuer: settings.internalIssuer,
            jwksUri: `${settings.internalIssuer}/protocol/openid-connect/certs`,
            audience: settings.audience,
            algorithms,
            trustedOrigins,
        };
    }
    if (!issuerMetadata) {
        throw new Error(
            "The OIDC discovery document was not loaded for OIDC_PROVIDER=generic",
        );
    }
    return {
        issuer: issuerMetadata.issuer,
        jwksUri: settings.jwksUri ?? issuerMetadata.jwks_uri,
        audience: settings.audience,
        algorithms,
        trustedOrigins,
    };
}

/** The key and the checks of a token's signature and registered claims. */
interface TokenVerification {
    getKey: JWTVerifyGetKey;
    options: JWTVerifyOptions;
}

const jwksLogger = new Logger("JwksKeySet");

/** The token of a `Bearer` header; the scheme is not case-sensitive (RFC 7235, section 2.1). */
function bearerToken(authorization: string | undefined): string | undefined {
    const [scheme, token] = authorization?.trim().split(/\s+/, 2) ?? [];
    return scheme?.toLowerCase() === "bearer" ? token : undefined;
}

/** Checks the access tokens of the management API and resolves their caller. */
@Injectable()
export class JwtStrategy {
    /** The external provider, or undefined for the built-in server. */
    private readonly external?: ExternalAuthSettings;
    private readonly verification: TokenVerification;

    constructor(
        configService: ConfigService,
        private readonly tenantService: TenantService,
        @Inject(CLIENTS_PROVIDER)
        private readonly clientsProvider: ClientsProvider,
        @Inject(AUTH_SETTINGS) settings: AuthSettings,
        @Inject(OIDC_ISSUER_METADATA)
        issuerMetadata: OidcIssuerMetadata | null,
        outboundUrlPolicy: OutboundUrlPolicyService,
    ) {
        if (settings.mode === "builtin") {
            this.verification =
                JwtStrategy.integratedVerification(configService);
        } else {
            this.external = settings;
            this.verification = JwtStrategy.externalVerification(
                externalTokenChecks(settings, issuerMetadata),
                outboundUrlPolicy,
            );
        }
    }

    /**
     * The caller a request's `Authorization` header stands for. Throws
     * UnauthorizedException when the token is missing or refused; other
     * errors, such as a failed client lookup, pass through.
     */
    async authenticate(
        authorization: string | undefined,
    ): Promise<TokenPayload> {
        const token = bearerToken(authorization);
        if (!token) {
            throw new UnauthorizedException();
        }
        if (token.split(".").length !== 3) {
            throw new UnauthorizedException(NOT_A_JWT_MESSAGE);
        }
        if (this.external) {
            JwtStrategy.assertAccessTokenType(token);
        }
        return this.validate(await this.verify(token));
    }

    /** The claims of a token that passes the signature, issuer, audience and time checks. */
    private async verify(token: string): Promise<InternalTokenPayload> {
        const { getKey, options } = this.verification;
        try {
            const { payload } = await jwtVerify<InternalTokenPayload>(
                token,
                getKey,
                options,
            );
            return payload;
        } catch {
            // The caller learns no reason, also not that the key is unknown.
            throw new UnauthorizedException();
        }
    }

    /**
     * Refuses a token whose JWS header names another type than an access
     * token before its key is looked up, so that ID, logout and other tokens
     * of the provider fail with the reason even when they carry the audience.
     */
    private static assertAccessTokenType(token: string) {
        let header: { typ?: unknown };
        try {
            header = decodeProtectedHeader(token);
        } catch {
            // A header that cannot be read fails in the signature check.
            return;
        }
        const refusal = accessTokenTypeRefusal(header);
        if (refusal) {
            throw new UnauthorizedException(refusal);
        }
    }

    private static externalVerification(
        checks: ExternalTokenChecks,
        outboundUrlPolicy: OutboundUrlPolicyService,
    ): TokenVerification {
        const keySet = new JwksKeySet({
            jwksUri: checks.jwksUri,
            fetcher: jwksFetcher(outboundUrlPolicy, checks.trustedOrigins),
            onFetchError: (error) =>
                jwksLogger.warn(
                    `Could not fetch the key set of the identity provider: ${error instanceof Error ? error.message : String(error)}`,
                ),
            onShortKey: (kid) =>
                jwksLogger.warn(
                    `The RSA key '${kid ?? "(no kid)"}' of the identity provider has under 2048 bits, so tokens signed with it are refused`,
                ),
        });
        return {
            getKey: ({ kid }) =>
                keySet.getKey(typeof kid === "string" ? kid : undefined),
            options: {
                algorithms: checks.algorithms,
                issuer: checks.issuer,
                // An unset audience is not checked.
                audience: checks.audience || undefined,
            },
        };
    }

    private static integratedVerification(
        configService: ConfigService,
    ): TokenVerification {
        const secret = new TextEncoder().encode(
            configService.getOrThrow<string>("MASTER_SECRET"),
        );
        return {
            getKey: () => secret,
            options: {
                algorithms: ["HS256"],
                // Checked only when JWT_ISSUER is configured.
                issuer: configService.get<string>("JWT_ISSUER") || undefined,
            },
        };
    }

    /**
     * Validate the JWT payload and resolve the tenant and the client.
     * @param payload The JWT payload
     * @returns The validated payload with tenant and client info
     */
    async validate(payload: InternalTokenPayload): Promise<TokenPayload> {
        const result = await (this.external
            ? this.validateExternalToken(payload, this.external)
            : this.validateIntegratedToken(payload));
        // Every check after this one sees the roles the assigned ones imply.
        return {
            ...result,
            roles: effectiveRoles(result.roles ?? []) as Role[],
            claims: payload,
        };
    }

    /**
     * A token of the built-in server is accepted only while its client exists
     * in the tenant the token names. Roles and resource limits come from the
     * stored client, so deleting or changing a client applies to the tokens
     * it already has. Tokens issued for an earlier client with this ID or an
     * earlier secret are rejected. The client lookup is the one every request
     * already did.
     */
    private async validateIntegratedToken(
        payload: InternalTokenPayload,
    ): Promise<TokenPayload> {
        // Before 10.0 the token endpoint also returned a refresh token with
        // the same claims and a lifetime of 30 days. Its access tokens could
        // span a second more, as iat and exp were read from separate clocks.
        if (
            payload.iat === undefined ||
            payload.exp === undefined ||
            payload.exp - payload.iat > ACCESS_TOKEN_LIFETIME_SECONDS + 60
        ) {
            throw new UnauthorizedException("Not an access token");
        }
        const client = payload.sub
            ? await this.clientsProvider.getClientById(payload.sub)
            : null;
        if (!client) {
            throw new UnauthorizedException(
                "The client of this token does not exist",
            );
        }
        // The root client has no tenant: both are null for its tokens.
        JwtStrategy.assertSameTenant(client, payload.tenant_id);
        JwtStrategy.assertIssuedForCredentials(client, payload.credentials_at);
        // Clients go with their tenant, so it exists.
        const tenantEntity = client.tenantId
            ? await this.tenantService.getTenant(client.tenantId)
            : undefined;

        return {
            entity: tenantEntity,
            roles: client.roles,
            client,
            subject: payload.sub,
        };
    }

    /**
     * Tokens of the identity provider are checked without asking it. People
     * sign in through the web client's public client and the bootstrap client
     * has no record here, so a token whose client has no record keeps the
     * roles of its claims and gets no resource limits; with Keycloak and
     * without `OIDC_AUDIENCE`, only these two clients may lack a record. With
     * `OIDC_PROVIDER=generic` only records left from an earlier mode exist,
     * matched by `azp`, `client_id` or `sub`. Deleting a client removes it
     * from Keycloak, which issues no new tokens to it, and its record; with
     * `OIDC_AUDIENCE` set, tokens it already has stay valid until they
     * expire.
     */
    private async validateExternalToken(
        payload: InternalTokenPayload,
        settings: ExternalAuthSettings,
    ): Promise<TokenPayload> {
        // The signature check accepts tokens without exp, which never expire.
        if (typeof payload.exp !== "number") {
            throw new UnauthorizedException("Access token has no expiry");
        }
        // ID tokens are signed with the same keys; without OIDC_AUDIENCE,
        // Keycloak's for any client of the realm pass the signature check.
        const refusal =
            idTokenClaimRefusal(payload) ??
            (settings.mode === "keycloak"
                ? keycloakTokenTypeRefusal(payload)
                : undefined);
        if (refusal) {
            throw new UnauthorizedException(refusal);
        }
        const tenantId = (payload as any)[settings.tenantClaim] as
            | string
            | undefined;

        // Keycloak puts the client ID into azp (authorized party) or client_id.
        const subject = (payload as any).sub as string | undefined;
        const authorizedParty =
            ((payload as any).azp as string | undefined) ||
            ((payload as any).client_id as string | undefined);
        const clientId = authorizedParty || subject;
        // A failed lookup must not drop the client's limits.
        const client = clientId
            ? await this.clientsProvider.getClientById(clientId)
            : null;
        if (client) {
            JwtStrategy.assertSameTenant(client, tenantId);
        }
        // With OIDC_AUDIENCE, the operator chose the clients whose tokens
        // carry it; other providers require it.
        const clientRefusal =
            settings.mode === "keycloak" && !settings.audience
                ? keycloakClientRefusal(
                      authorizedParty,
                      [settings.uiClientId, settings.bootstrapClientId],
                      client?.clientId,
                  )
                : undefined;
        if (clientRefusal) {
            throw new UnauthorizedException(clientRefusal);
        }

        const tenantEntity = await this.findTenant(tenantId, payload.iat);

        return {
            entity: tenantEntity,
            roles: JwtStrategy.externalRoles(payload, settings.rolesClaim),
            client: client ?? undefined,
            subject,
            authorizedParty,
        };
    }

    /**
     * The roles of an external token: from `OIDC_ROLES_CLAIM`, or else from
     * `roles` or Keycloak's `realm_access.roles`.
     */
    private static externalRoles(
        payload: InternalTokenPayload,
        rolesClaim: string | undefined,
    ): Role[] {
        // Only arrays of strings count: String#includes would match parts of a string claim.
        const claim = rolesClaim
            ? claimValue(payload, rolesClaim)
            : payload.roles || (payload as any).realm_access?.roles;
        return roleNames(claim) as Role[];
    }

    /**
     * A client of another tenant than the token's: client IDs are unique, so
     * the token's own client was deleted and its ID reused.
     */
    private static assertSameTenant(
        client: ClientData,
        tenantId: string | null | undefined,
    ) {
        if ((client.tenantId ?? null) !== (tenantId ?? null)) {
            throw new UnauthorizedException(
                "The client of this token does not exist",
            );
        }
    }

    /**
     * A token naming other credentials than the client's current ones belongs
     * to an earlier client with this ID, or to an old secret. The token
     * endpoint reads them with the secret, so a change while a token is being
     * issued ends that token too; comparing with `iat` would not.
     */
    private static assertIssuedForCredentials(
        client: ClientData,
        credentialsAt: number | undefined,
    ) {
        const current = client.tokensValidAfter;
        if (current && credentialsAt !== current.getTime()) {
            throw new UnauthorizedException(
                "This token was issued for the client's earlier credentials",
            );
        }
    }

    /**
     * The tenant an external token names, or `undefined` when there is none;
     * other errors fail. A token issued before the tenant was created again
     * may name the deleted tenant with that ID and is refused.
     */
    private async findTenant(
        tenantId: string | undefined,
        issuedAt: number | undefined,
    ) {
        if (!tenantId) {
            return undefined;
        }
        const tenant = await this.tenantService
            .getTenantOfToken(tenantId, issuedAt)
            .catch((error) => {
                if (error instanceof TenantNotFound) {
                    return undefined;
                }
                throw error;
            });
        if (tenant === "former") {
            throw new UnauthorizedException(
                "This token was issued before its tenant was created or its delete failed; get a new one",
            );
        }
        if (tenant === "deleting") {
            throw new UnauthorizedException("The tenant is being deleted");
        }
        return tenant;
    }
}
