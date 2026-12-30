import {
    type ClaimPath,
    type DcqlClaimQuery,
    mdocClaimName,
} from "./dcql-claim-policy.js";

/**
 * Registered claims of an SD-JWT VC that describe the credential, not its
 * subject. They stay in the result unless the wallet disclosed them by
 * choice, which SD-JWT VC allows for `iat`.
 */
const CREDENTIAL_CLAIMS = new Set([
    "iss",
    "iat",
    "nbf",
    "exp",
    "vct",
    "vct#integrity",
    "aka_vcts",
]);

/** The claims left for the relying party and the names of the dropped ones. */
export interface RequestedClaimsResult {
    claims: Record<string, unknown>;
    /** Dotted paths, without values. */
    dropped: string[];
}

/** Marks a value no requested path selects; `undefined` could be a value. */
const NOT_REQUESTED = Symbol("not requested");

/**
 * Keeps what the selected claims request of a disclosed SD-JWT VC payload,
 * by claims path pointer (OpenID4VP 1.0 Section 7.1), and the claims that
 * describe the credential itself. A path to an object or array keeps all of
 * it; a deeper path keeps only that member of its parents. An array a path
 * selects an element of by index is kept whole: elements the wallet withheld
 * leave no gap, so the index may name another element than in the credential.
 *
 * A query without claims requests what the credential discloses without any
 * disclosure (OpenID4VP 1.0 Section 6.4.1): then the result is what
 * `issuerPayload`, the payload of the issuer-signed JWT, carries in the clear.
 */
export function requestedSdJwtClaims(
    payload: Record<string, unknown>,
    selectedClaims: readonly DcqlClaimQuery[] | undefined,
    issuerPayload: Record<string, unknown>,
): RequestedClaimsResult {
    const dropped: string[] = [];
    if (!selectedClaims?.length) {
        const claims = withoutDigests(issuerPayload) as Record<string, unknown>;
        collectAdditions(payload, claims, [], dropped);
        return { claims, dropped };
    }
    const claims = selectMembers(
        payload,
        [
            ...[...CREDENTIAL_CLAIMS]
                .filter((name) => Object.hasOwn(issuerPayload, name))
                .map((name) => [name]),
            ...selectedClaims.map((claim) => claim.path),
        ],
        [],
        dropped,
    );
    return { claims: claims === NOT_REQUESTED ? {} : claims, dropped };
}

/**
 * Keeps the requested elements of verified mdoc claims, which
 * `flattenMdocClaims` holds by element name with the value of the requested
 * namespace. A query without claims requests no data element.
 */
export function requestedMdocClaims(
    claims: Record<string, unknown>,
    selectedClaims: readonly DcqlClaimQuery[] | undefined,
): RequestedClaimsResult {
    const requested = new Set(
        // A configured path may hold numbers; elements are named by text.
        (selectedClaims ?? []).map((claim) =>
            String(mdocClaimName(claim.path)),
        ),
    );
    const entries = Object.entries(claims);
    return {
        claims: Object.fromEntries(
            entries.filter(([name]) => requested.has(name)),
        ),
        dropped: entries
            .map(([name]) => name)
            .filter((name) => !requested.has(name)),
    };
}

function select(
    value: unknown,
    paths: ClaimPath[],
    at: string[],
    dropped: string[],
): unknown {
    if (paths.some((path) => path.length === 0)) {
        return value;
    }
    if (paths.length > 0 && Array.isArray(value)) {
        if (paths.some(([segment]) => segment !== null)) return value;
        const rest = paths.map((path) => path.slice(1));
        const elements = value
            .map((element, index) =>
                select(element, rest, [...at, String(index)], dropped),
            )
            .filter((element) => element !== NOT_REQUESTED);
        return elements.length > 0 ? elements : NOT_REQUESTED;
    }
    if (paths.length > 0 && isRecord(value)) {
        return selectMembers(value, paths, at, dropped);
    }
    dropped.push(at.join("."));
    return NOT_REQUESTED;
}

function selectMembers(
    value: Record<string, unknown>,
    paths: ClaimPath[],
    at: string[],
    dropped: string[],
): Record<string, unknown> | typeof NOT_REQUESTED {
    const members = Object.entries(value)
        .filter(([, member]) => member !== undefined)
        .map(([name, member]): [string, unknown] => [
            name,
            select(
                member,
                // The rest of every path whose first segment is this member.
                paths
                    .filter(
                        ([segment]) =>
                            segment !== null && String(segment) === name,
                    )
                    .map((path) => path.slice(1)),
                [...at, name],
                dropped,
            ),
        ])
        .filter(([, member]) => member !== NOT_REQUESTED);
    // Defines own properties, whatever the claim name (`__proto__`).
    return members.length > 0 ? Object.fromEntries(members) : NOT_REQUESTED;
}

/**
 * An SD-JWT payload without the digests of its disclosures: `_sd` and
 * `_sd_alg` members and `{ "...": digest }` array elements (RFC 9901
 * Section 4.2), so what is left when nothing is disclosed.
 */
function withoutDigests(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value
            .filter((element) => !(isRecord(element) && "..." in element))
            .map(withoutDigests);
    }
    if (!isRecord(value)) return value;
    return Object.fromEntries(
        Object.entries(value)
            .filter(([name]) => name !== "_sd" && name !== "_sd_alg")
            .map(([name, member]) => [name, withoutDigests(member)]),
    );
}

/** Adds the paths `disclosed` has beyond `kept`; an array counts as one. */
function collectAdditions(
    disclosed: Record<string, unknown>,
    kept: Record<string, unknown>,
    at: string[],
    dropped: string[],
): void {
    for (const [name, value] of Object.entries(disclosed)) {
        const path = [...at, name];
        const counterpart = Object.hasOwn(kept, name) ? kept[name] : undefined;
        if (isRecord(value) && isRecord(counterpart)) {
            collectAdditions(value, counterpart, path, dropped);
        } else if (JSON.stringify(value) !== JSON.stringify(counterpart)) {
            dropped.push(path.join("."));
        }
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
