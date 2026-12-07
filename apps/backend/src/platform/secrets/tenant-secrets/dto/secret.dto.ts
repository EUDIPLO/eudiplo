import { createZodDto } from "nestjs-zod";
import {
    CreateSecretSchema,
    SecretResponseSchema,
    UpdateSecretSchema,
} from "../schemas/tenant-secret.schema.js";

export class CreateSecretDto extends createZodDto(CreateSecretSchema) {}
export class UpdateSecretDto extends createZodDto(UpdateSecretSchema) {}
export class SecretResponseDto extends createZodDto(SecretResponseSchema) {}
