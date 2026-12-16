import type { z } from "zod";
import { documentAs } from "../../../../shared/common/zod/standard-schema-openapi.js";
import { CreateAttributeProviderSchema } from "../schemas/attribute-provider.schema.js";

/** Body of `POST /api/issuer/attribute-providers`. */
export const CreateAttributeProviderDto = documentAs(
    CreateAttributeProviderSchema,
    "CreateAttributeProviderDto",
);
export type CreateAttributeProviderDto = z.infer<
    typeof CreateAttributeProviderSchema
>;
