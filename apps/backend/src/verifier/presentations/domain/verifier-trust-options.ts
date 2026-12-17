import { revocationModeToPolicy } from "../../../trust/revocation-policy.util.js";
import {
    credentialIssuerServiceTypes,
    DEFAULT_VERIFIER_SKEW_SECONDS,
    type RevocationCheckMode,
    type TrustListRef,
    type VerifierOptions,
} from "../../../trust/types.js";

/** A `trusted_authorities` entry of a DCQL credential query. */
export type DcqlTrustedAuthority =
    | { type: "etsi_tl"; values: TrustListRef[] }
    | { type: "openid_federation"; values: string[] };

/**
 * The most `etsi_tl` entries of a credential query that verification tries,
 * so that a response cannot make EUDIPLO load the lists of any number of
 * entries. Later entries are ignored.
 */
export const MAX_TRUST_LIST_ALTERNATIVES = 10;

/**
 * The trust lists of each `etsi_tl` entry of a credential query, one array
 * per entry with values, in query order, at most
 * {@link MAX_TRUST_LIST_ALTERNATIVES}. Entries are alternatives (OpenID4VP
 * 1.0 §6.1.1): a credential is trusted when the lists of one entry trust its
 * issuer, see {@link verifyWithTrustListAlternatives}. Without such an entry
 * there is one alternative without trust lists, in which federation decides
 * or, with `allowUntrustedIssuers`, nothing does.
 */
export function trustListAlternatives(
    authorities: DcqlTrustedAuthority[] | undefined,
): [TrustListRef[], ...TrustListRef[][]] {
    const alternatives: TrustListRef[][] =
        authorities
            ?.filter(
                (
                    auth,
                ): auth is Extract<DcqlTrustedAuthority, { type: "etsi_tl" }> =>
                    auth.type === "etsi_tl",
            )
            .map((entry) => entry.values ?? [])
            .filter((values) => values.length > 0)
            .slice(0, MAX_TRUST_LIST_ALTERNATIVES) ?? [];
    const [head, ...rest] = alternatives;
    return head ? [head, ...rest] : [[]];
}

/**
 * Failure types that depend on the trust lists used, after which the next
 * `etsi_tl` entry is tried. Any other failure, such as an invalid signature
 * or a revoked credential, is the same for every entry and is returned at
 * once.
 */
const TRUST_SOURCE_FAILURES: ReadonlySet<string> = new Set([
    "trust_chain_not_trusted",
    "no_trust_chain_to_root",
    "trust_list_unavailable",
]);

/**
 * Verify with the trust lists of each alternative in turn and return the
 * first verified result. Only a failure of a type in
 * {@link TRUST_SOURCE_FAILURES}, or an error, moves on to the next one; any
 * other failure is returned at once. Each entry is checked on its own, so a list of a
 * later entry that cannot be loaded, or the certificates of several entries
 * together, do not fail an entry that trusts the issuer. When no
 * alternative verifies, the outcome of the first one is returned or thrown,
 * so a query fails as it did when only its first entry was used.
 */
export async function verifyWithTrustListAlternatives<
    T extends { verified: boolean; failure?: { type?: string } },
>(
    alternatives: readonly [TrustListRef[], ...TrustListRef[][]],
    verify: (trustLists: TrustListRef[]) => Promise<T>,
): Promise<T> {
    let first: { result: T } | { error: unknown } | undefined;
    for (const trustLists of alternatives) {
        try {
            // One entry at a time, like the lists of an entry: bounds the
            // outbound requests per presentation.
            const result = await verify(trustLists); // NOSONAR: sequential on purpose, see above
            if (result.verified) {
                return result;
            }
            if (!TRUST_SOURCE_FAILURES.has(result.failure?.type ?? "")) {
                // This entry got past the trust check: its reason counts.
                return result;
            }
            first ??= { result };
        } catch (error: unknown) {
            first ??= { error };
        }
    }
    // At least one alternative ran, so first is set.
    if ("error" in first!) {
        throw first.error;
    }
    return first!.result;
}

/** The OpenID Federation trust anchors of every `openid_federation` entry. */
function federationTrustAnchors(
    authorities: DcqlTrustedAuthority[] | undefined,
): string[] {
    return (
        authorities
            ?.filter(
                (
                    auth,
                ): auth is Extract<
                    DcqlTrustedAuthority,
                    { type: "openid_federation" }
                > => auth.type === "openid_federation",
            )
            .flatMap((entry) => entry.values ?? []) ?? []
    );
}

/**
 * Trust options for verifying a presented credential: the resolved trust
 * lists, OpenID Federation trust anchors, revocation policy and clock skew.
 * Issuers must be listed as PID, Pub-EAA or EAA issuance services of a LoTE,
 * or as granted qualified QEAA services of an ETSI TS 119 612 Trusted List.
 *
 * Which `trusted_authorities` entry decides:
 * - an `etsi_tl` trust list: the issuer must be listed in it. An
 *   `openid_federation` entry of the same query does not widen it: a
 *   credential is checked one way, by its certificate chain.
 * - only `openid_federation`: the SD-JWT VC issuer named in `iss` must chain
 *   to one of its trust anchors, and the credential must be signed with the
 *   key `kid` of its resolved `openid_credential_issuer` metadata
 *   (`federation-only`). No `x5c` is needed; mDOCs are rejected. The
 *   trust anchors must be registered with pinned keys for `tenantId`.
 * - none: the issuer is not checked. Only reachable when the presentation
 *   config sets `allowUntrustedIssuers` (see {@link missingTrustedAuthorities}).
 */
export function verifierTrustOptions(input: {
    trustLists: TrustListRef[];
    /**
     * The tenant of the presentation: managed trust-list IDs, the sequence
     * numbers of accepted lists and federation trust anchors are its own.
     */
    tenantId: string;
    authorities: DcqlTrustedAuthority[] | undefined;
    statusCheckMode?: RevocationCheckMode;
    skewSeconds: number | undefined;
}): VerifierOptions {
    const federationAnchors = federationTrustAnchors(input.authorities);
    const federationDecides =
        federationAnchors.length > 0 && input.trustLists.length === 0;

    return {
        trustListSource: {
            lotes: input.trustLists,
            acceptedServiceTypes: [...credentialIssuerServiceTypes],
            tenantId: input.tenantId,
        },
        federationTrustSource: federationDecides
            ? {
                  tenantId: input.tenantId,
                  mode: "federation-only",
                  trustAnchors: federationAnchors.map((value) => ({
                      entityId: value,
                      entityConfigurationUri: `${value.replace(/\/$/, "")}/.well-known/openid-federation`,
                  })),
              }
            : undefined,
        policy: {
            // Under federation the key comes from the issuer's metadata.
            requireX5c: !federationDecides,
            revocation: revocationModeToPolicy(input.statusCheckMode),
        },
        skewSeconds: input.skewSeconds ?? DEFAULT_VERIFIER_SKEW_SECONDS,
    };
}
