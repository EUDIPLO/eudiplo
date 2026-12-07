import { TENANT_ID_PATTERN } from "@eudiplo/config-format/config-format.js";
import { z } from "zod";
import { allRoles } from "../../roles/role.enum.js";
import { SessionStorageConfigSchema } from "./session-storage-config.schema.js";
import { StatusListConfigSchema } from "./status-list-config.schema.js";
import { StatusListPublicationSchema } from "./status-list-publication.schema.js";

const RoleSchema = z.enum(
    allRoles as [(typeof allRoles)[number], ...(typeof allRoles)[number][]],
);

const NonBlankStringSchema = z.string().trim().min(1);

const TenantIdSchema = z
    .string()
    .trim()
    .regex(
        TENANT_ID_PATTERN,
        "Tenant ID must use lowercase letters, digits, '-' and '_', start with a letter or digit and have at most 63 characters.",
    );

export const CreateTenantSchema = z
    .strictObject({
        id: TenantIdSchema.describe(
            "Unique tenant identifier: lowercase letters, digits, `-` and `_`, starting with a letter or digit, at most 63 characters. It is also the name of the tenant's configuration folder.",
        ),
        name: NonBlankStringSchema.default("EUDIPLO").describe(
            "Display name of the tenant.",
        ),
        description: NonBlankStringSchema.optional().describe(
            "Optional tenant description.",
        ),
        roles: z
            .array(RoleSchema)
            .optional()
            .describe(
                "Roles of the tenant's admin client `<id>-admin`, which also gets clients:manage. They are all that client can grant, unless they include tenant:admin. Without roles, or with an empty list, no admin client is created.",
            ),
        sessionConfig: SessionStorageConfigSchema.optional().describe(
            "Optional tenant-specific session storage configuration.",
        ),
        statusListConfig: StatusListConfigSchema.optional().describe(
            "Optional tenant-specific status list defaults.",
        ),
    })
    .describe("Payload for creating a tenant.");

export const ImportTenantSchema = CreateTenantSchema.pick({
    name: true,
    description: true,
    sessionConfig: true,
    statusListConfig: true,
})
    .extend({
        statusListPublication: StatusListPublicationSchema.optional().describe(
            "Optional target the tenant's status list tokens are pushed to after every update.",
        ),
    })
    .describe("Payload used when importing tenant metadata from config files.");

const TenantConfigMetadataSchema = z
    .object({
        generation: z.number().int().min(1).optional(),
        ownership: z.enum(["unmanaged", "file-managed"]).optional(),
    })
    .strict();

export const TenantConfigFileSchema = z.union([
    z.strictObject({
        $schema: z.literal(
            "https://eudiplo.dev/schemas/v6/TenantConfigFile.schema.json",
        ),
        metadata: TenantConfigMetadataSchema,
        spec: ImportTenantSchema,
    }),
    ImportTenantSchema,
]);

export const UpdateTenantSchema = z
    .strictObject({
        name: NonBlankStringSchema.optional().describe(
            "Display name of the tenant.",
        ),
        description: NonBlankStringSchema.nullable()
            .optional()
            .describe(
                "Tenant description. Omit to keep the current value or set to null to remove it.",
            ),
        sessionConfig: SessionStorageConfigSchema.optional().describe(
            "Optional tenant-specific session storage configuration.",
        ),
        statusListConfig: StatusListConfigSchema.optional().describe(
            "Optional tenant-specific status list defaults.",
        ),
    })
    .describe("Payload for partially updating tenant metadata.");

/**
 * The spec of a Tenant document of a configuration bundle, which carries
 * the status list publication target too, as `info.json` does.
 */
export const TenantDocumentSpecSchema = UpdateTenantSchema.extend({
    statusListPublication: ImportTenantSchema.shape.statusListPublication,
});

export type CreateTenant = z.infer<typeof CreateTenantSchema>;
export type UpdateTenant = z.infer<typeof UpdateTenantSchema>;
