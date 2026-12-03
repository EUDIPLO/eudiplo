import { isSelfSignedDer } from "../../../../crypto/key/domain/certificate-issuer.js";

/**
 * `typ` of signed Credential Issuer metadata (OpenID4VCI 1.0 Section 12.2.3).
 */
export const SIGNED_METADATA_TYP = "openidvci-issuer-metadata+jwt";

/** Lifetime (`exp` - `iat`) of signed metadata without `lifetimeSeconds`. */
export const SIGNED_METADATA_DEFAULT_LIFETIME_SECONDS = 86400;

/**
 * The JWT payload of signed metadata: every metadata parameter as a
 * top-level claim, `sub` the Credential Issuer Identifier, `iat` and `exp`
 * (OpenID4VCI 1.0 Section 12.2.3). The issuer attests its own metadata, so
 * `iss` is the identifier as well.
 */
export function signedMetadataPayload(
    metadata: { credential_issuer: string },
    now: Date,
    lifetimeSeconds = SIGNED_METADATA_DEFAULT_LIFETIME_SECONDS,
): Record<string, unknown> {
    const iat = Math.floor(now.getTime() / 1000);
    return {
        ...metadata,
        iss: metadata.credential_issuer,
        sub: metadata.credential_issuer,
        iat,
        exp: iat + lifetimeSeconds,
    };
}

/**
 * The `x5c` of signed metadata: the key chain's chain without a trailing
 * self-signed certificate, which is a trust anchor that HAIP 1.0 Section 4.1
 * keeps out of the header. The leaf always stays.
 */
export function signedMetadataX5c(chain: string[]): string[] {
    const last = chain.length - 1;
    return last > 0 && isSelfSignedDer(chain[last])
        ? chain.slice(0, last)
        : chain;
}
