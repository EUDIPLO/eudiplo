import type { z } from "zod";
import { documentAs } from "../../../../shared/common/zod/standard-schema-openapi.js";
import { UpdateAttributeProviderSchema } from "../schemas/attribute-provider.schema.js";

/** Body of `PATCH /api/issuer/attribute-providers/{id}`. */
export const UpdateAttributeProviderDto = documentAs(
    UpdateAttributeProviderSchema,
    "UpdateAttributeProviderDto",
);
export type UpdateAttributeProviderDto = z.infer<
    typeof UpdateAttributeProviderSchema
>;
