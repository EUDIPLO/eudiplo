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

export type NamedConfigurations =
    | {
          /** The configurations the request named, without duplicates. */
          named: string[];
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
 * The credential configurations the `authorization_details` of a request
 * name. With an offer (`offerIds`), a configuration outside it is refused, so
 * the token never covers one the wallet was not offered.
 *
 * An empty array names no configuration, like a request without
 * `authorization_details`: RFC 9396 does not forbid it. What such a request
 * and the `scope` parameter are granted is decided by
 * `grantedConfigurations`.
 *
 * Duplicates are removed; the order of the request is kept. An error is
 * answered as `invalid_authorization_details` (RFC 9396 Section 5). Whether
 * the configurations exist is for the caller to check.
 */
export function namedConfigurations(
    authorizationDetails: unknown,
    offerIds: readonly string[] | undefined,
): NamedConfigurations {
    const parsed = parseAuthorizationDetails(authorizationDetails);
    if ("error" in parsed) {
        return parsed;
    }
    const requested = requestedCredentialConfigurationIds(parsed.value);
    if ("error" in requested) {
        return requested;
    }
    const named = [...new Set(requested.ids)];
    const outside = offerIds
        ? named.filter((id) => !offerIds.includes(id))
        : [];
    if (outside.length > 0) {
        return {
            error: `authorization_details names a credential configuration that is not in the credential offer: ${outside.join(", ")}`,
        };
    }
    return { named };
}

/** `error_description` for requested IDs the tenant has no enabled configuration for. */
export function unknownConfigurationsDescription(
    unknown: readonly string[],
): string {
    return `Unknown credential configuration: ${unknown.join(", ")}`;
}

/**
 * The `authorization_details` stored with an authorization: one
 * `openid_credential` entry per granted configuration, never the wallet's own
 * entries (which may still be a form-encoded string), so the token covers
 * exactly the checked configurations. When the request named none itself, the
 * entries are marked `granted_by: "scope"`: they limit the token, but the
 * token response does not return them (see {@link namedConfigurationIds}).
 */
export function boundAuthorizationDetails(
    ids: readonly string[],
    named = true,
): Record<string, unknown>[] | undefined {
    return ids.length > 0
        ? ids.map((id) => ({
              type: "openid_credential",
              credential_configuration_id: id,
              ...(named ? {} : { granted_by: "scope" }),
          }))
        : undefined;
}

/**
 * The configurations of stored `authorization_details` that come from a
 * request with `authorization_details` of its own; empty for a request by
 * `scope` or one that got the whole offer.
 */
export function namedConfigurationIds(stored: unknown): string[] {
    return openidCredentialEntries(stored)
        .filter((entry) => entry.granted_by !== "scope")
        .map((entry) => entry.credential_configuration_id);
}

/** Every configuration stored `authorization_details` grant. */
export function storedConfigurationIds(stored: unknown): string[] {
    return openidCredentialEntries(stored).map(
        (entry) => entry.credential_configuration_id,
    );
}

/**
 * The `openid_credential` entries with a `credential_configuration_id`.
 * Malformed input is ignored: sessions of older versions hold the wallet's
 * own value, which may be a JSON string.
 */
function openidCredentialEntries(
    raw: unknown,
): (Record<string, unknown> & { credential_configuration_id: string })[] {
    let entries = raw;
    if (typeof raw === "string") {
        try {
            entries = JSON.parse(raw);
        } catch {
            return [];
        }
    }
    if (!Array.isArray(entries)) return [];
    return entries.filter(
        (entry) =>
            typeof entry === "object" &&
            entry !== null &&
            entry.type === "openid_credential" &&
            typeof entry.credential_configuration_id === "string" &&
            entry.credential_configuration_id.length > 0,
    );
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
