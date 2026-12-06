import { z } from "zod";

/**
 * A secret ID: lowercase letters, digits, `_` and `-`. It has no `:`, which
 * separates the owner from the ID in a reference to an operator secret.
 */
export const SECRET_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/;

/**
 * A field that names a secret of the tenant by its ID instead of holding a
 * value.
 */
export const SecretRefSchema = z
    .object({
        secretRef: z
            .string()
            .regex(SECRET_ID_PATTERN)
            .describe(
                "ID of a secret of the tenant. Its `uses` must list this field, and its `destinations` the origin of the URL the value is sent to, unless the secret allows any destination.",
            ),
    })
    .strict()
    .describe(
        "Names a secret of the tenant (`/api/secrets`) instead of holding the value.",
    );

/**
 * The value of a field that takes a secret: the value itself (or a secret
 * reference, `${env:…}` or `${vault:…}`), or the secret of the tenant that
 * the field names.
 */
export const SecretFieldValueSchema = z.union([
    z.string().min(1),
    SecretRefSchema,
]);
