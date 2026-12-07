import {
    CONFIG_SINGLETON_IDS,
    resourceId,
} from "@eudiplo/config-format/config-format.js";
import { parseSecretReference } from "@eudiplo/config-format/config-values.js";
import { secretFieldValues } from "@eudiplo/config-format/secret-fields.js";
import {
    secretIdentity,
    secretSourceIdentity,
} from "../secrets/domain/secret-identity.js";
import type { StoredSecretField } from "../secrets/tenant-secrets/domain/secret-user.js";
import type { TenantSecret } from "../secrets/tenant-secrets/domain/tenant-secret.js";
import type {
    ConfigDocument,
    ConfigImportPlanItem,
} from "./config-resource.types.js";

/**
 * Whether the plan writes, creates or updates, the property of the resource
 * that holds a stored field: the field then has the content of the bundle's
 * document, which the plan judges, instead of what is stored. A document
 * that leaves the property out keeps the stored value, so it does not count.
 */
export function rewrittenByPlan(
    items: readonly ConfigImportPlanItem[],
    documents: readonly ConfigDocument[],
): (field: StoredSecretField) => boolean {
    const written = documents.filter((document) =>
        items.some(
            (item) =>
                item.kind === document.kind &&
                item.id === resourceId(document) &&
                (item.action === "create" || item.action === "update"),
        ),
    );
    return (field) =>
        written.some(
            (document) =>
                document.kind === field.kind &&
                // A tenant has one of a singleton kind, whatever its ID.
                (CONFIG_SINGLETON_IDS[field.kind] !== undefined ||
                    resourceId(document) === field.id) &&
                Object.hasOwn(document.spec ?? {}, field.property),
        );
}

/**
 * Which secret of the tenant reads each source after the plan, by the
 * identity of the source (`secretSourceIdentity`): the stored secrets, with
 * those whose documents the plan writes (also unchanged) as the documents
 * have them, without those the plan deletes. A secret document the plan
 * skips or blocks leaves the stored secret.
 */
export function secretSourcesAfter(
    stored: readonly TenantSecret[],
    documents: readonly ConfigDocument[],
    items: readonly ConfigImportPlanItem[],
): Map<string, string> {
    const actionOf = (id: string) =>
        items.find((item) => item.kind === "Secret" && item.id === id)?.action;
    const sources = new Map<string, unknown>(
        stored.map((secret) => [secret.id, secret.source]),
    );
    for (const document of documents) {
        if (document.kind !== "Secret") continue;
        const id = resourceId(document);
        const action = actionOf(id);
        if (
            action === "create" ||
            action === "update" ||
            action === "unchanged"
        )
            sources.set(id, (document.spec as { source?: unknown }).source);
    }
    for (const item of items)
        if (item.kind === "Secret" && item.action === "delete")
            sources.delete(item.id);
    const owners = new Map<string, string>();
    for (const [id, source] of [...sources].sort(([a], [b]) =>
        a.localeCompare(b),
    )) {
        const identity = secretSourceIdentity(source);
        if (identity !== undefined && !owners.has(identity))
            owners.set(identity, id);
    }
    return owners;
}

/** A secret field of a document that names a secret's source directly. */
export interface DirectSourceReference {
    /** JSON pointer of the field in the document. */
    path: string;
    /** The reference, as written. */
    reference: string;
    /** The ID of the secret that reads the source. */
    owner: string;
}

/**
 * The secret fields of a tenant's document that name, as a secret reference,
 * the source of one of `owners` ({@link secretSourcesAfter}).
 */
export function directSourceReferences(
    document: ConfigDocument,
    tenantId: string,
    owners: ReadonlyMap<string, string>,
): DirectSourceReference[] {
    return secretFieldValues(document.kind, document.spec, {
        type: "tenant",
        tenantId,
    }).flatMap((field) => {
        const parsed = parseSecretReference(field.value);
        if (!parsed?.ok) return [];
        const owner = owners.get(secretIdentity(parsed.reference));
        return owner === undefined
            ? []
            : [
                  {
                      path: `/spec/${field.at.join("/")}`,
                      reference: parsed.reference.reference,
                      owner,
                  },
              ];
    });
}
