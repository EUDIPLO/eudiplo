import type { SecretReference } from "@eudiplo/config-format/config-values.js";
import type {
    SecretSourceRules,
    SecretSourceType,
} from "@eudiplo/config-format/secret-policy.js";
import type { SecretValue } from "../domain/secret-value.js";

export type { SecretSourceType };

/**
 * Where secrets of one reference type (`${env:…}`, `${vault:…}`) are read:
 * the grant rules shared with the CLI ({@link SecretSourceRules}), which the
 * policy uses to decide which references a scope may name, and the read.
 */
export interface SecretSource extends SecretSourceRules {
    /**
     * The value, or undefined when the source answered that it has none,
     * also when it refuses this one reference (no permission for the path).
     *
     * @throws only when the source cannot be asked at all (unreachable, its
     * own credentials rejected). The resolver then serves a cached value for
     * a while and does not ask again for this reference during a cooldown.
     * It also stops waiting after its timeout, whether or not the read
     * honours `signal`.
     */
    read(
        reference: SecretReference,
        signal: AbortSignal,
    ): Promise<SecretValue | undefined>;
}
