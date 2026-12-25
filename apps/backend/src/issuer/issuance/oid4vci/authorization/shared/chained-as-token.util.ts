import { randomBytes } from "node:crypto";
import type { CallbackContext } from "@openid4vc/oauth2";
import { rejectionReason } from "../../../../../event-register/domain/event-reasons.js";
import type { EventRecorder } from "../../../../../event-register/ports/event-recorder.js";
import type { OfferClaimsRemoved } from "../../../../../session/application/offer-claims-removed.js";
import {
    TokenErrorException,
    tokenErrorResponse,
} from "../../exceptions/token-error.exception.js";
import type { DpopProofReplayRegistry } from "../../ports/dpop-proof-replay-registry.js";
import {
    grantedAuthorizationDetails,
    namedConfigurationIds,
    storedConfigurationIds,
} from "../domain/authorization-details.js";
import {
    type ChainedAsSession,
    heldByAuthorizationServer,
} from "../domain/chained-as-session.js";
import { OAuthError, type OAuthErrorCode } from "../domain/oauth-error.js";
import {
    type AuthorizationServerTokenSettings,
    enforcedRefreshTokenExpiry,
    hashAuthorizationCode,
    hashRefreshToken,
    type RefreshTokenPolicy,
    refreshTokenExpiresAt,
    refreshTokenPolicy,
} from "../domain/token-grant-rules.js";
import type { ChainedAsSessionRepository } from "../ports/chained-as-session.repository.js";
import { DEFAULT_DPOP_SIGNING_ALG_VALUES_SUPPORTED } from "./authorization-server-metadata.util.js";
import { verifyDpopProof } from "./dpop.util.js";
import { ChainedAsTokenRequestDto } from "./dto/chained-as.dto.js";
import { verifyPkceCodeChallenge } from "./pkce.util.js";

/**
 * Token error response of RFC 6749 Section 5.2: HTTP 400 with `error` and
 * `error_description`.
 */
function tokenError(code: OAuthErrorCode, description: string): never {
    throw tokenErrorResponse(new OAuthError(code, description));
}

export function buildAuthorizationErrorRedirect(
    redirectUri: string,
    error: string,
    errorDescription?: string,
    walletState?: string,
): string {
    const redirectUrl = new URL(redirectUri);
    redirectUrl.searchParams.set("error", error);
    if (errorDescription) {
        redirectUrl.searchParams.set("error_description", errorDescription);
    }
    if (walletState) {
        redirectUrl.searchParams.set("state", walletState);
    }
    return redirectUrl.toString();
}

export function buildAuthorizationCodeRedirect(
    redirectUri: string,
    authorizationCode: string,
    walletState?: string,
    issuer?: string,
): string {
    const redirectUrl = new URL(redirectUri);
    redirectUrl.searchParams.set("code", authorizationCode);
    if (issuer) {
        redirectUrl.searchParams.set("iss", issuer);
    }
    if (walletState) {
        redirectUrl.searchParams.set("state", walletState);
    }
    return redirectUrl.toString();
}

export function buildAccessTokenPayload({
    issuer,
    audience,
    session,
    tokenLifetime,
    jti,
    dpopJkt,
}: {
    issuer: string;
    audience: string;
    session: ChainedAsSession;
    tokenLifetime: number;
    jti: string;
    dpopJkt?: string;
}): Record<string, unknown> {
    const now = Math.floor(Date.now() / 1000);
    const payload: Record<string, unknown> = {
        iss: issuer,
        sub: session.clientId,
        aud: audience,
        iat: now,
        exp: now + tokenLifetime,
        jti,
        issuer_state: session.issuerState,
        client_id: session.clientId,
    };

    if (dpopJkt) {
        payload.cnf = { jkt: dpopJkt };
    }
    const granted = storedConfigurationIds(session.authorizationDetails);
    if (granted.length > 0) {
        payload.authorization_details = grantedAuthorizationDetails(granted);
    }

    return payload;
}

