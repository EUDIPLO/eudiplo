import type { SessionStore } from "../../../../../session/application/session-store.js";
import type { UnknownCredentialConfigurations } from "../../ports/unknown-credential-configurations.js";
import {
    authorizedConfigurations,
    grantedAuthorizationDetails,
    unknownConfigurationsDescription,
} from "../domain/authorization-details.js";
import { OAuthError } from "../domain/oauth-error.js";
import { ResolveIssuerState } from "./resolve-issuer-state.js";

/**
 * The credential configurations an authorization request's
 * `authorization_details` name, checked where the request arrives so that
 * the token never covers a configuration the wallet may not get: each entry
 * must be well formed, name a configuration of the offer (`offerIds`, when
 * the request redeems one) and one the tenant has enabled. Empty when the
 * request names none (a `scope` request).
 *
 * @throws OAuthError `invalid_authorization_details` (RFC 9396 Section 5)
 */
export async function requestedCredentialConfigurations(
    unknownConfigurations: UnknownCredentialConfigurations,
    tenantId: string,
    authorizationDetails: unknown,
    offerIds: readonly string[] | undefined,
): Promise<string[]> {
    const authorized = authorizedConfigurations(authorizationDetails, offerIds);
    if ("error" in authorized) {
        throw new OAuthError("invalid_authorization_details", authorized.error);
    }
    const unknown = await unknownConfigurations.unknownAmong(
        tenantId,
        authorized.requested,
    );
    if (unknown.length > 0) {
        throw new OAuthError(
            "invalid_authorization_details",
            unknownConfigurationsDescription(unknown),
        );
    }
    return authorized.requested;
}

/**
 * The offer a pushed authorization request of the chained or OID4VP-based
 * authorization server redeems (by its `issuer_state`), with the request's
 * `authorization_details` checked against it by
 * {@link requestedCredentialConfigurations}. Returns the offer's session ID
 * (`undefined` for a wallet-initiated request without `issuer_state`) and
 * the `authorization_details` the token grants: one entry with
 * `credential_identifiers` per checked configuration, `undefined` when the
 * request named none.
 *
 * Callers run it before they verify the DPoP proof, which records the
 * proof's jti: a refused request leaves the proof unused.
 *
 * @throws InvalidIssuerState when `issuer_state` names no usable offer
 * @throws OAuthError `invalid_authorization_details`
 */
export async function checkedPushedAuthorizationOffer(
    sessions: Pick<SessionStore, "getIssuanceForWalletReference">,
    unknownConfigurations: UnknownCredentialConfigurations,
    tenantId: string,
    request: { issuer_state?: string; authorization_details?: unknown },
): Promise<{
    offerId?: string;
    authorizationDetails?: Record<string, unknown>[];
}> {
    const offer = request.issuer_state
        ? await new ResolveIssuerState(sessions).execute(
              tenantId,
              request.issuer_state,
          )
        : undefined;
    const requested = await requestedCredentialConfigurations(
        unknownConfigurations,
        tenantId,
        request.authorization_details,
        offer?.configurationIds,
    );
    return {
        offerId: offer?.id,
        authorizationDetails:
            requested.length > 0
                ? grantedAuthorizationDetails(requested)
                : undefined,
    };
}
