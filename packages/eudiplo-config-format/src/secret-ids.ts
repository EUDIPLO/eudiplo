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