/**
 * What the token response tells about the grant: the granted `scope`
 * (RFC 6749 Section 5.1), and the `authorization_details` when the wallet
 * sent some (OID4VCI 1.0 Section 6.2). Otherwise the wallet requests by
 * `credential_configuration_id`, as at the built-in server.
 */
export function grantedTokenResponse(
    session: Pick<ChainedAsSession, "scope" | "authorizationDetails">,
): { scope?: string; authorization_details?: Record<string, unknown>[] } {
    const { scope, authorizationDetails } = session;
    return {
        ...(scope ? { scope } : {}),
        ...(namedConfigurationIds(authorizationDetails).length > 0
            ? {
                  authorization_details: grantedAuthorizationDetails(
                      storedConfigurationIds(authorizationDetails),
                  ),
              }
            : {}),
    };
}

export async function resolveSessionForTokenRequest(
    sessionRepository: Pick<
        ChainedAsSessionRepository,
        "findByRefreshToken" | "findAuthorizedByCode"
    >,
    tenantId: string,
    server: string,
    request: ChainedAsTokenRequestDto,
    refreshTokens: RefreshTokenPolicy,
): Promise<ChainedAsSession> {
    if (request.grant_type === "refresh_token") {
        if (!refreshTokens.enabled) {
            tokenError(
                "unsupported_grant_type",
                "Refresh tokens are disabled for this authorization server",
            );
        }

        if (!request.refresh_token) {
            tokenError(
                "invalid_request",
                "refresh_token is required for refresh_token grant",
            );
        }

        const session = await sessionRepository.findByRefreshToken(
            tenantId,
            hashRefreshToken(request.refresh_token),
        );

        if (!session || !heldByAuthorizationServer(session, server)) {
            tokenError("invalid_grant", "Invalid or expired refresh_token");
        }

        // Refresh tokens stored without an expiry still expire.
        if (
            enforcedRefreshTokenExpiry(
                session.refreshTokenExpiresAt,
                session.createdAt,
                refreshTokens,
            ) < new Date()
        ) {
            tokenError("invalid_grant", "refresh_token has expired");
        }

        return session;
    }

    if (!request.code) {
        tokenError(
            "invalid_request",
            "code is required for authorization_code grant",
        );
    }

    const session = await sessionRepository.findAuthorizedByCode(
        tenantId,
        hashAuthorizationCode(request.code),
    );

    if (!session || !heldByAuthorizationServer(session, server)) {
        tokenError("invalid_grant", "Invalid authorization code");
    }

    return session;
}

export async function assertTokenRequestSessionValid(
    sessionRepository: Pick<ChainedAsSessionRepository, "expireIfStatus">,
    session: ChainedAsSession,
    request: ChainedAsTokenRequestDto,
): Promise<void> {
    if (
        request.grant_type === "authorization_code" &&
        session.authorizationCodeExpiresAt &&
        session.authorizationCodeExpiresAt < new Date()
    ) {
        await sessionRepository.expireIfStatus(
            session.tenantId,
            session.id,
            session.status,
        );
        tokenError("invalid_grant", "Authorization code expired");
    }

    // RFC 6749 Sections 4.1.3 and 6: a code or refresh token is redeemed
    // by the client it was issued to. PKCE and DPoP bind it as well; a
    // request that names another client is refused all the same.
    if (request.client_id && request.client_id !== session.clientId) {
        tokenError(
            "invalid_grant",
            "client_id does not match the client the grant was issued to",
        );
    }

    // RFC 6749 Section 4.1.3; a refresh request (Section 6) has no redirect_uri.
    if (
        request.grant_type === "authorization_code" &&
        request.redirect_uri &&
        request.redirect_uri !== session.redirectUri
    ) {
        tokenError("invalid_grant", "redirect_uri mismatch");
    }

    if (request.grant_type === "authorization_code") {
        verifyPkceCodeChallenge(
            session.codeChallenge,
            session.codeChallengeMethod,
            request.code_verifier,
        );
    }
}

