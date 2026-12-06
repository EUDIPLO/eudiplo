import type { SecretReference } from "@eudiplo/config-format/config-values.js";

/**
 * Which secret of a tenant reads a source. A secret reference that reads
 * the source of one of the tenant's secrets is refused in every field: the
 * secret's `uses` and `destinations` decide where its value goes, and a
 * field cannot go around them by naming the source itself.
 *
 * Asked at the moment a reference is checked or read, so every replica sees
 * a secret as soon as it is stored.
 */
export interface SecretSourceOwners {
    /**
     * The ID of a secret of the tenant whose source names the same secret as
     * `reference` (`secretIdentity`: another Vault version counts), or
     * undefined when none does.
     */
    ownerOf(
        tenantId: string,
        reference: SecretReference,
    ): Promise<string | undefined>;
}
