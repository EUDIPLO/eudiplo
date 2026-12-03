/**
 * Which credential configurations an interactive authorization covers, and
 * which steps the wallet completes for them.
 *
 * The code the interactive authorization endpoint (IAE) issues is redeemed
 * for an access token whose `authorization_details` the token endpoint derives
 * from the request's `authorization_details` and the offer. The IAE has to
 * require the steps of every configuration that token authorizes, not only of
 * the first one the wallet names.
 */

/** Minimal shape of a configured IAE action. */
interface IaeStep {
    type: string;
    presentationConfigId?: string;
    url?: string;
}

export type IaeAuthorizedConfigurations =
    | {
          /** Every configuration the code will authorize. */
          ids: string[];
          /**
           * The configurations the request named, to bind to the code as its
           * `authorization_details`. Empty when it named none: the token then
           * covers the whole offer, which `ids` already is.
           */
          requested: string[];
      }
    | { error: string };

/**
 * The `credential_configuration_id`s of the IAE request's
 * `authorization_details` (RFC 9396, OID4VCI Section 5.1.1), or an error for
 * an entry that is not an `openid_credential` entry with a
 * `credential_configuration_id`: RFC 9396 Section 5 requires the authorization
 * server to refuse unknown types and entries that do not conform to theirs.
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
 * The credential configurations an IAE authorization covers:
 *
 * - with an offer, the requested configurations, else (none requested) the
 *   whole offer. A request that names a configuration outside the offer is
 *   refused, so the token can never cover a configuration whose steps were
 *   skipped;
 * - without an offer, the requested configurations.
 *
 * Duplicates are removed; the order of the request (or the offer) is kept.
 * An error is answered as `invalid_authorization_details` (RFC 9396
 * Section 5).
 */
export function iaeAuthorizedConfigurations(
    authorizationDetails: unknown,
    offerIds: readonly string[] | undefined,
): IaeAuthorizedConfigurations {
    const parsed = requestedCredentialConfigurationIds(authorizationDetails);
    if ("error" in parsed) {
        return parsed;
    }
    const requested = [...new Set(parsed.ids)];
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

/**
 * Steps that ask the same thing of the user count once. `label`,
 * `description` and `callbackUrl` only describe a step; EUDIPLO does not act
 * on them, so they do not make a step different.
 */
function stepKey(step: IaeStep): string {
    return JSON.stringify([
        step.type,
        step.presentationConfigId ?? null,
        step.url ?? null,
    ]);
}

/**
 * The steps of several credential configurations: their `iaeActions`
 * concatenated in configuration order. A step that asks for the same
 * presentation configuration, or the same web page, as an earlier one is
 * dropped; the first occurrence (and its label) is kept.
 */
export function combineIaeSteps<T extends IaeStep>(
    stepLists: readonly (readonly T[] | undefined | null)[],
): T[] {
    const seen = new Set<string>();
    const combined: T[] = [];
    for (const steps of stepLists) {
        for (const step of steps ?? []) {
            const key = stepKey(step);
            if (!seen.has(key)) {
                seen.add(key);
                combined.push(step);
            }
        }
    }
    return combined;
}

/**
 * The `authorization_details` bound to an IAE code: one `openid_credential`
 * entry per requested configuration, or `undefined` when the request named
 * none. Only these normalized entries reach the token endpoint, never the
 * wallet's own, so the token covers exactly the configurations whose steps
 * the wallet completed.
 */
export function iaeBoundAuthorizationDetails(
    requested: readonly string[],
): Record<string, unknown>[] | undefined {
    return requested.length > 0
        ? requested.map((id) => ({
              type: "openid_credential",
              credential_configuration_id: id,
          }))
        : undefined;
}
