import {
    defineEditorSchema,
    defineEditorSchemaBundle,
} from "../../../../shared/common/zod/editor-schema.js";
import { SecretConfigSchema } from "./tenant-secret.schema.js";

export const secretEditorSchemaBundle = defineEditorSchemaBundle({
    domain: "secret",
    schemas: [
        defineEditorSchema({
            name: "SecretConfigDto",
            schema: SecretConfigSchema,
        }),
    ],
});
