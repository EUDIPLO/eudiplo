import { createZodDto } from "nestjs-zod";
import { SubjectBindingSchema } from "../schemas/subject-binding.schema.js";

/**
 * Subject-binding rule of a credential configuration (issue #1747): claim
 * pairs of the presented PID and the source claims that must match before
 * issuance, with the action per outcome.
 */
export class SubjectBinding extends createZodDto(SubjectBindingSchema) {}
