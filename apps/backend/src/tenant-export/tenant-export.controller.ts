import { Readable } from "node:stream";
import {
    Controller,
    ForbiddenException,
    Get,
    Query,
    StreamableFile,
} from "@nestjs/common";
import {
    ApiForbiddenResponse,
    ApiOperation,
    ApiProduces,
    ApiResponse,
    ApiTags,
} from "@nestjs/swagger";
import type { AuditLogRequestMeta } from "../audit-log/audit-log.service.js";
import {
    AuditMeta,
    resolveAuditActor,
} from "../audit-log/audit-log-context.util.js";
import { isConfigAllowListLimited } from "../auth/client/domain/config-allow-list.js";
import { Role } from "../auth/roles/role.enum.js";
import { Secured } from "../auth/secure.decorator.js";
import { requireTenantContext } from "../auth/tenant-context.util.js";
import { Token, TokenPayload } from "../auth/token.decorator.js";
import { sessionConfigLimits } from "../session/session-scope.js";
import { TenantExportQueryDto } from "./dto/tenant-export-query.dto.js";
import {
    TenantExportRefusedError,
    TenantExportService,
} from "./tenant-export.service.js";

/** One archive with the tenant's data, for an exit, a hand-over or an audit. */
@ApiTags("Tenant export")
@Secured([Role.TenantAdmin, Role.AuditRead])
@Controller("export")
export class TenantExportController {
    constructor(private readonly exports: TenantExportService) {}

    @Get()
    @ApiOperation({
        summary: "Export the tenant's data as one archive",
        description:
            "Streams a ZIP archive with one file per part (configuration, sessions, session logs, evidence, deferred transactions, webhook events, legal holds, status lists and entries, bulk revocations, wallet units, certificates, credential configuration versions, trust list versions, the event register and the audit log) and `manifest.json`, which lists each part with its record count, size and SHA-256 digest, the instance version and the export time. Secrets are `${PLACEHOLDER}` references, as in the configuration bundle. Private keys, authorization and refresh codes, transaction codes, webhook API keys and the handles and nonces a wallet answers a request with are never included. Verify the archive offline with `eudiplo export verify <file>`. Every export is recorded in the audit log before the first byte is sent.",
    })
    @ApiProduces("application/zip")
    @ApiResponse({
        status: 200,
        description: "The ZIP archive",
        content: {
            "application/zip": { schema: { type: "string", format: "binary" } },
        },
    })
    @ApiForbiddenResponse({
        description:
            "The `full` variant was asked for without `tenant:admin`, or by a client limited to some issuance or presentation configurations.",
    })
    async export(
        @Token() token: TokenPayload,
        @Query() query: TenantExportQueryDto,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<StreamableFile> {
        const tenantId = requireTenantContext(token);
        const limits = sessionConfigLimits(token);
        try {
            const { archive } = await this.exports.start({
                tenantId,
                roles: token.roles,
                limitedToConfigurations:
                    isConfigAllowListLimited(limits.issuance) ||
                    isConfigAllowListLimited(limits.presentation),
                variant: query.variant,
                actor: resolveAuditActor(token),
                requestMeta,
            });
            const stamp = new Date().toISOString().replace(/[:.]/g, "-");
            return new StreamableFile(Readable.from(archive), {
                type: "application/zip",
                disposition: `attachment; filename="eudiplo-export-${tenantId}-${stamp}.zip"`,
            });
        } catch (error) {
            if (error instanceof TenantExportRefusedError)
                throw new ForbiddenException(error.message);
            throw error;
        }
    }
}
