import { createZodDto } from "nestjs-zod";
import {
    CreateIssuancePolicySchema,
    UpdateIssuancePolicySchema,
} from "../schemas/issuance-policy.schema.js";

export class CreateIssuancePolicyDto extends createZodDto(
    CreateIssuancePolicySchema,
) {}

export class UpdateIssuancePolicyDto extends createZodDto(
    UpdateIssuancePolicySchema,
) {}
