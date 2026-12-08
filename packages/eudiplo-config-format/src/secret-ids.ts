/*
 * IDs no secret of a tenant may have. Shared by the backend, whose schema
 * refuses them on every write path, and by the validator of configuration
 * files, which the CLI runs offline, so both give the same reason.
 */

/**
 * The Web Client opens `/secrets/create` as the create form, so a secret
 * with that ID would have no page.
 */
export const RESERVED_SECRET_IDS: readonly string[] = ["create"];

/** Why `id` cannot be a secret's ID, or undefined when it is not reserved. */
export function reservedSecretIdMessage(id: unknown): string | undefined {
    return typeof id === "string" && RESERVED_SECRET_IDS.includes(id)
        ? `"${id}" is reserved and cannot be the ID of a secret: the Web Client opens /secrets/${id} as the create form`
        : undefined;
}

/** The longest ID of a secret. */
const MAX_SECRET_ID_LENGTH = 63;

/**
 * The ID of the secret an export of a tenant writes for the value of an
 * outbound field that holds the value itself, such as the API key of the
 * webhook endpoint `crm`: `webhookendpoint-crm-auth-config-value`. Lowercase
 * letters, digits, `_` and `-`, at most 63 characters, starting with a letter
 * or digit. When `taken` has the ID already, a number is added (`-2`, `-3`,
 * …) until it is free; the ID is not added to `taken`.
 */
export function exportedSecretId(
    kind: string,
    id: string,
    path: string,
    taken: ReadonlySet<string>,
): string {
    const base =
        `${kind}-${id}-${path}`
            .toLowerCase()
            .replace(/[^a-z0-9_]+/g, "-")
            .replace(/^[-_]+|-+$/g, "")
            .slice(0, MAX_SECRET_ID_LENGTH)
            .replace(/-+$/, "") || "secret";
    for (let number = 1; ; number++) {
        const suffix = number === 1 ? "" : `-${number}`;
        const candidate = `${base.slice(0, MAX_SECRET_ID_LENGTH - suffix.length).replace(/-+$/, "")}${suffix}`;
        if (!taken.has(candidate) && !RESERVED_SECRET_IDS.includes(candidate))
            return candidate;
    }
}