/**
 * Refuses a refresh through the issuance session (`refreshTokenClaims:
 * "session"`) once retention has removed, or is due to remove, the claims of
 * that session, and drops the refresh token, as the built-in server's
 * refresh token goes with the claims. Otherwise a new batch would get the
 * configuration's fallback claims instead of the offer's. A sealed refresh
 * carries its claims and is not checked; nor is a session that names no
 * existing issuance session, whose credential request fails on its own.
 */
export async function assertRefreshKeepsIssuanceClaims(
    claimsRemoved: Pick<OfferClaimsRemoved, "execute">,
    sessionRepository: Pick<ChainedAsSessionRepository, "revokeRefreshToken">,
    session: ChainedAsSession,
    request: ChainedAsTokenRequestDto,
    sealed: boolean,
): Promise<void> {
    if (request.grant_type !== "refresh_token" || sealed) return;
    if (!(await claimsRemoved.execute(session.tenantId, session.issuerState)))
        return;
    await sessionRepository.revokeRefreshToken(session.tenantId, session.id);
    tokenError(
        "invalid_grant",
        "The refresh_token can no longer be used: the claims of its issuance session were removed",
    );
}

/**
 * Store the session after its token response is built. A refresh_token
 * grant rotates the refresh token only while the session still holds the
 * redeemed one; when a revocation or a concurrent refresh came first, the
 * request fails with `invalid_grant` and no tokens go out. A renewal
 * issuance session the refresh already created is then named by no token
 * and is deleted with the other unredeemed sessions under the retention
 * policy.
 */
export async function persistTokenRequestSession(
    sessionRepository: Pick<
        ChainedAsSessionRepository,
        "save" | "rotateRefreshToken"
    >,
    session: ChainedAsSession,
    request: ChainedAsTokenRequestDto,
): Promise<void> {
    if (request.grant_type !== "refresh_token") {
        await sessionRepository.save(session);
        return;
    }
    const rotated = await sessionRepository.rotateRefreshToken(
        session,
        // resolveSessionForTokenRequest refused a grant without one.
        hashRefreshToken(request.refresh_token ?? ""),
    );
    if (!rotated) {
        tokenError("invalid_grant", "Invalid or expired refresh_token");
    }
}

/** Verification context for DPoP proofs sent to a chained authorization server. */
export interface ChainedAsDpopVerification {
    /** Issuer of the authorization server; its endpoints are `<issuer>/par` and `<issuer>/token`. */
    issuer: string;
    callbacks: Pick<CallbackContext, "hash" | "verifyJws">;
    replayRegistry: DpopProofReplayRegistry;
}

/**
 * Verify the DPoP proof sent to the PAR or token endpoint of a chained
 * authorization server (RFC 9449 Section 4.3), bound to the endpoint URL
 * under the configured public URL and the advertised signing algorithms.
 * Returns the RFC 7638 thumbprint of the proof key, or `undefined` without a
 * proof. An invalid proof is rejected with `invalid_dpop_proof`.
 */
export async function verifyChainedAsDpopProof(
    verification: ChainedAsDpopVerification,
    endpoint: "par" | "token",
    dpopJwt: string | undefined,
    binding: { expectedJwkThumbprint?: string; required?: boolean } = {},
): Promise<string | undefined> {
    const { issuer } = verification;
    try {
        return await verifyDpopProof(
            {
                jwt: dpopJwt,
                request: { method: "POST", url: `${issuer}/${endpoint}` },
                authorizationServerMetadata: {
                    issuer,
                    token_endpoint: `${issuer}/token`,
                    dpop_signing_alg_values_supported: [
                        ...DEFAULT_DPOP_SIGNING_ALG_VALUES_SUPPORTED,
                    ],
                },
                ...binding,
            },
            verification.callbacks,
            verification.replayRegistry,
        );
    } catch (error) {
        if (error instanceof OAuthError) {
            throw tokenErrorResponse(error);
        }
        throw error;
    }
}

/**
 * DPoP binding of a token request (RFC 9449 Sections 5 and 10). A session
 * bound to a DPoP key at PAR, or a server requiring DPoP, needs a valid proof
 * (with the bound key). The access token is DPoP-bound only to a verified
 * proof key, which then also binds the session and its refresh token.
 */
