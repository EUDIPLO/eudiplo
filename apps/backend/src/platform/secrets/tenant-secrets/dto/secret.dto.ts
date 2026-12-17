import type { z } from "zod";
import { documentAs } from "../../../../shared/common/zod/standard-schema-openapi.js";
import { SecretRefSchema } from "../schemas/secret-ref.schema.js";
import {
    CreateSecretSchema,
    SecretResponseSchema,
    UpdateSecretSchema,
} from "../schemas/tenant-secret.schema.js";

/** Body of `POST /api/secrets`. */
export const CreateSecretDto = documentAs(
    CreateSecretSchema,
    "CreateSecretDto",
);
export type CreateSecretDto = z.infer<typeof CreateSecretSchema>;

/** Body of `PUT /api/secrets/{id}`. */
export const UpdateSecretDto = documentAs(
    UpdateSecretSchema,
    "UpdateSecretDto",
);
export type UpdateSecretDto = z.infer<typeof UpdateSecretSchema>;

/** A secret of the tenant as the API returns it. */
export const SecretResponseDto = documentAs(
    SecretResponseSchema,
    "SecretResponseDto",
);
export type SecretResponseDto = z.infer<typeof SecretResponseSchema>;

/**
 * A field that names a secret of the tenant; class-based response DTOs refer
 * to it with `schemaRef(SecretRefDto)`.
 */
export const SecretRefDto = documentAs(SecretRefSchema, "SecretRefDto");
export type SecretRefDto = z.infer<typeof SecretRefSchema>;
