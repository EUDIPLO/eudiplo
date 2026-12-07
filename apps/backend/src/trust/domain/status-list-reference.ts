import type { StatusListReference } from "@owf/token-status-list";

/**
 * A `status` claim or `status_list` reference that draft-ietf-oauth-status-list
 * does not allow. It names no status the verifier could check, so it is
 * rejected whether the status check is strict or best effort.
 */
export class MalformedStatusReferenceError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "MalformedStatusReferenceError";
    }
}

/** RFC 3986 Section 3.1 scheme, then only characters a URI may contain. */
const ABSOLUTE_URI = /^[A-Za-z][A-Za-z0-9+.-]*:[\w.~:/?#[\]@!$&'()*+,;=%-]*$/;

/**
 * Whether `value` is a URI as RFC 3986 Section 3 defines it, not a relative
 * reference: it starts with a scheme, contains no whitespace or characters
 * outside the URI character set, and parses as a URL. A fragment is allowed.
 */
export function isAbsoluteUri(value: string): boolean {
    return ABSOLUTE_URI.test(value) && URL.canParse(value);
}

export function isJsonObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The `status_list` reference (uri and idx) of a `status` claim
 * (draft-ietf-oauth-status-list Section 6).
 *
 * The claim is an object with at least one status mechanism (Section 6.2);
 * one without `status_list` uses another mechanism and counts as no
 * reference. A `status_list` reference is an object with a `uri` that is a
 * URI and an `idx` that is a non-negative integer (Section 6.2).
 *
 * @param status The `status` claim, `undefined` when the token has none
 * @returns The reference, or `undefined` if the claim has no `status_list`
 * @throws MalformedStatusReferenceError if the claim or reference is malformed
 */
export function parseStatusListReference(
    status: unknown,
): StatusListReference | undefined {
    if (status === undefined) {
        return undefined;
    }
    if (!isJsonObject(status) || Object.keys(status).length === 0) {
        throw new MalformedStatusReferenceError(
            "The status claim is not a JSON object with a status mechanism",
        );
    }
    const entry = status.status_list;
    if (entry === undefined) {
        return undefined;
    }
    if (!isJsonObject(entry)) {
        throw new MalformedStatusReferenceError(
            "The status_list claim is not a JSON object",
        );
    }
    if (typeof entry.uri !== "string" || !isAbsoluteUri(entry.uri)) {
        throw new MalformedStatusReferenceError(
            "The status_list claim has no uri that is an absolute URI",
        );
    }
    if (
        typeof entry.idx !== "number" ||
        !Number.isSafeInteger(entry.idx) ||
        entry.idx < 0
    ) {
        throw new MalformedStatusReferenceError(
            "The status_list claim has no non-negative integer idx",
        );
    }
    return { uri: entry.uri, idx: entry.idx };
}

/**
 * The `identifier_list` reference of a `status` claim: the identifier list
 * mechanism of ISO/IEC 18013-5 second edition section 12.3.6, adopted for
 * wallet and key attestations by ETSI TS 119 472-1 EAA-6.2.10.1-02.3, -11
 * and -16 (as adapted by Implementing Regulation (EU) 2026/1731).
 */
export interface IdentifierListReference {
    /** The URI of the identifier list token. */
    uri: string;
    /** The identifier the attestation is listed under once revoked. */
    id: Uint8Array;
}

/**
 * Base64url (RFC 4648 Section 5), or base64 (Section 4), with or without
 * padding. Both alphabets decode to the same bytes, so neither is mistaken
 * for the other.
 */
const BASE64 = /^[A-Za-z0-9_+/-]+={0,2}$/;

/**
 * The `identifier_list` reference (uri and id) of a `status` claim.
 *
 * EAA-6.2.10.1-11.1 defines the reference in CBOR, `id` being a byte string.
 * A JSON `status` claim carries it as a base64url string, the way JOSE
 * encodes bytes (RFC 7515 Section 2) and the Token Status List its `lst`;
 * no specification fixes the JSON form, so padding and the base64 alphabet
 * are accepted too. The optional `certificate` is not read: the signer of the list is
 * checked against the attestation provider's trust list entry instead.
 *
 * @param status The `status` claim, `undefined` when the token has none
 * @returns The reference, or `undefined` if the claim has no
 * `identifier_list`
 * @throws MalformedStatusReferenceError if the claim or reference is malformed
 */
export function parseIdentifierListReference(
    status: unknown,
): IdentifierListReference | undefined {
    if (status === undefined) {
        return undefined;
    }
    if (!isJsonObject(status) || Object.keys(status).length === 0) {
        throw new MalformedStatusReferenceError(
            "The status claim is not a JSON object with a status mechanism",
        );
    }
    const entry = status.identifier_list;
    if (entry === undefined) {
        return undefined;
    }
    if (!isJsonObject(entry)) {
        throw new MalformedStatusReferenceError(
            "The identifier_list claim is not a JSON object",
        );
    }
    if (typeof entry.uri !== "string" || !isAbsoluteUri(entry.uri)) {
        throw new MalformedStatusReferenceError(
            "The identifier_list claim has no uri that is an absolute URI",
        );
    }
    let unpadded =
        typeof entry.id === "string" && BASE64.test(entry.id)
            ? entry.id
            : undefined;
    while (unpadded?.endsWith("=")) {
        unpadded = unpadded.slice(0, -1);
    }
    if (!unpadded || unpadded.length % 4 === 1) {
        throw new MalformedStatusReferenceError(
            "The identifier_list claim has no id that is a base64url string",
        );
    }
    // Node decodes both alphabets.
    return {
        uri: entry.uri,
        id: new Uint8Array(Buffer.from(unpadded, "base64url")),
    };
}
