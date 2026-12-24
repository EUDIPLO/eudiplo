import type { VerificationFailureType } from "../credential/verification-failure.js";
import {
    CLAIM_VALUE_MISMATCH,
    CREDENTIAL_TYPE_MISMATCH,
} from "./dcql-claim-policy.js";
import {
    type CredentialQueryAuthorities,
    missingTrustedAuthorities,
} from "./trusted-authority-requirement.js";

/**
 * What the event register keeps about a presentation. The register is never
 * pruned, so this is built from the tenant's configuration and from fixed
 * codes only: no claim value, no transaction data, no user identifier and
 * no text a wallet or an API caller chose.
 */

/** Who asked for a presentation: a caller of the management API or a sign-in. */
export interface PresentationRequester {
    type: "client" | "user" | "system" | "oidc_client";
    /** For a `user` the client they used; the subject stays in the audit log. */
    clientId?: string;
}

/**
 * A user in `createdBy`, followed by the client they used. Not `user:`,
 * which names the user of an offer.
 */
const USER_VIA_CLIENT = "user_via";

/**
 * The requester as `createdBy` of the session: `client:<client ID>`,
 * `oidc_client:<client ID>`, `user_via:<client ID>`, or without a client
 * `user` or `system`. A user is not named, because an anonymized session
 * keeps the field.
 */
export function requesterKey({
    type,
    clientId,
}: PresentationRequester): string {
    if (!clientId) return type;
    return `${type === "user" ? USER_VIA_CLIENT : type}:${clientId}`;
}

/** `requestedBy` of an event. */
export interface RequestedBy {
    type: string;
    /** For a user the client they used; null when no client is known. */
    clientId: string | null;
}

/**
 * Reads {@link requesterKey} back. Undefined for a session without it: one
 * an authorization of an issuance started, which has its own events.
 */
export function requesterOf(
    createdBy: string | null | undefined,
): RequestedBy | undefined {
    if (!createdBy) return undefined;
    const separator = createdBy.indexOf(":");
    if (separator < 0) return { type: createdBy, clientId: null };
    const type = createdBy.slice(0, separator);
    // Never written by the verifier: the subject must not leave the session.
    if (type === "user") return { type, clientId: null };
    return {
        type: type === USER_VIA_CLIENT ? "user" : type,
        clientId: createdBy.slice(separator + 1),
    };
}

/** The parts of a DCQL credential query the register describes. */
export interface EvidenceCredentialQuery extends CredentialQueryAuthorities {
    format: string;
    meta?: { vct_values?: string[]; doctype_value?: string };
    claims?: readonly { path: readonly (string | number | null)[] }[];
}

/** The parts of a presentation configuration the register describes. */
export interface EvidenceConfig {
    id: string;
    dcql_query: { credentials: readonly EvidenceCredentialQuery[] };
    statusCheckMode?: string | null;
    allowUntrustedIssuers?: boolean | null;
}

/** An entry of `requestedClaims`, one per credential query. */
export interface RequestedClaims {
    id: string;
    format: string;
    /** `vct_values` or the `doctype_value` of the query. */
    types: string[];
    /** Dotted claim paths, `*` for any array element; null without `claims`. */
    claims: string[] | null;
}

/**
 * How much of a request an event lists, in bytes of its JSON. A DCQL query
 * has no size limit, and every presentation repeats it in the register.
 */
export const REQUESTED_CLAIMS_BYTES = 16 * 1024;

/** JSON around the values of one entry: member names, brackets, commas. */
const ENTRY_BYTES = 50;

/**
 * Which credentials and claims the queries ask for, in their order, as far
 * as {@link REQUESTED_CLAIMS_BYTES} reach. The list ends with the first
 * text that no longer fits: a shortened path would name another claim. The
 * `values` a claim must have are left out: they are claim values.
 */
