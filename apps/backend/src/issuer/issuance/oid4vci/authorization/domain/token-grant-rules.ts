import { createHash } from "node:crypto";
import { preAuthorizedCodeGrantIdentifier } from "@openid4vc/oauth2";
import { calculateJwkThumbprint, decodeJwt, type JWK } from "jose";
import { offeredConfigurationIds } from "../../domain/offered-configuration-ids.js";
import { grantedAuthorizationDetails } from "./authorization-details.js";
import { OAuthError } from "./oauth-error.js";
import type { WalletAttestationPolicyConfig } from "./wallet-attestation-policy.js";

/** OID4VCI Section 6.3 brute-force protection default for `tx_code`. */
export const DEFAULT_TX_CODE_MAX_ATTEMPTS = 5;

export const TX_CODE_LOCKED_DESCRIPTION =
    "Too many failed tx_code attempts. The pre-authorized code has been invalidated.";

/** Default lifetime of access tokens of the built-in authorization server: five minutes. */
const ACCESS_TOKEN_LIFETIME_SECONDS = 300;

/**
 * Access token lifetime of a chained or OID4VP authorization server:
 * `token.lifetimeSeconds`, else one hour. Signing and the JWKS window for the
 * previous key after a rotation both use it.
 */
export function hostedAccessTokenLifetimeSeconds(
    token: AuthorizationServerTokenSettings | null | undefined,
): number {
    return token?.lifetimeSeconds || 3600;
}

/** Default lifetime of refresh tokens of every hosted authorization server: 30 days. */
export const DEFAULT_REFRESH_TOKEN_LIFETIME_SECONDS = 2592000;

/** `token` settings of a hosted authorization server entry. */
export interface AuthorizationServerTokenSettings {
    lifetimeSeconds?: number;
    signingKeyId?: string;
    refreshTokenEnabled?: boolean;
    refreshTokenExpiresInSeconds?: number;
    refreshTokenClaims?: "session" | "token";
}

/** Settings of the `built-in` authorization server entry. */
export interface BuiltInAuthorizationServerSettings
    extends WalletAttestationPolicyConfig {
    token?: AuthorizationServerTokenSettings;
    requireDPoP?: boolean;
}

interface ConfiguredAuthorizationServer
    extends BuiltInAuthorizationServerSettings {
    type?: string;
    enabled?: boolean;
}

interface IssuanceAuthorizationSettings {
    authorizationServers?: ConfiguredAuthorizationServer[] | null;
    dPopRequired?: boolean | null;
}

export interface RefreshTokenPolicy {
    enabled: boolean;
    expiresInSeconds: number;
    /**
     * The refresh token carries the claims, sealed, so that a refresh does
     * not need the issuance session (`refreshTokenClaims: "token"`).
     */
    sealedClaims: boolean;
}

/**
 * Refresh token policy shared by all authorization servers EUDIPLO hosts
 * (built-in, chained and OID4VP): enabled unless `refreshTokenEnabled` is
 * `false`, valid for `refreshTokenExpiresInSeconds` or 30 days. A refresh
 * token never lives unbounded.
 */
export function refreshTokenPolicy(
    token: AuthorizationServerTokenSettings | null | undefined,
): RefreshTokenPolicy {
    return {
        enabled: token?.refreshTokenEnabled !== false,
        expiresInSeconds:
            token?.refreshTokenExpiresInSeconds ??
            DEFAULT_REFRESH_TOKEN_LIFETIME_SECONDS,
        sealedClaims:
            token?.refreshTokenEnabled !== false &&
            token?.refreshTokenClaims === "token",
    };
}

/** Expiry of a refresh token issued at `issuedAt` under `policy`. */
export function refreshTokenExpiresAt(
    policy: RefreshTokenPolicy,
    issuedAt: Date,
): Date {
    return new Date(issuedAt.getTime() + policy.expiresInSeconds * 1000);
}

/**
 * Expiry enforced when a refresh token is redeemed: the stored one, or, for
 * tokens stored without an expiry, the policy lifetime counted from the
 * creation of the session they were issued for.
 */
export function enforcedRefreshTokenExpiry(
    storedExpiresAt: Date | null | undefined,
    sessionCreatedAt: Date,
    policy: RefreshTokenPolicy,
): Date {
    return storedExpiresAt ?? refreshTokenExpiresAt(policy, sessionCreatedAt);
}

/**
 * Value stored in place of a refresh token, so that the database never holds
 * a usable token: the base64url SHA-256 hash. Refresh tokens are 256-bit
 * random values, so an unsalted hash cannot be reversed by guessing.
 */
export function hashRefreshToken(refreshToken: string): string {
    return createHash("sha256").update(refreshToken).digest("base64url");
}

