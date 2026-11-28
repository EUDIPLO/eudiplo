import type { ReferencedKeyChain } from "../domain/key-chain-reference.js";

/** A signing key chain, and whether it is its tenant's default for its usage type. */
export interface SigningKeyChain extends ReferencedKeyChain {
    /**
     * True when configurations that name no key chain sign with this one: it
     * is the key chain the tenant's lookup by usage type returns.
     */
    isTenantDefault: boolean;
}

/**
 * Gives the longest lifetime of what a key chain signs for one kind of
 * configuration, such as the `lifeTime` of credential configurations.
 * Implemented by the feature that owns the configuration, which registers it
 * with `KeyChainSignedLifetimes`, so the key module does not depend on it.
 */
export interface SignedLifetimeSource {
    /**
     * Longest lifetime in seconds of what the key chain signs for
     * configurations of its tenant, or undefined when none configures one.
     */
    longestLifetimeSeconds(
        keyChain: SigningKeyChain,
    ): Promise<number | undefined>;
}
