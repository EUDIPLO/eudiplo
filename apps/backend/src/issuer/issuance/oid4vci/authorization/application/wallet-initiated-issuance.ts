import { v4 } from "uuid";
import type { CreateSession } from "../../../../../session/application/create-session.js";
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
 * @param authorizationDetails the checked entries the token will grant
 * @returns the session's ID
 */
export async function startWalletInitiatedIssuance(
    createSession: Pick<CreateSession, "execute">,
    tenantId: string,
    authorizationDetails: Record<string, unknown>[] | undefined,
): Promise<string> {
    const { id } = await createSession.execute({
        id: v4(),
        tenantId,
        credentialConfigurationIds: [],
        credentialPayload: {
            response_type: "uri",
            flow: "authorization_code",
            credentialConfigurationIds:
                storedConfigurationIds(authorizationDetails),
        },
    });
    return id;
}
