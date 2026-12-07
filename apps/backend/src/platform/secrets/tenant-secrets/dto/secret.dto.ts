import { createZodDto } from "nestjs-zod";
import { SecretRefSchema } from "../schemas/secret-ref.schema.js";
import {
    CreateSecretSchema,
    SecretResponseSchema,
    UpdateSecretSchema,
} from "../schemas/tenant-secret.schema.js";

export class CreateSecretDto extends createZodDto(CreateSecretSchema) {}
export class UpdateSecretDto extends createZodDto(UpdateSecretSchema) {}
export class SecretResponseDto extends createZodDto(SecretResponseSchema) {}
/** A field that names a secret of the tenant, in responses built from classes. */
export class SecretRefDto extends createZodDto(SecretRefSchema) {}
