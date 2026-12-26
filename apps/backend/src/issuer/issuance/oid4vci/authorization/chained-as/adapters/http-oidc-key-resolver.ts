import { createRemoteJWKSet, customFetch, type JWTVerifyGetKey } from "jose";
import type { OutboundUrlPolicyService } from "../../../../../../webhook/outbound-url-policy.service.js";
import { getAuthorizationServerJson } from "../../../adapters/authorization-server-http.js";
import type { OidcKeyResolver } from "../ports/oidc-key-resolver.js";

/** How long a fetched key set is used before it is fetched again. */
const MAX_AGE_MS = 10 * 60_000;
/** Minimum time after a fetch before an unknown `kid` causes another one. */
const COOLDOWN_MS = 30_000;
/** Key sets kept at a time; the one added first is dropped for a new one. */
const MAX_KEY_SETS = 100;

/**
 * Upstream key sets, fetched under the outbound URL policy with the time and
 * size limits of the discovery document.
 */
export class HttpOidcKeyResolver implements OidcKeyResolver {
    private readonly keySets = new Map<string, JWTVerifyGetKey>();

    constructor(private readonly outboundUrlPolicy: OutboundUrlPolicyService) {}

    keysAt(jwksUri: string): JWTVerifyGetKey {
        const known = this.keySets.get(jwksUri);
        if (known) return known;

        const keys = createRemoteJWKSet(new URL(jwksUri), {
            cacheMaxAge: MAX_AGE_MS,
            cooldownDuration: COOLDOWN_MS,
            [customFetch]: async (url) =>
                Response.json(
                    await getAuthorizationServerJson(
                        this.outboundUrlPolicy,
                        url,
                        {
                            accept: "application/json, application/jwk-set+json",
                        },
                    ),
                ),
        });
        if (this.keySets.size >= MAX_KEY_SETS) {
            const [oldest] = this.keySets.keys();
            this.keySets.delete(oldest);
        }
        this.keySets.set(jwksUri, keys);
        return keys;
    }
}
