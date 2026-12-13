import { createZodDto } from "nestjs-zod";
import { VctSchema } from "../schemas/type-metadata.schema.js";

/**
 * SD-JWT VC Type Metadata that EUDIPLO hosts for a credential configuration,
 * including the EUDI Wallet TS12 extensions for SCA attestations.
 */
export class VCT extends createZodDto(VctSchema) {}
