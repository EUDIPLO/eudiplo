/**
 * The credential configurations an authorization request's
 * `authorization_details` (RFC 9396, OID4VCI 1.0 Section 5.1.1) name, checked
 * the same way wherever such a request arrives: at the pushed authorization
 * request endpoints of every authorization server and at the interactive
 * authorization endpoint (IAE).
 */
/**
 * Most `authorization_details` entries a request may carry. Each named
 * configuration is looked up, so the number is bounded before any lookup; a
 * wallet names a handful at most.
 */
const MAX_AUTHORIZATION_DETAILS_ENTRIES = 64;

export type AuthorizedConfigurations =
    | {
          /** Every configuration the authorization covers. */
          ids: string[];
          /**
           * The configurations the request named, without duplicates. Empty
           * when it named none: the authorization then covers the whole
           * offer, which `ids` already is.
           */
          requested: string[];
      }
    | { error: string };

/**
 * The `authorization_details` value as sent: form-encoded it is a JSON
 * string. More than {@link MAX_AUTHORIZATION_DETAILS_ENTRIES} entries are
 * refused.
 */
function parseAuthorizationDetails(
    authorizationDetails: unknown,
): { value: unknown } | { error: string } {
    let value = authorizationDetails;
    if (typeof authorizationDetails === "string") {
        try {
            value = JSON.parse(authorizationDetails);
        } catch {
            return { error: "authorization_details must be a JSON array" };
        }
    }
    if (
        Array.isArray(value) &&
        value.length > MAX_AUTHORIZATION_DETAILS_ENTRIES
    ) {
        return {
            error: `authorization_details may hold at most ${MAX_AUTHORIZATION_DETAILS_ENTRIES} entries`,
        };
    }
    return { value };
}

/**
 * The `credential_configuration_id`s of the `authorization_details`, or an
 * error for an entry that is not an `openid_credential` entry with a
 * `credential_configuration_id`: RFC 9396 Section 5 requires the
 * authorization server to refuse unknown types and entries that do not
 * conform to theirs.
 */
function requestedCredentialConfigurationIds(
    authorizationDetails: unknown,
): { ids: string[] } | { error: string } {
    if (authorizationDetails === undefined) {
        return { ids: [] };
    }
    if (!Array.isArray(authorizationDetails)) {
        return { error: "authorization_details must be an array" };
    }
    const ids: string[] = [];
    for (const entry of authorizationDetails) {
        const record =
            typeof entry === "object" && entry !== null
                ? (entry as Record<string, unknown>)
                : undefined;
        if (record?.type !== "openid_credential") {
            return {
                error: "authorization_details may only contain entries of type openid_credential",
            };
        }
        const id = record.credential_configuration_id;
        if (typeof id !== "string" || id.length === 0) {
            return {
                error: "Every authorization_details entry needs a credential_configuration_id",
            };
        }
        ids.push(id);
    }
    return { ids };
}

/**
 * The credential configurations an authorization covers:
 *
 * - with an offer (`offerIds`), the requested configurations, else (none
 *   requested) the whole offer. A request that names a configuration outside
 *   the offer is refused, so the token never covers a configuration the
 *   wallet was not offered;
 * - without an offer, the requested configurations.
 *
 * An empty array names no configuration, like a request without
 * `authorization_details` (a `scope` request): RFC 9396 does not forbid it,
 * and the authorization covers the offer, never more.
 *
 * Duplicates are removed; the order of the request (or the offer) is kept.
 * An error is answered as `invalid_authorization_details` (RFC 9396
 * Section 5). Whether the configurations exist is for the caller to check.
 */
export function authorizedConfigurations(
    authorizationDetails: unknown,
    offerIds: readonly string[] | undefined,
): AuthorizedConfigurations {
    const parsed = parseAuthorizationDetails(authorizationDetails);
    if ("error" in parsed) {
        return parsed;
    }
    const named = requestedCredentialConfigurationIds(parsed.value);
    if ("error" in named) {
        return named;
    }
    const requested = [...new Set(named.ids)];
    if (offerIds === undefined) {
        return { ids: requested, requested };
    }
    const outside = requested.filter((id) => !offerIds.includes(id));
    if (outside.length > 0) {
        return {
            error: `authorization_details names a credential configuration that is not in the credential offer: ${outside.join(", ")}`,
        };
    }
    return {
        ids: requested.length > 0 ? requested : [...new Set(offerIds)],
        requested,
    };
}

/** `error_description` for requested IDs the tenant has no enabled configuration for. */
export function unknownConfigurationsDescription(
    unknown: readonly string[],
): string {
    return `Unknown credential configuration: ${unknown.join(", ")}`;
}

/**
 * The `authorization_details` bound to an authorization: one
 * `openid_credential` entry per requested configuration, or `undefined` when
 * the request named none. Only these normalized entries are stored, never
 * the wallet's own (which may still be a form-encoded string), so the token
 * covers exactly the checked configurations.
 */
export function boundAuthorizationDetails(
    requested: readonly string[],
): Record<string, unknown>[] | undefined {
    return requested.length > 0
        ? requested.map((id) => ({
              type: "openid_credential",
              credential_configuration_id: id,
          }))
        : undefined;
}

/**
 * The `authorization_details` an access token grants and its token response
 * returns: one `openid_credential` entry per configuration, with
 * `credential_identifiers` (OID4VCI 1.0 Section 6.2), which the wallet then
 * sends as `credential_identifier` (Section 8.2). Each configuration is its
 * own credential dataset, identified by its ID.
 */
export function grantedAuthorizationDetails(
    ids: readonly string[],
): Record<string, unknown>[] {
    return ids.map((id) => ({
        type: "openid_credential",
        credential_configuration_id: id,
        credential_identifiers: [id],
    }));
}
