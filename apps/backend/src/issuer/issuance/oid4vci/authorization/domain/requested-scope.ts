/** An enabled credential configuration and the `scope` its metadata publishes. */
export interface CredentialConfigurationScope {
    id: string;
    scope: string;
}

/** What an authorization request asks for, already checked where noted. */
export interface RequestedConfigurations {
    /** Configurations its `authorization_details` name, checked. */
    named: readonly string[];
    /** Its `scope` parameter. */
    scope: string | undefined;
    /** Configurations of the offer it redeems; `undefined` without one. */
    offerIds: readonly string[] | undefined;
}

export interface GrantedConfigurations {
    /** Every configuration the authorization covers; empty when it covers none. */
    ids: string[];
    /**
     * The granted scope values, for the token response (RFC 6749
     * Section 5.1). `undefined` when the request had no `scope` or no granted
     * configuration has one.
     */
    scope?: string;
}

/**
 * The credential configurations an authorization request is granted
 * (OID4VCI 1.0 Section 5.1.2):
 *
 * - every configuration its `authorization_details` name;
 * - every enabled configuration of each requested scope value, limited to the
 *   offer. Several configurations may share a value (Section 12.2.4); if the
 *   `authorization_details` name one of them, they decide for that value;
 * - unknown scope values are ignored, like those only a disabled configuration
 *   has: the issuer metadata does not publish them. A request that is left with nothing
 *   gets the whole offer, unless it asked for a scope the offer does not
 *   contain: replacing that by the offer would grant what nobody requested.
 *
 * `ids` lists the named ones first, then those of the scope in the order of
 * the offer: the steps of the interactive flow run in this order.
 *
 * Without an offer there is no default, so `ids` may be empty; the caller
 * decides whether to refuse that.
 */
export function grantedConfigurations(
    { named, scope, offerIds }: RequestedConfigurations,
    configurations: readonly CredentialConfigurationScope[],
): GrantedConfigurations {
    const values = new Set(scope?.split(" ").filter(Boolean));
    const known = configurations.filter((entry) => values.has(entry.scope));
    const grantable = offerIds
        ? [...new Set(offerIds)].flatMap((offered) =>
              known.filter(({ id }) => id === offered),
          )
        : known;
    const decidedByDetails = new Set(
        configurations
            .filter(({ id }) => named.includes(id))
            .map((entry) => entry.scope),
    );
    const byScope = grantable.filter(
        (entry) => !decidedByDetails.has(entry.scope),
    );
    const requested = [...named, ...byScope.map(({ id }) => id)];
    const ids =
        requested.length === 0 && known.length === 0
            ? [...new Set(offerIds)]
            : requested;
    if (values.size === 0) return { ids };
    // Without a matching value, the scopes that stand for what is granted.
    const granted =
        grantable.length > 0
            ? grantable
            : configurations.filter(({ id }) => ids.includes(id));
    const grantedScope = [...new Set(granted.map((entry) => entry.scope))].join(
        " ",
    );
    return { ids, ...(grantedScope ? { scope: grantedScope } : {}) };
}
