import { hkdfSync, randomBytes } from "node:crypto";

/**
 * The key of a client's pairwise subjects. Each client has its own, so
 * replacing it gives only that client's users a new `sub`, and it does not
 * depend on `MASTER_SECRET`. It is stored encrypted and never leaves the
 * server: whoever holds it can compute the `sub` of a person whose claims
 * they know.
 */
export interface OidcSubjectKey {
    /** 32 random bytes, base64url. */
    value: string;
    createdAt: Date;
}

/** Bytes of a subject key. */
const SUBJECT_KEY_BYTES = 32;

/** A new random subject key. */
export function newSubjectKey(now: Date): OidcSubjectKey {
    return {
        value: randomBytes(SUBJECT_KEY_BYTES).toString("base64url"),
        createdAt: now,
    };
}

/**
 * The key every client used before it had its own: derived from
 * `MASTER_SECRET`. Clients that had a subject then keep it, so their users
 * keep their `sub`.
 */
export function legacySubjectKey(
    masterSecret: string,
    now: Date,
): OidcSubjectKey {
    const key = hkdfSync(
        "sha256",
        masterSecret,
        "",
        "eudiplo-oidc-pairwise-subject",
        SUBJECT_KEY_BYTES,
    );
    return { value: Buffer.from(key).toString("base64url"), createdAt: now };
}

/** The HMAC key of a subject key. */
export function subjectKeyBytes(key: OidcSubjectKey): Uint8Array {
    return new Uint8Array(Buffer.from(key.value, "base64url"));
}