/**
 * Value stored in place of an authorization code or pre-authorized code, for
 * the same reason as {@link hashRefreshToken}. Codes are random UUIDs or
 * 256-bit values, so an unsalted hash cannot be reversed by guessing either.
 */
export function hashAuthorizationCode(code: string): string {
    return createHash("sha256").update(code).digest("base64url");
}

/** Refresh token policy of the built-in authorization server entry. */
export function resolveRefreshTokenPolicy(
    issuanceConfig: IssuanceAuthorizationSettings,
): RefreshTokenPolicy {
    return refreshTokenPolicy(
        findBuiltInAuthorizationServer(issuanceConfig)?.token,
    );
}

/** The enabled `built-in` authorization server entry, if configured. */
export function findBuiltInAuthorizationServer(
    issuanceConfig: IssuanceAuthorizationSettings,
): BuiltInAuthorizationServerSettings | undefined {
    return (issuanceConfig.authorizationServers ?? []).find(
        (candidate) =>
            candidate.enabled !== false && candidate.type === "built-in",
    );
}

/**
 * Refuses requests to the built-in server of a tenant that uses only other
 * ones: the issuer metadata does not list it, so the credential endpoint
 * would refuse its access tokens. An empty list, which the management API does
 * not accept, names no other server and passes.
 */
export function assertBuiltInAuthorizationServerEnabled(
    issuanceConfig: IssuanceAuthorizationSettings,
    code: "invalid_request" | "unsupported_grant_type",
): void {
    if (
        issuanceConfig.authorizationServers?.length &&
        !findBuiltInAuthorizationServer(issuanceConfig)
    ) {
        throw new OAuthError(
            code,
            "The built-in authorization server is not enabled for this issuer",
        );
    }
}

/** Access token settings of the built-in authorization server. */
export interface BuiltInAccessTokenSettings {
    lifetimeSeconds: number;
    /**
     * Key chain id; `undefined` selects the tenant's authorization server key chain.
     */
    signingKeyId?: string;
    /** DPoP at the token endpoint: issuance `dPopRequired` or the entry's `requireDPoP`. */
    dpopRequired: boolean;
}

/**
 * Access token settings of the built-in authorization server. The signing key
 * is the entry's `token.signingKeyId`, else the tenant's authorization server key
 * chain; the issuance `signingKeyId` signs credentials, never access tokens.
 */
export function builtInAccessTokenSettings(
    issuanceConfig: IssuanceAuthorizationSettings,
): BuiltInAccessTokenSettings {
    const server = findBuiltInAuthorizationServer(issuanceConfig);
    return {
        lifetimeSeconds:
            server?.token?.lifetimeSeconds ?? ACCESS_TOKEN_LIFETIME_SECONDS,
        signingKeyId: server?.token?.signingKeyId || undefined,
        dpopRequired: !!issuanceConfig.dPopRequired || !!server?.requireDPoP,
    };
}

/** Whether a pre-authorized code with a `tx_code` is locked after failed attempts. */
export function isTxCodeLocked(
    failedAttempts: number | undefined,
    maxAttempts: number,
): boolean {
    return (failedAttempts ?? 0) >= maxAttempts;
}

/**
 * Thumbprint of the client instance key (`cnf.jwk`) from an already verified
 * client attestation (OAuth2-ATCA Section 10.3).
 */
export async function clientInstanceKeyThumbprint(
    clientAttestationJwt: string | undefined,
): Promise<string | undefined> {
    if (!clientAttestationJwt) {
        return undefined;
    }
    const jwk = (decodeJwt(clientAttestationJwt).cnf as { jwk?: JWK })?.jwk;
    return jwk ? calculateJwkThumbprint(jwk, "sha256") : undefined;
}

/**
 * Pre-authorized codes and authorization codes are stored in the same session
 * column, so a code is only redeemable with the grant it was issued for: the
 * pre-authorized code of a pre-authorized offer with the pre-authorized_code
 * grant, any other code with the authorization_code grant. Otherwise switching
 * the grant type would skip the `tx_code` of a pre-authorized code or the PKCE
 * and client binding of an authorization code.
 */
export function assertCodeIssuedForGrant(
    grantType: string,
    offerFlow: string | undefined,
): void {
    const preAuthorizedGrant = grantType === preAuthorizedCodeGrantIdentifier;
    if (preAuthorizedGrant !== (offerFlow === "pre_authorized_code")) {
        throw new OAuthError(
            "invalid_grant",
            "The provided code was not issued for this grant_type",
        );
    }
}

/**
 * Ensure the authorization code (or refresh token) is redeemed by the client
 * it was issued to (RFC 6749 Section 4.1.3). An attested client identifier
 * (`sub` of the verified client attestation) takes precedence over `client_id`.
 */
