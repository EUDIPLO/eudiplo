import {
    defineEditorSchema,
    defineEditorSchemaBundle,
} from "../../../../shared/common/zod/editor-schema.js";
import {
    CreateIssuancePolicySchema,
    UpdateIssuancePolicySchema,
} from "./issuance-policy.schema.js";

export const issuancePolicyEditorSchemaBundle = defineEditorSchemaBundle({
    domain: "issuance-policy",
    schemas: [
        defineEditorSchema({
            name: "CreateIssuancePolicyDto",
            schema: CreateIssuancePolicySchema,
        }),
        defineEditorSchema({
            name: "UpdateIssuancePolicyDto",
            schema: UpdateIssuancePolicySchema,
        }),
    ],
});
