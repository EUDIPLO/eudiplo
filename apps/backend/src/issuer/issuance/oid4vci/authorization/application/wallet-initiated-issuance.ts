import { v4 } from "uuid";
import type { CreateSession } from "../../../../../session/application/create-session.js";
import { SessionNotFound } from "../../../../../session/application/session-errors.js";
import type { SessionStore } from "../../../../../session/application/session-store.js";
import { storedConfigurationIds } from "../domain/authorization-details.js";
import { OAuthError } from "../domain/oauth-error.js";

/**
 * Refuses a pushed authorization request that redeems no offer unless the
 * chained or OID4VP-based authorization server lists its `redirect_uri`
 * (`walletInitiatedRedirectUris`).
 *
 * Anyone can start such a request. EUDIPLO knows no registered clients, and
 * PKCE does not help when the attacker made the challenge: with a free choice
 * of `redirect_uri`, an attacker could send a victim the authorization link
 * and get the code, and with it a credential about the victim. The exact
 * match (RFC 9700 Section 2.1) sends the code only to a known wallet.
 *
 * @throws OAuthError `invalid_request`
 */
export function assertWalletInitiatedAllowed(
    server: { walletInitiatedRedirectUris?: readonly string[] },
    request: { issuer_state?: string; redirect_uri?: string },
): void {
    if (request.issuer_state) return;
    const allowed = server.walletInitiatedRedirectUris ?? [];
    if (allowed.length === 0)
        throw new OAuthError(
            "invalid_request",
            "issuer_state is required: this authorization server only accepts requests that redeem a credential offer",
        );
    if (!request.redirect_uri || !allowed.includes(request.redirect_uri))
        throw new OAuthError(
            "invalid_request",
            "redirect_uri is not allowed for requests without a credential offer",
        );
}

/**
 * Creates the issuance session of a wallet-initiated request, which the
 * chained and OID4VP-based servers name in their access tokens like the
 * session of an offer.
 *
 * It keeps what the wallet requested as its request (`credentialPayload`),
 * so that retention clears it with the claims and a refresh is refused from
 * then on, as for an offer. The offered configurations stay empty: nobody
 * offered them, so one that is disabled meanwhile is no longer issued.
 *
 * The session expires with the authorization flow, so that one the wallet
 * abandons does not stay active. Redeeming the code ends that, as for an
 * offer.
 *
 * @param authorizationDetails the checked entries the token will grant
 * @param lifetimeSeconds how long the wallet can take until it exchanges the
 * authorization code
 * @returns the session's ID
 */
export async function startWalletInitiatedIssuance(
    createSession: Pick<CreateSession, "execute">,
    tenantId: string,
    authorizationDetails: Record<string, unknown>[] | undefined,
    lifetimeSeconds: number,
): Promise<string> {
    const requestedConfigurationIds =
        storedConfigurationIds(authorizationDetails);
    const { id } = await createSession.execute({
        id: v4(),
        tenantId,
        expiresAt: new Date(Date.now() + lifetimeSeconds * 1000),
        credentialConfigurationIds: [],
        requestedConfigurationIds,
        credentialPayload: {
            response_type: "uri",
            flow: "authorization_code",
            credentialConfigurationIds: requestedConfigurationIds,
        },
    });
    return id;
}

/** The open or finished session of a wallet-initiated issuance, not of an offer. */
async function walletInitiatedIssuance(
    sessions: Pick<SessionStore, "getForTenant">,
    tenantId: string,
    sessionId: string,
) {
    const issuance = await sessions
        .getForTenant(tenantId, sessionId)
        // Deleted meanwhile: the credential request fails on its own.
        .catch((error: unknown) => {
            if (error instanceof SessionNotFound) return undefined;
            throw error;
        });
    // Only a wallet-initiated session names no offered configuration.
    return issuance?.credentialConfigurationIds?.length === 0
        ? issuance
        : undefined;
}

/**
 * Keeps the session of a wallet-initiated issuance at least until the
 * authorization code just issued expires. The user may take longer for the
 * login or presentation than the session's lifetime assumes, and a valid code
 * must stay redeemable. Sessions of offers are left as they are.
 */
export async function keepWalletInitiatedIssuanceForCode(
    sessions: Pick<SessionStore, "getForTenant" | "updateForTenant">,
    tenantId: string,
    sessionId: string,
    codeExpiresAt: Date,
): Promise<void> {
    const issuance = await walletInitiatedIssuance(
        sessions,
        tenantId,
        sessionId,
    );
    if (
        !issuance?.expiresAt ||
        new Date(issuance.expiresAt).getTime() >= codeExpiresAt.getTime()
    )
        return;
    await sessions.updateForTenant(tenantId, sessionId, {
        expiresAt: codeExpiresAt,
    });
}

/**
 * Marks the issuance session of a wallet-initiated request as redeemed when
 * its code is exchanged, as the built-in server does: from then on it can no
 * longer be cancelled. The same conditional update as a cancellation, so
 * exactly one of them wins. Sessions of offers are left as they are.
 *
 * @throws OAuthError `invalid_grant` when the session was cancelled or
 * redeemed, or has expired
 */
export async function redeemWalletInitiatedIssuance(
    sessions: Pick<SessionStore, "getForTenant" | "updateIfUnconsumed">,
    tenantId: string,
    sessionId: string,
): Promise<void> {
    if (!(await walletInitiatedIssuance(sessions, tenantId, sessionId))) return;
    const redeemed = await sessions.updateIfUnconsumed(tenantId, sessionId, {
        consumed: true,
        consumedAt: new Date(),
    });
    if (!redeemed)
        throw new OAuthError(
            "invalid_grant",
            "The issuance has expired or was cancelled, or its authorization code was already used",
        );
}