export function describeRequestedClaims(
    queries: readonly EvidenceCredentialQuery[],
): { requestedClaims: RequestedClaims[]; requestedClaimsTruncated?: true } {
    const requestedClaims: RequestedClaims[] = [];
    const truncated = {
        requestedClaims,
        requestedClaimsTruncated: true,
    } as const;
    let left = REQUESTED_CLAIMS_BYTES;
    /** Takes a text from the budget, or tells that it does not fit. */
    const fits = (text: string, extra = 0): boolean => {
        // The length first, so that nothing large is serialized.
        if (text.length > left) return false;
        // The comma after it included, so that an empty text costs too.
        const bytes = Buffer.byteLength(JSON.stringify(text)) + 1 + extra;
        if (bytes > left) return false;
        left -= bytes;
        return true;
    };

    for (const { id, format, meta, claims } of queries) {
        if (!fits(id, ENTRY_BYTES) || !fits(format)) return truncated;
        const entry: RequestedClaims = {
            id,
            format,
            types: [],
            claims: claims ? [] : null,
        };
        requestedClaims.push(entry);
        for (const type of queriedTypes(meta)) {
            if (!fits(type)) return truncated;
            entry.types.push(type);
        }
        for (const { path } of claims ?? []) {
            const claim = dottedPath(path, left);
            if (claim === undefined || !fits(claim)) return truncated;
            entry.claims?.push(claim);
        }
    }
    return { requestedClaims };
}

function queriedTypes(meta: EvidenceCredentialQuery["meta"]): string[] {
    if (meta?.vct_values) return meta.vct_values;
    return meta?.doctype_value ? [meta.doctype_value] : [];
}

/** The path with dots, or undefined if it is longer than `maxLength`. */
function dottedPath(
    path: readonly (string | number | null)[],
    maxLength: number,
): string | undefined {
    let length = 0;
    for (const segment of path) {
        length += String(segment ?? "*").length + 1;
        if (length > maxLength) return undefined;
    }
    return path.map((segment) => segment ?? "*").join(".");
}

/**
 * `checks` of an accepted presentation. The configuration can switch off the
 * trust and the status check, which then must not count as passed.
 */
export function presentationChecks(
    config: Pick<EvidenceConfig, "statusCheckMode" | "allowUntrustedIssuers">,
    queries: readonly EvidenceCredentialQuery[],
) {
    const status: Record<string, string> = {
        best_effort: "best_effort",
        disabled: "not_checked",
    };
    return {
        signature: "passed",
        trust:
            config.allowUntrustedIssuers === true &&
            missingTrustedAuthorities(queries, false)
                ? "not_checked"
                : "passed",
        status: status[config.statusCheckMode ?? ""] ?? "passed",
        keyBinding: "passed",
        nonce: "passed",
    };
}

/** Members of a stored configuration that are no part of its content. */
const NO_CONTENT: ReadonlySet<string> = new Set([
    "createdAt",
    "updatedAt",
    "tenant",
    "tenantId",
    "webhookEndpoint",
]);

/** The content of a presentation configuration, for its digest. */
export function configurationContent(config: object): Record<string, unknown> {
    return Object.fromEntries(
        Object.entries(config).filter(
            ([key, value]) =>
                !NO_CONTENT.has(key) && value !== null && value !== undefined,
        ),
    );
}

/**
 * Error codes a wallet may send in an authorization error response: OAuth 2.0
 * (RFC 6749, section 4.1.2.1) and OpenID4VP 1.0 (section 8.5).
 */
const REGISTERED_WALLET_ERRORS: ReadonlySet<string> = new Set([
    "invalid_request",
    "unauthorized_client",
    "access_denied",
    "unsupported_response_type",
    "invalid_scope",
    "server_error",
    "temporarily_unavailable",
    "invalid_client",
    "vp_formats_not_supported",
    "invalid_request_uri_method",
    "invalid_transaction_data",
    "wallet_unavailable",
]);

/** Stands for a wallet error the specifications do not define. */
const UNREGISTERED_WALLET_ERROR = "wallet_other";

/**
 * The code of a wallet error for places a wallet must not fill with text of
 * its own, such as metrics and the event register.
 */
export function walletErrorCode(code: string | undefined): string {
    return code && REGISTERED_WALLET_ERRORS.has(code)
        ? code
        : UNREGISTERED_WALLET_ERROR;
}

const VERIFIER_ERRORS: Record<VerificationFailureType, true> = {
    signature_invalid: true,
    no_trust_chain_to_root: true,
    trust_chain_not_trusted: true,
    trust_list_unavailable: true,
    certificate_expired: true,
    certificate_revoked: true,
    x5c_missing: true,
    credential_revoked: true,
    credential_suspended: true,
    verification_error: true,
};

/** `error` of a refused presentation: a code of a fixed list. */
export function rejectionCode(
    source: "wallet" | "verifier",
    code?: string,
): string {
    if (source === "wallet") return walletErrorCode(code);
    return code &&
        (Object.hasOwn(VERIFIER_ERRORS, code) ||
            code === CLAIM_VALUE_MISMATCH ||
            code === CREDENTIAL_TYPE_MISMATCH)
        ? code
        : "verification_error";
}