export function assertIssuedToClient(
    expectedClientId: string | undefined,
    requestClientId: string | undefined,
    clientAttestationJwt: string | undefined,
): void {
    const attestedClientId = clientAttestationJwt
        ? (decodeJwt(clientAttestationJwt).sub as string | undefined)
        : undefined;

    if (
        requestClientId &&
        attestedClientId &&
        requestClientId !== attestedClientId
    ) {
        throw new OAuthError(
            "invalid_client",
            "client_id does not match the client attestation",
        );
    }

    const presentedClientId = attestedClientId ?? requestClientId;
    if (
        expectedClientId &&
        presentedClientId &&
        presentedClientId !== expectedClientId
    ) {
        throw new OAuthError(
            "invalid_grant",
            "The authorization code was issued to another client",
        );
    }
}

/**
 * The `credential_configuration_id`s of the `openid_credential` entries of
 * the authorization request's `authorization_details` (RFC 9396, OID4VCI
 * Section 5.1.1). Malformed input and entries without an ID are ignored.
 */
export function requestedCredentialConfigurationIds(raw: unknown): string[] {
    let entries: unknown = raw;
    if (typeof raw === "string") {
        try {
            entries = JSON.parse(raw);
        } catch {
            return [];
        }
    }
    if (!Array.isArray(entries)) {
        return [];
    }
    return entries
        .filter(
            (entry): entry is Record<string, unknown> =>
                typeof entry === "object" &&
                entry !== null &&
                (entry as Record<string, unknown>).type === "openid_credential",
        )
        .map((entry) => entry.credential_configuration_id)
        .filter((id): id is string => typeof id === "string" && id.length > 0);
}

/**
 * Build the RFC 9396 `authorization_details` bound to the issued access token
 * (OID4VCI Sections 6 and 7). They bound what the credential endpoint issues:
 *
 * - the configurations the authorization request asked for with
 *   `authorization_details`, limited to those of the offer if there is one,
 * - otherwise (a `scope` request) the `credential_configuration_ids` of the
 *   offer.
 *
 * A wallet cannot widen a token beyond its offer. The pushed authorization
 * request already refuses `authorization_details` that name a configuration
 * outside the offer; one that still names none of the offer's is refused
 * here rather than replaced by the offer (RFC 9396 Section 5). Each entry
 * carries `credential_identifiers` (OID4VCI Final Section 6.2). Returns
 * `undefined` when nothing can be derived (a wallet-initiated request without
 * `authorization_details`).
 *
 * @throws OAuthError `invalid_grant` when the request named configurations
 * and none of them is in the offer.
 */
export function authorizationDetailsForToken(session: {
    auth_queries?: { authorization_details?: unknown };
    credentialConfigurationIds?: readonly string[] | null;
    credentialPayload?: unknown;
}): Record<string, unknown>[] | undefined {
    const requested = requestedCredentialConfigurationIds(
        session.auth_queries?.authorization_details,
    );
    const offerIds = offeredConfigurationIds(session);

    const authorized =
        offerIds.length > 0
            ? requested.filter((id) => offerIds.includes(id))
            : requested;
    if (authorized.length > 0) {
        return grantedAuthorizationDetails(authorized);
    }
    if (requested.length > 0) {
        throw new OAuthError(
            "invalid_grant",
            "The authorization request names no credential configuration of the offer",
        );
    }
    if (offerIds.length > 0) {
        return grantedAuthorizationDetails(offerIds);
    }
    return undefined;
}

/**
 * The `authorization_details` of the token response, given those of the
 * access token (OID4VCI Final Section 6.2): required when the wallet sent
 * `authorization_details`, optional when it asked by `scope`.
 *
 * For an authorization code, they are returned only when the authorization
 * request named a configuration in `authorization_details`; otherwise the
 * wallet requests by `credential_configuration_id` (Section 8.2). A
 * pre-authorized code keeps them, as wallets may request by
 * `credential_identifier` there. The access token carries them either way.
 */
export function authorizationDetailsForTokenResponse(
    session: {
        auth_queries?: { authorization_details?: unknown };
        credentialPayload?: { flow?: string };
    },
    tokenAuthorizationDetails: Record<string, unknown>[] | undefined,
): Record<string, unknown>[] | undefined {
    if (session.credentialPayload?.flow === "pre_authorized_code") {
        return tokenAuthorizationDetails;
    }
    const requested = requestedCredentialConfigurationIds(
        session.auth_queries?.authorization_details,
    );
    return requested.length > 0 ? tokenAuthorizationDetails : undefined;
}

/**
 * A pre-authorized code is valid for the lifetime of its issuance session:
 * from session creation for the tenant's session time-to-live. Session cleanup
 * removes expired sessions only periodically, so the token endpoint enforces
 * the bound itself.
 */
export function preAuthorizedCodeExpiresAt(
    sessionCreatedAt: Date,
    sessionTtlSeconds: number,
): Date {
    return new Date(sessionCreatedAt.getTime() + sessionTtlSeconds * 1000);
}
