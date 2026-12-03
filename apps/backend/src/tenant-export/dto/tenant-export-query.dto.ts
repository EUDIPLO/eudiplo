import { TENANT_EXPORT_VARIANTS } from "@eudiplo/config-format/tenant-export.js";
import { ApiPropertyOptional } from "@nestjs/swagger";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";

const TenantExportQuerySchema = z
    .object({
        variant: z.enum(TENANT_EXPORT_VARIANTS).optional(),
    })
    .strict();

/** Query of `GET /api/export`. */
export class TenantExportQueryDto extends createZodDto(
    TenantExportQuerySchema,
) {
    @ApiPropertyOptional({
        enum: TENANT_EXPORT_VARIANTS,
        enumName: "TenantExportVariant",
        description:
            "`full`: every part (see the tenant export format reference); needs `tenant:admin` and is refused to a client limited to some issuance or presentation configurations. `audit`: legal holds, the event register and the audit log; `audit:read` is enough. Default: `full` with `tenant:admin`, else `audit`.",
    })
    declare variant?: (typeof TENANT_EXPORT_VARIANTS)[number];
}
