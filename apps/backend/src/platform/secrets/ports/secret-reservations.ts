import type { SecretReservations as SharedSecretReservations } from "@eudiplo/config-format/secret-policy.js";

/**
 * Secrets one kind keeps to itself; `reservedFor` is shared with the CLI.
 * `prepare` loads what `reservedFor` reads for a tenant, such as the tenant's
 * KMS configuration from the database, before every check for that tenant;
 * `reservedFor` stays synchronous for the shared policy.
 */
export interface SecretReservations extends SharedSecretReservations {
    prepare?(tenantId: string): Promise<void>;
}
