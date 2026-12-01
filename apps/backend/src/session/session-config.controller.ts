import {
    Body,
    Controller,
    Delete,
    ForbiddenException,
    Get,
    HttpCode,
    Put,
} from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { AuditLogRequestMeta } from "../audit-log/audit-log.service.js";
import { AuditLogService } from "../audit-log/audit-log.service.js";
import {
    AuditMeta,
    resolveAuditActor,
} from "../audit-log/audit-log-context.util.js";
import { Role } from "../auth/roles/role.enum.js";
import { Secured } from "../auth/secure.decorator.js";
import { SessionStorageConfig } from "../auth/tenant/entities/session-storage-config.js";
import { Token, TokenPayload } from "../auth/token.decorator.js";
import { UpdateSessionConfigDto } from "./dto/update-session-config.dto.js";
import { SessionConfigService } from "./session-config.service.js";

/**
 * Controller for managing session storage configuration.
 * Accessible by tenant members with appropriate permissions.
 */
@ApiTags("Session")
@Secured([Role.Issuances, Role.Presentations])
@Controller("session-config")
export class SessionConfigController {
    constructor(
        private readonly sessionConfigService: SessionConfigService,
        private readonly auditLog: AuditLogService,
    ) {}

    /**
     * Get the current session storage configuration for the authenticated tenant.
     */
    @Secured([Role.IssuanceRead, Role.PresentationRead])
    @Get()
    @ApiOperation({
        summary: "Get session storage configuration",
        description:
            "Returns the session storage configuration for the current tenant.",
    })
    @ApiResponse({
        status: 200,
        description: "The session storage configuration",
        type: SessionStorageConfig,
    })
    getConfig(
        @Token() token: TokenPayload,
    ): Promise<SessionStorageConfig | null> {
        return this.sessionConfigService.getConfig(token.entity!.id);
    }

    /**
     * Update the session storage configuration for the authenticated tenant.
     */
    @Put()
    @ApiOperation({
        summary: "Update session storage configuration",
        description:
            "Updates the session storage configuration for the current tenant. Changing `keepIssuanceRecords` needs `tenant:admin`, since it decides whether issuance records can be deleted. Every change is recorded in the audit log as `session_config_updated`.",
    })
    @ApiResponse({
        status: 403,
        description:
            "The request changes `keepIssuanceRecords` without `tenant:admin`",
    })
    @ApiResponse({
        status: 200,
        description: "The updated session storage configuration",
        type: SessionStorageConfig,
    })
    async updateConfig(
        @Token() token: TokenPayload,
        @Body() config: UpdateSessionConfigDto,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<SessionStorageConfig> {
        const tenantId = token.entity!.id;
        const before =
            (await this.sessionConfigService.getConfig(tenantId)) ?? {};
        if (
            config.keepIssuanceRecords !== undefined &&
            (config.keepIssuanceRecords ?? undefined) !==
                before.keepIssuanceRecords
        )
            this.requireTenantAdmin(token);
        const after = await this.sessionConfigService.updateConfig(
            tenantId,
            config,
        );
        await this.auditLog.record({
            tenantId,
            actionType: "session_config_updated",
            actor: resolveAuditActor(token),
            before: { ...before },
            after: { ...after },
            requestMeta,
        });
        return after;
    }

    /** Whether issuance records are kept is the tenant administrator's decision. */
    private requireTenantAdmin(token: TokenPayload): void {
        if (!token.roles?.includes(Role.TenantAdmin))
            throw new ForbiddenException(
                "Changing keepIssuanceRecords requires the tenant:admin role",
            );
    }

    /**
     * Reset the session storage configuration to defaults.
     */
    @Delete()
    @ApiOperation({
        summary: "Reset session storage configuration",
        description:
            "Resets the session storage configuration to use global defaults. Needs `tenant:admin` while `keepIssuanceRecords` is stored. Recorded in the audit log as `session_config_reset`.",
    })
    @ApiResponse({
        status: 403,
        description:
            "`keepIssuanceRecords` is stored and the caller lacks `tenant:admin`",
    })
    @ApiResponse({
        status: 204,
        description: "Configuration reset successfully",
    })
    @HttpCode(204)
    async resetConfig(
        @Token() token: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<void> {
        const tenantId = token.entity!.id;
        const before = await this.sessionConfigService.getConfig(tenantId);
        if (before?.keepIssuanceRecords !== undefined)
            this.requireTenantAdmin(token);
        await this.sessionConfigService.resetConfig(tenantId);
        await this.auditLog.record({
            tenantId,
            actionType: "session_config_reset",
            actor: resolveAuditActor(token),
            before: { ...before },
            requestMeta,
        });
    }
}
