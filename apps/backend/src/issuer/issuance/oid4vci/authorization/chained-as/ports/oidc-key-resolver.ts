import type { JWTVerifyGetKey } from "jose";

export const OIDC_KEY_RESOLVER = Symbol("OIDC_KEY_RESOLVER");

export interface OidcKeyResolver {
    /**
     * Finds the key of a JWT among the keys the upstream provider publishes at
     * `jwksUri`. Asks the provider again for a `kid` it does not know yet, so
     * that a rotated key is found.
     */
    keysAt(jwksUri: string): JWTVerifyGetKey;
}
