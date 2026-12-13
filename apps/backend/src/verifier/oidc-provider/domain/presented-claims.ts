import { createHmac } from "node:crypto";

/**
 * Claims of the ID token that a presented claim must never replace: the
 * token's own (OpenID Connect Core 1.0 Section 2) and the technical claims
 * of an SD-JWT VC or mdoc that only describe the credential.
 */
const RESERVED_CLAIMS = new Set([
    "iss",
    "sub",
    "aud",
    "exp",
    "iat",
    "nbf",
    "jti",
    "auth_time",
    "nonce",
    "acr",
    "amr",
    "azp",
    "at_hash",
    "c_hash",
    "sid",
    "credentials",
    "vct",
    "vct#integrity",
    "cnf",
    "status",
    "_sd",
    "_sd_alg",
]);

/** Most claims a subject combines. */
export const MAX_SUBJECT_CLAIMS = 10;

/**
 * Which presented claims identify the user across sign-ins: one claim, or
 * several that only together identify a person (a name and a birthdate in a
 * PID without an identifier).
 */
export type SubjectClaim =
    | {
          /** ID of the credential query (DCQL) whose claim is used. */
          credentialId: string;
          /** Dot-separated path to the claim, e.g. `personal_administrative_number`. */
          claim: string;
          claims?: never;
      }
    | {
          /** ID of the credential query (DCQL) whose claims are used. */
          credentialId: string;
          /** Dot-separated paths to the claims, in the order they are hashed. */
          claims: string[];
          claim?: never;
      };

/** The dot-separated paths of a subject, in the order they are hashed. */
export function subjectClaimPaths(subject: SubjectClaim): string[] {
    return subject.claims ?? [subject.claim];
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The disclosed claims of one credential of a presentation: the first set
 * of values of the credential query with this ID.
 */
export function credentialClaims(
    credentials: unknown[] | undefined,
    credentialId: string,
): Record<string, unknown> | undefined {
    for (const credential of credentials ?? []) {
        if (!isRecord(credential) || credential.id !== credentialId) continue;
        const values = credential.values;
        const first = Array.isArray(values) ? values[0] : undefined;
        return isRecord(first) ? first : undefined;
    }
    return undefined;
}

/** The claim at a dot-separated path, or undefined. */
export function claimAt(
    claims: Record<string, unknown> | undefined,
    path: string,
): unknown {
    let current: unknown = claims;
    for (const segment of path.split(".")) {
        // Own properties only: `__proto__` or `constructor` reach nothing.
        if (!isRecord(current) || !Object.hasOwn(current, segment)) {
            return undefined;
        }
        current = current[segment];
    }
    return current;
}

/**
 * A subject that stays the same for one user and one client across
 * sign-ins: HMAC-SHA-256, keyed with a secret of the instance, over the
 * tenant, the client, the issuer and the claim value. With the issuer in
 * it, two issuers that hand out the same value never share a subject. Another client gets another
 * subject for the same user (pairwise, OpenID Connect Core 1.0 Section
 * 8.1). Without the key, nobody can compute a user's subject at another
 * client or guess the value from `sub`.
 *
 * One value is hashed as a string, several as an array of strings, so a
 * single claim keeps the subject it always had and never equals a subject
 * of several claims.
 */
export function pairwiseSubject(
    key: Uint8Array,
    tenantId: string,
    clientId: string,
    issuer: string,
    value: string | number | (string | number)[],
): string {
    const hashed = Array.isArray(value) ? value.map(String) : String(value);
    return createHmac("sha256", key)
        .update(JSON.stringify([tenantId, clientId, issuer, hashed]))
        .digest("base64url");
}

/** A claim value a subject can rest on: a non-empty string or a finite number. */
function subjectValue(value: unknown): string | number | undefined {
    if (typeof value === "string" && value.length > 0) return value;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    return undefined;
}

/**
 * The subject for a presentation, or undefined when a claim is missing or
 * is not a string or number, or the credential's issuer is not known.
 */
export function subjectFromPresentation(
    key: Uint8Array,
    tenantId: string,
    clientId: string,
    subject: SubjectClaim,
    credentials: unknown[] | undefined,
    issuers: Record<string, string> | undefined,
): string | undefined {
    const issuer = issuers?.[subject.credentialId];
    if (!issuer) return undefined;
    const claims = credentialClaims(credentials, subject.credentialId);
    const values: (string | number)[] = [];
    for (const path of subjectClaimPaths(subject)) {
        const value = subjectValue(claimAt(claims, path));
        if (value === undefined) return undefined;
        values.push(value);
    }
    return pairwiseSubject(
        key,
        tenantId,
        clientId,
        issuer,
        subject.claims ? values : values[0],
    );
}

/** The parts of a DCQL credential query that decide which claims it requests. */
export interface RequestedClaims {
    format?: string;
    claims?: { id?: string; path: (string | number | null)[] }[];
    claim_sets?: string[][];
}

/**
 * Whether a claims path pointer of the query discloses the subject path.
 * For SD-JWT VC, the pointer must name the path or an object above it. An
 * mdoc pointer is `[namespace, element]` (OpenID4VP 1.0 Section 7.2), and
 * the verifier puts the elements of all namespaces side by side, so the
 * path starts with the element.
 */
function discloses(
    format: string | undefined,
    pointer: (string | number | null)[],
    segments: string[],
): boolean {
    if (format === "mso_mdoc") {
        return pointer.length === 2 && pointer[1] === segments[0];
    }
    return (
        pointer.length > 0 &&
        pointer.length <= segments.length &&
        pointer.every((segment, i) => segment === segments[i])
    );
}

/**
 * Why a credential query would not always disclose the subject's claims,
 * or undefined when it does. With `claim_sets`, every set must contain a
 * claim that discloses the path, since the wallet may answer with any of
 * them. A query without `claims` requests only what the credential always
 * discloses, which the configuration cannot tell, so it passes.
 */
export function subjectClaimsProblem(
    query: RequestedClaims,
    paths: string[],
): string | undefined {
    if (!query.claims) return undefined;
    for (const path of paths) {
        const segments = path.split(".");
        const covering = query.claims.filter((claim) =>
            discloses(query.format, claim.path, segments),
        );
        if (covering.length === 0) {
            return `does not request the subject claim '${path}'`;
        }
        if (query.claim_sets) {
            const ids = new Set(covering.map((claim) => claim.id));
            if (
                !query.claim_sets.every((set) => set.some((id) => ids.has(id)))
            ) {
                return `requests the subject claim '${path}' only in some of its claim_sets`;
            }
        }
    }
    return undefined;
}

/**
 * The claims of one credential for the top level of the ID token, without
 * the reserved ones, so a relying party can map `given_name` directly.
 */
export function topLevelClaims(
    credentials: unknown[] | undefined,
    credentialId: string,
): Record<string, unknown> {
    const claims = credentialClaims(credentials, credentialId) ?? {};
    return Object.fromEntries(
        Object.entries(claims).filter(([name]) => !RESERVED_CLAIMS.has(name)),
    );
}
