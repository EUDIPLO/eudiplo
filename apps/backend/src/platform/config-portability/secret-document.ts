import { SECRET_VALUE_FIELD } from "@eudiplo/config-format/secret-fields.js";
import type { SecretReferences } from "../secrets/application/secret-references.js";
import {
    readDestinations,
    type TenantSecretSpec,
} from "../secrets/tenant-secrets/domain/tenant-secret.js";
import { secretFieldValue } from "./secret-field-reference.js";

/**
 * Stands for the stored value in the spec of a stored secret: the value
 * itself never leaves the secret. An export replaces it with a secret
 * reference to a variable and asks for that variable.
 */
export const STORED_SECRET_VALUE = "<stored>";

/**
 * A secret in the fields of its document, with every optional field
 * written out, so that two specs of the same secret compare equal.
 */
export function secretSpec(
    secret: TenantSecretSpec & { id: string },
): Record<string, unknown> {
    return {
        id: secret.id,
        description: secret.description ?? null,
        uses: sorted(secret.uses),
        destinations: secret.destinations ? sorted(secret.destinations) : null,
        allowAnyDestination: secret.allowAnyDestination === true,
        source:
            secret.source.type === "stored"
                ? { type: "stored", value: STORED_SECRET_VALUE }
                : secret.source,
    };
}

/** In the same order on every host, whatever its locale. */
const sorted = (values: readonly string[]) =>
    [...values].sort((a, b) => Number(a > b) - Number(a < b));

/**
 * The origins of a document's `destinations` as a secret stores them, or
 * null when it lists none. Entries that are no origins stay as written:
 * the plan reports them.
 */
function normalizedDestinations(destinations: unknown): unknown {
    if (!Array.isArray(destinations)) return null;
    const read = readDestinations(destinations);
    return "origins" in read ? sorted(read.origins) : destinations;
}

/**
 * The spec of a secret document as {@link secretSpec} writes a stored
 * secret: origins as the secret stores them, fields once, nothing left out.
 * `source` stays as the document has it.
 */
export function normalizedSecretSpec(
    spec: Record<string, any>,
): Record<string, unknown> {
    return {
        id: spec.id,
        description: spec.description ?? null,
        uses: Array.isArray(spec.uses) ? sorted([...new Set(spec.uses)]) : [],
        destinations: normalizedDestinations(spec.destinations),
        allowAnyDestination: spec.allowAnyDestination === true,
        source: spec.source,
    };
}

/**
 * The value a secret document gives for a stored secret: the text itself,
 * or, for a secret reference such as
 * `${env:EUDIPLO_ACME__SECRET_CRM_SOURCE_VALUE}`, its value read once for
 * the tenant. The secret stores the value, not the reference.
 *
 * @throws SecretFieldReferenceError naming the secret and the reference,
 * never a value, when the reference is refused or malformed, or its source
 * holds or gives no value
 */
export async function secretDocumentValue(
    secrets: SecretReferences,
    tenantId: string,
    id: string,
    value: string,
): Promise<string> {
    if (!secrets.isReference(value)) return value;
    return secretFieldValue(
        secrets,
        value,
        { scope: { type: "tenant", tenantId }, field: SECRET_VALUE_FIELD },
        `Secret '${id}'`,
    );
}
