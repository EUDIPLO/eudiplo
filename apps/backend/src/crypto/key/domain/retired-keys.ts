import type { JWK } from "jose";
import { certificateChainValidityEnd } from "./certificate-validity.js";
import { toPublicJwk } from "./public-jwk.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How long a retired key stays published when the end of its certificate
 * chain cannot be read: the grace period earlier releases kept the previous
 * key for.
 */
const UNKNOWN_EXPIRY_MS = 30 * DAY_MS;

/**
 * A signing key that no longer signs, kept so that what it signed still
 * verifies: its public key stays in the JWKS (OpenID Federation verifiers
 * look keys up by `kid`) and its certificate in trust lists, until its
 * certificate chain expires. Only public material.
 */
export interface RetiredSigningKey {
    /** Public members only. */
    publicJwk: JWK;
    /** The certificate chain the key signed with, PEM, leaf first. */
    certificate: string;
    /** ISO 8601. */
    retiredAt: string;
    /** End of the certificate chain's validity, ISO 8601. */
    expiresAt: string;
}

/** What {@link retiredKeysOf} reads from a key chain. */
export interface RetiredKeysSource {
    retiredKeys?: RetiredSigningKey[] | null;
    /** Single slot of releases before 11.0, still written on rotation. */
    previousJwk?: JWK | null;
    previousCertificate?: string | null;
    previousKeyExpiry?: Date | null;
    lastRotatedAt?: Date | null;
    rootCertificate?: string | null;
}

/** Splits a PEM chain into its certificates, leaf first. */
export function pemCertificates(pemChain: string | null | undefined): string[] {
    return (
        (pemChain ?? "").match(
            /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g,
        ) ?? []
    );
}

function chainEnd(
    certificate: string,
    rootCertificate: string | null | undefined,
): Date | undefined {
    try {
        return certificateChainValidityEnd([
            ...pemCertificates(certificate),
            rootCertificate,
        ]);
    } catch {
        return undefined;
    }
}

/**
 * The entry for a key that is retired at `retiredAt`, with the public members
 * of `jwk` only. It expires with its certificate chain (including the root
 * CA certificate), or 30 days after retirement when the chain cannot be read.
 */
export function retireSigningKey(
    jwk: JWK,
    certificate: string,
    rootCertificate: string | null | undefined,
    retiredAt: Date,
): RetiredSigningKey {
    const end =
        chainEnd(certificate, rootCertificate) ??
        new Date(retiredAt.getTime() + UNKNOWN_EXPIRY_MS);
    return {
        publicJwk: toPublicJwk(jwk),
        certificate: certificate ?? "",
        retiredAt: retiredAt.toISOString(),
        expiresAt: end.toISOString(),
    };
}

function sameKey(a: JWK, b: JWK): boolean {
    return (
        a.kty === b.kty &&
        a.crv === b.crv &&
        a.x === b.x &&
        a.y === b.y &&
        a.n === b.n &&
        a.e === b.e
    );
}

/**
 * The retired keys of a key chain that have not expired at `now`, oldest
 * first. The previous key of the single slot that releases before 11.0 kept,
 * and rotation still writes, is folded in unless the list already holds it.
 */
export function retiredKeysOf(
    keyChain: RetiredKeysSource,
    now: Date = new Date(),
): RetiredSigningKey[] {
    const keys = [...(keyChain.retiredKeys ?? [])];
    if (
        keyChain.previousJwk &&
        !keys.some((key) => sameKey(key.publicJwk, keyChain.previousJwk!))
    ) {
        const retiredAt = keyChain.lastRotatedAt ?? now;
        const legacy = retireSigningKey(
            keyChain.previousJwk,
            keyChain.previousCertificate ?? "",
            keyChain.rootCertificate,
            retiredAt,
        );
        // Without a readable chain, the expiry the slot was stored with.
        if (
            !chainEnd(
                keyChain.previousCertificate ?? "",
                keyChain.rootCertificate,
            ) &&
            keyChain.previousKeyExpiry
        ) {
            legacy.expiresAt = keyChain.previousKeyExpiry.toISOString();
        }
        keys.unshift(legacy);
    }
    return keys.filter((key) => new Date(key.expiresAt) > now);
}

/**
 * The retired keys after the active key is retired at `now`: the keys that
 * have not expired, and the active key.
 */
export function retiredKeysAfterRetiring(
    keyChain: RetiredKeysSource & {
        activeJwk: JWK;
        activeCertificate: string;
    },
    now: Date,
): RetiredSigningKey[] {
    return [
        ...retiredKeysOf(keyChain, now).filter(
            (key) => !sameKey(key.publicJwk, keyChain.activeJwk),
        ),
        retireSigningKey(
            keyChain.activeJwk,
            keyChain.activeCertificate,
            keyChain.rootCertificate,
            now,
        ),
    ];
}

/**
 * True when the stored list differs from {@link retiredKeysOf}: an entry
 * expired, or the previous key of the single slot is not in it yet.
 */
export function retiredKeysNeedUpdate(
    keyChain: RetiredKeysSource,
    now: Date = new Date(),
): boolean {
    const current = retiredKeysOf(keyChain, now);
    const stored = keyChain.retiredKeys ?? [];
    return (
        current.length !== stored.length ||
        current.some((key, index) => key !== stored[index])
    );
}

/**
 * The retired keys without the one that has `kid`, for a key that must no
 * longer be trusted, for example after a suspected leak.
 * @returns undefined when no unexpired retired key has that `kid`
 */
export function retiredKeysWithout(
    keyChain: RetiredKeysSource,
    kid: string,
    now: Date = new Date(),
): RetiredSigningKey[] | undefined {
    const keys = retiredKeysOf(keyChain, now);
    const remaining = keys.filter((key) => key.publicJwk.kid !== kid);
    return remaining.length === keys.length ? undefined : remaining;
}