export async function resolveTokenBinding(
    verification: ChainedAsDpopVerification,
    requireDPoP: boolean | undefined,
    session: ChainedAsSession,
    dpopJwt?: string,
): Promise<{ tokenType: string; dpopJkt?: string }> {
    const dpopJkt = await verifyChainedAsDpopProof(
        verification,
        "token",
        dpopJwt,
        {
            expectedJwkThumbprint: session.dpopJkt,
            required: !!requireDPoP || !!session.dpopJkt,
        },
    );

    if (!dpopJkt) {
        return { tokenType: "Bearer" };
    }
    session.dpopJkt = dpopJkt;
    return { tokenType: "DPoP", dpopJkt };
}

/**
 * Keep the session, which holds the upstream identity and the refresh token,
 * until the tokens issued for it expire. Expired sessions are deleted
 * periodically.
 */
export function retainSessionForIssuedTokens(
    session: ChainedAsSession,
    accessTokenExpiresAt: Date,
): void {
    session.expiresAt = new Date(
        Math.max(
            new Date(session.expiresAt).getTime(),
            accessTokenExpiresAt.getTime(),
            session.refreshTokenExpiresAt
                ? new Date(session.refreshTokenExpiresAt).getTime()
                : 0,
        ),
    );
}

/**
 * Issue a refresh token under the shared refresh token policy. A token issued
 * for a refresh_token grant replaces the redeemed one and keeps its expiry,
 * so refreshing never extends the authorization.
 *
 * With `seal` (`refreshTokenClaims: "token"`), the token is the sealed grant
 * it returns for the expiry; when it returns none, the response has no
 * refresh token. Either way only the hash is stored.
 */
export async function issueRefreshTokenIfEnabled(
    session: ChainedAsSession,
    token: AuthorizationServerTokenSettings | undefined,
    grantType: ChainedAsTokenRequestDto["grant_type"],
    seal?: (expiresAt: Date) => Promise<string | undefined>,
): Promise<string | undefined> {
    const policy = refreshTokenPolicy(token);
    if (!policy.enabled) {
        return undefined;
    }

    const expiresAt =
        grantType === "refresh_token"
            ? enforcedRefreshTokenExpiry(
                  session.refreshTokenExpiresAt,
                  session.createdAt,
                  policy,
              )
            : refreshTokenExpiresAt(policy, new Date());
    const refreshToken = seal
        ? await seal(expiresAt)
        : randomBytes(32).toString("base64url");
    if (!refreshToken) {
        return undefined;
    }
    session.refreshTokenExpiresAt = expiresAt;
    session.refreshToken = hashRefreshToken(refreshToken);

    return refreshToken;
}

/** The issuance session of a token request, once its grant names it. */
export interface TokenRequestSubject {
    issuanceSessionId?: string;
}

/**
 * Runs a token request of a chained or OID4VP-based server and records its
 * refusal as `issuance.rejected`, like the built-in token endpoint. Only OAuth
 * errors: others are not an answer to the wallet's request.
 *
 * @param exchange Sets the session of `subject` as soon as the grant names it,
 * and clears it when the refusal is not to be recorded
 */
export async function recordingTokenRejection<T>(
    events: EventRecorder,
    tenantId: string,
    authorizationServer: "chained" | "presentation",
    exchange: (subject: TokenRequestSubject) => Promise<T>,
): Promise<T> {
    const subject: TokenRequestSubject = {};
    try {
        return await exchange(subject);
    } catch (error) {
        if (subject.issuanceSessionId && error instanceof TokenErrorException) {
            const answer = error.getResponse() as {
                error: string;
                error_description?: string;
            };
            await events.recordQuietly({
                tenantId,
                sessionId: subject.issuanceSessionId,
                type: "issuance.rejected",
                outcome: "failure",
                reason: rejectionReason(answer.error),
                diagnosis: answer.error_description ?? answer.error,
                details: {
                    endpoint: "token",
                    error: answer.error,
                    authorizationServer,
                },
            });
        }
        throw error;
    }
}
