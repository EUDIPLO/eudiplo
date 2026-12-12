import { createZodDto } from "nestjs-zod";
import { AuthenticSourceSchema } from "../schemas/authentic-source.schema.js";

/** An authentic source (ETSI TS 119 478) of the issuance configuration. */
export class AuthenticSourceDto extends createZodDto(AuthenticSourceSchema) {}
