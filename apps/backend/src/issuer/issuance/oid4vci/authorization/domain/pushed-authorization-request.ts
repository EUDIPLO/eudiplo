import { iaeAuthorizedConfigurations } from "./iae-steps.js";
import { OAuthError } from "./oauth-error.js";
import { assertS256CodeChallenge } from "./pkce.js";

/** RFC 9126 Section 2.2: lifetime of a PAR `request_uri`. */
export const PAR_REQUEST_URI_LIFETIME_SECONDS = 60;

/** FAPI 2.0 SP 5.3.2.1: authorization codes live at most 60 seconds. */
export const AUTHORIZATION_CODE_LIFETIME_SECONDS = 60;

/** Parameters of a pushed authorization request that the rules below check. */
export interface PushedAuthorizationParameters {
    request_uri?: string;
    response_type?: string;
    client_id?: string;
    redirect_uri?: string;
    code_challenge?: string;
    code_challenge_method?: string;
}

/** Enforce the FAPI 2.0 / HAIP requirements on a pushed authorization request. */
export function assertValidPushedAuthorizationRequest(
    body: PushedAuthorizationParameters,
): void {
    if (body.request_uri) {
        throw new OAuthError(
            "invalid_request",
            "The request_uri parameter must not be sent to the PAR endpoint",
        );
    }
    if (body.response_type !== "code") {
        throw new OAuthError(
            "unsupported_response_type",
            "Only response_type 'code' is supported",
        );
    }
    if (!body.client_id) {
        throw new OAuthError(
            "invalid_request",
            "Missing required parameter: client_id",
        );
    }
    if (!body.redirect_uri) {
        throw new OAuthError(
            "invalid_request",
            "Missing required parameter: redirect_uri",
        );
    }
    assertS256CodeChallenge(body.code_challenge, body.code_challenge_method);
}

/**
 * Most `authorization_details` entries a pushed authorization request may
 * carry. Each named configuration is looked up, so the number is bounded
 * before any lookup; a wallet names a handful at most.
 */
const MAX_AUTHORIZATION_DETAILS_ENTRIES = 64;

/**
 * The credential configurations the `authorization_details` of a pushed
 * authorization request name (RFC 9396, OID4VCI 1.0 Section 5.1.1), checked
 * where the request arrives so that the token never covers a configuration
 * the wallet did not ask for.
 *
 * Every entry must be an `openid_credential` entry with a
 * `credential_configuration_id`; with an offer (`offerIds`), each must be
 * one of the offer's. RFC 9396 Section 5 requires the authorization server to
 * refuse anything else, and more than
 * {@link MAX_AUTHORIZATION_DETAILS_ENTRIES} entries are refused too. Sent
 * form-encoded, the parameter is a JSON string.
 * Returns the named IDs without duplicates, empty when the request carries
 * no `authorization_details` (a `scope` request). Whether the configurations
 * exist is for the caller to check.
 *
 * @throws OAuthError `invalid_authorization_details`
 */
export function pushedAuthorizationConfigurationIds(
    authorizationDetails: unknown,
    offerIds: readonly string[] | undefined,
): string[] {
    let parsed: unknown = authorizationDetails;
    if (typeof authorizationDetails === "string") {
        try {
            parsed = JSON.parse(authorizationDetails);
        } catch {
            throw new OAuthError(
                "invalid_authorization_details",
                "authorization_details must be a JSON array",
            );
        }
    }
    if (
        Array.isArray(parsed) &&
        parsed.length > MAX_AUTHORIZATION_DETAILS_ENTRIES
    ) {
        throw new OAuthError(
            "invalid_authorization_details",
            `authorization_details may hold at most ${MAX_AUTHORIZATION_DETAILS_ENTRIES} entries`,
        );
    }
    const authorized = iaeAuthorizedConfigurations(parsed, offerIds);
    if ("error" in authorized) {
        throw new OAuthError("invalid_authorization_details", authorized.error);
    }
    return authorized.requested;
}

/**
 * Build the redirect back to the client, preserving any query component of
 * the registered redirect_uri (RFC 6749 Section 3.1.2).
 */
export function buildAuthorizationResponseUrl(
    redirectUri: string,
    params: Record<string, string | undefined>,
): string {
    const url = new URL(redirectUri);
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) {
            url.searchParams.set(key, value);
        }
    }
    return url.toString();
}
