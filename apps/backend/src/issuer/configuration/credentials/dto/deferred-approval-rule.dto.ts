import { createZodDto } from "nestjs-zod";
import { DeferredApprovalRuleSchema } from "../schemas/credential-config.schema.js";

/**
 * Approval of every credential of a configuration before it is issued
 * (deferred issuance with approval, issue #1748).
 */
export class DeferredApprovalRule extends createZodDto(
    DeferredApprovalRuleSchema,
) {}
