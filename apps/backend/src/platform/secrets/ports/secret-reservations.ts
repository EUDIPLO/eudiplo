import type { SecretReference } from "@eudiplo/config-format/config-values.js";
import type { SecretUse } from "../domain/secret-use.js";

/**
 * Secrets that one kind of resource keeps to itself inside a scope's own
 * namespace.
 *
 * Inside its own namespace a tenant may name any reference in any field, but
 * the roles of the tenant decide who writes which field: a client that may
 * only manage webhook endpoints must not get a secret that only a client
 * with `keys:export` may set, by naming its reference as a webhook's API
 * key. A reservation ties such a reference to the kind that names it.
 */
export interface SecretReservations {
    /**
     * The kind (`KmsConfig`) whose fields alone may name `reference` in the
     * scope of `use`, or undefined when no kind reserves it. May answer
     * undefined for a use in that kind's own fields without looking.
     */
    reservedFor(reference: SecretReference, use: SecretUse): string | undefined;
}
