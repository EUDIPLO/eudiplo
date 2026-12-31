import { SessionNotFound } from "../../../../../session/application/session-errors.js";
import type { SessionStore } from "../../../../../session/application/session-store.js";
import {
    notAuthorizedBy,
    notAuthorizedDescription,
} from "../../domain/credential-authorization-servers.js";
import { offeredConfigurationIds } from "../../domain/offered-configuration-ids.js";
import type { UnknownCredentialConfigurations } from "../../ports/unknown-credential-configurations.js";
import {
    boundAuthorizationDetails,
    namedConfigurations,
    storedConfigurationIds,
    unknownConfigurationsDescription,
} from "../domain/authorization-details.js";
import type { ChainedAsSession } from "../domain/chained-as-session.js";
import { OAuthError } from "../domain/oauth-error.js";
import {
    type GrantedConfigurations,
    grantedConfigurations,
} from "../domain/requested-scope.js";
import { ResolveIssuerState } from "./resolve-issuer-state.js";

/**
 * The credential configurations an authorization request's
 * `authorization_details` name, checked where the request arrives so that
 * the token never covers a configuration the wallet may not get: each entry
 * must be well formed, name a configuration of the offer (`offerIds`, when
 * the request redeems one), one the tenant has enabled and one that the
 * authorization server entry `serverId`, where the request arrived, may
 * authorize (`authorizationServers` of the configuration). Empty when the
 * request names none.
 *
 * @throws OAuthError `invalid_authorization_details` (RFC 9396 Section 5)
 */
export async function requestedCredentialConfigurations(
    unknownConfigurations: UnknownCredentialConfigurations,
    tenantId: string,
    authorizationDetails: unknown,
    offerIds: readonly string[] | undefined,
    serverId: string | undefined,
): Promise<string[]> {
    const checked = namedConfigurations(authorizationDetails, offerIds);
    if ("error" in checked) {
        throw new OAuthError("invalid_authorization_details", checked.error);
    }
    const unknown = await unknownConfigurations.unknownAmong(
        tenantId,
        checked.named,
    );
    if (unknown.length > 0) {
        throw new OAuthError(
            "invalid_authorization_details",
            unknownConfigurationsDescription(unknown),
        );
    }
    const elsewhere = notAuthorizedBy(
        await unknownConfigurations.boundAmong(tenantId, checked.named),
        serverId,
    );
    if (elsewhere.length > 0) {
        throw new OAuthError(
            "invalid_authorization_details",
            notAuthorizedDescription(elsewhere),
        );
    }
    return checked.named;
}

/** The configurations an authorization request is granted, ready to store. */
export interface GrantedAuthorization extends GrantedConfigurations {
    /** Stored with the authorization (see `boundAuthorizationDetails`). */
    authorizationDetails?: Record<string, unknown>[];
}

/**
 * What an authorization request is granted by its `authorization_details` and
 * its `scope` (see {@link grantedConfigurations}). `ids` is empty for a
 * request without an offer that asks for nothing the tenant issues.
 *
 * A scope value stands only for the configurations that the authorization
 * server entry `serverId`, where the request arrived, may authorize
 * (`authorizationServers`): the others are left out like disabled ones. A
 * request that gets the whole offer instead may still cover such a
 * configuration, bound after the offer was made; the credential endpoint
 * refuses it.
 *
 * @throws OAuthError `invalid_authorization_details`, or `invalid_scope` when
 * the request asks only for scopes the offer does not contain
 */
export async function grantRequestedConfigurations(
    configurations: UnknownCredentialConfigurations,
    tenantId: string,
    request: { authorization_details?: unknown; scope?: string },
    offerIds: readonly string[] | undefined,
    serverId: string | undefined,
): Promise<GrantedAuthorization> {
    const named = await requestedCredentialConfigurations(
        configurations,
        tenantId,
        request.authorization_details,
        offerIds,
        serverId,
    );
    const granted = grantedConfigurations(
        { named, scope: request.scope, offerIds },
        request.scope
            ? await scopesOfServer(configurations, tenantId, serverId)
            : [],
    );
    if (offerIds?.length && granted.ids.length === 0)
        throw new OAuthError(
            "invalid_scope",
            "scope names no credential configuration of the credential offer",
        );
    return {
        ...granted,
        authorizationDetails: boundAuthorizationDetails(
            granted.ids,
            named.length > 0,
        ),
    };
}

