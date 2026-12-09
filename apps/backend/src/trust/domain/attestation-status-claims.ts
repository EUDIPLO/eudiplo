import type { StatusListReference } from "@owf/token-status-list";
import {
    type IdentifierListReference,
    isJsonObject,
    MalformedStatusReferenceError,
    parseIdentifierListReference,
    parseStatusListReference,
} from "./status-list-reference.js";

/** A wallet attestation (WIA) or a key attestation (KA). */
export type AttestationKind = "wallet" | "key";

/**
 * The claim that carries the status of an attestation in TS3 (EUDI Wallet
 * Unit Attestations) 1.5 and later: `client_status` in a wallet instance
 * attestation (section 2.3.1), `key_storage_status` in a key attestation
 * (section 2.3.2). Each is an object with `status`, a status reference as
 * the top-level `status` claim of OpenID4VCI 1.0 Appendix D.1 and E, and
 * `exp`, the end of the period the wallet provider maintains that status.
 */
const TS3_STATUS_CLAIM = {
    wallet: "client_status",
    key: "key_storage_status",
} as const satisfies Record<AttestationKind, string>;

/**
 * The reference one status mechanism makes in an attestation's TS3 status
 * claim (`client_status.status` or `key_storage_status.status`).
 *
 * @returns The reference, or undefined when the claim is absent, has no
 * `status`, or its `status` names another mechanism
 * @throws MalformedStatusReferenceError if the claim is not a JSON object or
 * its `status` is malformed
 */
function parseTs3Reference<T>(
    payload: Record<string, unknown>,
    kind: AttestationKind,
    parse: (status: unknown) => T | undefined,
): T | undefined {
    const claim = TS3_STATUS_CLAIM[kind];
    const value = payload[claim];
    if (value === undefined) {
        return undefined;
    }
    if (!isJsonObject(value)) {
        throw new MalformedStatusReferenceError(
            `The ${claim} claim is not a JSON object`,
        );
    }
    try {
        return parse(value.status);
    } catch (error) {
        if (!(error instanceof MalformedStatusReferenceError)) throw error;
        throw new MalformedStatusReferenceError(
            `${claim}.status: ${error.message}`,
        );
    }
}

/**
 * The references one status mechanism makes in an attestation: that of its
 * TS3 claim first, then that of its top-level `status` claim, each once.
 */
function attestationReferences<T>(
    payload: Record<string, unknown>,
    kind: AttestationKind,
    parse: (status: unknown) => T | undefined,
    same: (a: T, b: T) => boolean,
    options: { skipMalformed?: boolean },
): T[] {
    const read = (parseClaim: () => T | undefined) => {
        try {
            return parseClaim();
        } catch (error) {
            if (
                options.skipMalformed &&
                error instanceof MalformedStatusReferenceError
            ) {
                return undefined;
            }
            throw error;
        }
    };
    const ts3 = read(() => parseTs3Reference(payload, kind, parse));
    const topLevel = read(() => parse(payload.status));
    const references: T[] = [];
    for (const reference of [ts3, topLevel]) {
        if (
            reference !== undefined &&
            !references.some((known) => same(known, reference))
        ) {
            references.push(reference);
        }
    }
    return references;
}

/**
 * The status list entries an attestation names, to be checked at issuance.
 *
 * An attestation in the TS3 1.5 format names its entry in `client_status`
 * (wallet attestation) or `key_storage_status` (key attestation); one in the
 * format of OpenID4VCI 1.0 Appendix D.1 and E, and TS3 1.4.1, in the
 * top-level `status` claim. When an attestation has both, both entries are
 * checked: the top-level claim is the status of the attestation token itself
 * (OpenID4VCI), the TS3 claim that of the wallet instance or of its key
 * storage, and either being revoked means the attestation must not be
 * accepted. The TS3 entry comes first: it is the one that stays meaningful
 * after the short-lived token has expired, so it is the one revocation
 * chaining follows. Two claims that name the same entry give it once.
 *
 * A claim that names only an identifier list gives no entry here, see
 * {@link attestationIdentifierListReferences}.
 *
 * @param payload The attestation's JWT payload
 * @param options.skipMalformed Leave out a malformed claim instead of
 * throwing, for a status check that is disabled
 * @throws MalformedStatusReferenceError if a claim is malformed and
 * `skipMalformed` is not set
 */
export function attestationStatusReferences(
    payload: Record<string, unknown>,
    kind: AttestationKind,
    options: { skipMalformed?: boolean } = {},
): StatusListReference[] {
    return attestationReferences(
        payload,
        kind,
        parseStatusListReference,
        (a, b) => a.uri === b.uri && a.idx === b.idx,
        options,
    );
}

/**
 * The identifier list entries an attestation names, to be checked at
 * issuance: the `identifier_list` references of the same claims as
 * {@link attestationStatusReferences}, in the same order. ETSI TS 119 472-1
 * EAA-6.2.10.1-14 lets a wallet provider revoke wallet and key attestations
 * with either mechanism, and EAA-6.2.10.1-16 requires PID and EAA providers
 * to check both. A claim that names both mechanisms gives an entry here and
 * one there, and both are checked. The TS3 entry is the one revocation
 * chaining follows, as for status lists.
 *
 * @param payload The attestation's JWT payload
 * @param options.skipMalformed Leave out a malformed claim instead of
 * throwing, for a status check that is disabled
 * @throws MalformedStatusReferenceError if a claim is malformed and
 * `skipMalformed` is not set
 */
export function attestationIdentifierListReferences(
    payload: Record<string, unknown>,
    kind: AttestationKind,
    options: { skipMalformed?: boolean } = {},
): IdentifierListReference[] {
    return attestationReferences(
        payload,
        kind,
        parseIdentifierListReference,
        (a, b) => a.uri === b.uri && Buffer.from(a.id).equals(b.id),
        options,
    );
}

/** 9999-12-31T23:59:59Z; a later NumericDate is not a usable date. */
const MAX_NUMERIC_DATE = 253_402_300_799;

/**
 * The end of the period in which the wallet provider maintains the status
 * of a TS3 1.5 attestation: `client_status.exp` or `key_storage_status.exp`,
 * a NumericDate (TS3 1.5 section 2.4.1). It is independent of the token's
 * own `exp`, and a PID must expire before it (section 2.4.3).
 *
 * @returns Epoch seconds, or undefined when the claim or its `exp` is absent
 * @throws MalformedStatusReferenceError if `exp` is present but not a
 * non-negative number
 */
export function attestationMaintenanceEnd(
    payload: Record<string, unknown>,
    kind: AttestationKind,
): number | undefined {
    const claim = TS3_STATUS_CLAIM[kind];
    const value = payload[claim];
    if (!isJsonObject(value) || value.exp === undefined) {
        return undefined;
    }
    if (
        typeof value.exp !== "number" ||
        !Number.isFinite(value.exp) ||
        value.exp < 0 ||
        value.exp > MAX_NUMERIC_DATE
    ) {
        throw new MalformedStatusReferenceError(
            `The ${claim}.exp claim is not a NumericDate`,
        );
    }
    return value.exp;
}
