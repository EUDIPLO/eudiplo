import { createZodDto } from "nestjs-zod";
import { ClaimSourcesSchema } from "../schemas/claim-sources.schema.js";

/**
 * Per-claim source rules of a credential configuration (issue #1882):
 * permitted sources in order, maximum age, what happens when no source
 * answers, and verification at an authentic source.
 */
export class ClaimSources extends createZodDto(ClaimSourcesSchema) {}