/** The scopes of the enabled configurations the server may authorize. */
async function scopesOfServer(
    configurations: UnknownCredentialConfigurations,
    tenantId: string,
    serverId: string | undefined,
) {
    const scopes = await configurations.scopes(tenantId);
    const elsewhere = new Set(
        notAuthorizedBy(
            await configurations.boundAmong(
                tenantId,
                scopes.map(({ id }) => id),
            ),
            serverId,
        ),
    );
    return scopes.filter(({ id }) => !elsewhere.has(id));
}

/**
 * {@link grantRequestedConfigurations} for a pushed authorization request,
 * which must ask for something: a token without configurations would not be
 * limited at the credential endpoint. RFC 6749 Section 3.3 leaves a request
 * without a usable scope to a default or to `invalid_scope`; only an offer is
 * a default.
 *
 * @throws OAuthError `invalid_authorization_details` or `invalid_scope`
 */
export async function grantPushedRequest(
    ...input: Parameters<typeof grantRequestedConfigurations>
): Promise<GrantedAuthorization> {
    const granted = await grantRequestedConfigurations(...input);
    if (granted.ids.length === 0)
        throw new OAuthError(
            "invalid_scope",
            "The request names no credential configuration: send authorization_details or a scope of the issuer metadata",
        );
    return granted;
}

/**
 * Refuses a pushed authorization request at the built-in server whose token
 * would cover a configuration with interactive authorization steps
 * (`iaeActions`). Only the interactive authorization endpoint of that server
 * runs them; the authorization endpoint asks the user for nothing, so its
 * code would skip them.
 *
 * @param ids the configurations the request is granted
 * @throws OAuthError `invalid_request`
 */
export async function assertNoInteractiveSteps(
    configurations: Pick<
        UnknownCredentialConfigurations,
        "withInteractiveSteps"
    >,
    tenantId: string,
    ids: readonly string[],
): Promise<void> {
    const interactive = await configurations.withInteractiveSteps(
        tenantId,
        ids,
    );
    if (interactive.length > 0)
        throw new OAuthError(
            "invalid_request",
            `Interactive authorization is required for: ${interactive.join(", ")}`,
        );
}

/**
 * The offer a pushed authorization request of the chained or OID4VP-based
 * authorization server redeems (by its `issuer_state`), with the request
 * checked against it by {@link grantPushedRequest}. Returns the offer's
 * session ID (`undefined` for a wallet-initiated request without
 * `issuer_state`) and what the token grants.
 *
 * Callers run it before they verify the DPoP proof, which records the
 * proof's jti: a refused request leaves the proof unused.
 *
 * @param serverId The configured entry that handles the request.
 * @throws InvalidIssuerState when `issuer_state` names no offer that this
 *   server can redeem
 * @throws OAuthError `invalid_authorization_details` or `invalid_scope`
 */
export async function checkedPushedAuthorizationOffer(
    sessions: Pick<SessionStore, "getIssuanceForWalletReference">,
    configurations: UnknownCredentialConfigurations,
    tenantId: string,
    serverId: string,
    request: {
        issuer_state?: string;
        authorization_details?: unknown;
        scope?: string;
    },
): Promise<Omit<GrantedAuthorization, "ids"> & { offerId?: string }> {
    const offer = request.issuer_state
        ? await new ResolveIssuerState(sessions).execute(
              tenantId,
              request.issuer_state,
              serverId,
          )
        : undefined;
    const { scope, authorizationDetails } = await grantPushedRequest(
        configurations,
        tenantId,
        request,
        offer?.configurationIds,
        serverId,
    );
    return { offerId: offer?.id, scope, authorizationDetails };
}

/**
 * The stored `authorization_details` of a chained or OID4VP session. One
 * authorized before they were stored for every request has none: its token
 * is limited to the configurations of its issuance session.
 *
 * @throws OAuthError `invalid_grant` when that names none either
 */
export async function hostedAuthorizationDetails(
    sessions: Pick<SessionStore, "getForTenant">,
    tenantId: string,
    session: Pick<ChainedAsSession, "issuerState" | "authorizationDetails">,
): Promise<Record<string, unknown>[] | undefined> {
    if (storedConfigurationIds(session.authorizationDetails).length > 0)
        return session.authorizationDetails;
    const issuance = await sessions
        .getForTenant(tenantId, session.issuerState)
        .catch((error: unknown) => {
            // Without its issuance session, the token gets no credential.
            if (error instanceof SessionNotFound) return undefined;
            throw error;
        });
    if (!issuance) return undefined;
    const details = boundAuthorizationDetails(
        offeredConfigurationIds(issuance),
        false,
    );
    if (!details)
        throw new OAuthError(
            "invalid_grant",
            "The authorization names no credential configuration",
        );
    return details;
}
