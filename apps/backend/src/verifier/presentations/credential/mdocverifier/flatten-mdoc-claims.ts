/**
 * The claims of all namespaces of an mDOC by element name, as the session
 * result carries them.
 *
 * A requested claim `[namespace, element]` takes its value from that
 * namespace only (OpenID4VP 1.0 Section 7.2): when another namespace of the
 * credential has an element of the same name, the order in which the wallet
 * sends the namespaces must not decide which value is returned. An element
 * that none of the namespaces it was requested from discloses is left out,
 * not filled from another namespace. When a query requests one element name
 * from several namespaces, the first requested namespace that discloses it
 * gives the value; each of them is still checked on its own
 * (`evaluateMdocClaimSelection`). Elements nobody requested by namespace
 * keep the value of the last namespace that has them.
 *
 * Namespaces and elements can have any name, so nothing is read from or
 * written to a prototype.
 */
export function flattenMdocClaims(
    claimsByNamespace: Record<string, Record<string, unknown>>,
    requestedClaimPaths: readonly (readonly (string | number)[])[] | undefined,
): Record<string, unknown> {
    const claims = new Map<string, unknown>();
    for (const namespace of Object.keys(claimsByNamespace)) {
        for (const [element, value] of Object.entries(
            claimsByNamespace[namespace],
        )) {
            claims.set(element, value);
        }
    }
    const taken = new Set<string>();
    for (const path of requestedClaimPaths ?? []) {
        if (path.length < 2) continue;
        // A configured path may hold numbers; elements are named by text.
        const namespace = String(path[0]);
        const element = String(path[1]);
        if (taken.has(element)) continue;
        const nsClaims = Object.hasOwn(claimsByNamespace, namespace)
            ? claimsByNamespace[namespace]
            : undefined;
        if (nsClaims && Object.hasOwn(nsClaims, element)) {
            claims.set(element, nsClaims[element]);
            taken.add(element);
        } else {
            claims.delete(element);
        }
    }
    return Object.fromEntries(claims);
}
