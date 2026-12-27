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
    getChangedFields,
    resolveAuditActor,
} from "../audit-log/audit-log-context.util.js";
import { Role } from "../auth/roles/role.enum.js";
import { Secured } from "../auth/secure.decorator.js";
import { SessionStorageConfig } from "../auth/tenant/entities/session-storage-config.js";
import { Token, TokenPayload } from "../auth/token.decorator.js";
import { settingsNeedingTenantAdmin } from "./domain/session-retention.js";
import { UpdateSessionConfigDto } from "./dto/update-session-config.dto.js";
import {
    type SessionConfigChange,
    SessionConfigService,
} from "./session-config.service.js";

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
            "Updates the session storage configuration for the current tenant. The settings apply to the issuance and the presentation sessions of the tenant, so a change that loses data earlier needs `tenant:admin`: a shorter `ttlSeconds`, `evidenceRetentionSeconds` or `logRetentionSeconds`, or `cleanupMode` `full` instead of `anonymize`. The effective values are compared, so removing an override with `null` needs it when the global default is shorter. Changing `keepIssuanceRecords` needs `tenant:admin` as well, since it decides whether issuance records can be deleted. The audit log records the effective values before and after.",
    })
    @ApiResponse({
        status: 403,
        description:
            "The request shortens a retention period, switches `cleanupMode` to `full` or changes `keepIssuanceRecords` without `tenant:admin`; nothing is changed",
    })
    @ApiResponse({
        status: 200,
        description: "The updated session storage configuration",
        type: SessionStorageConfig,
    })
    async updateConfig(
        @Token() token: TokenPayload,
        @Body() config: UpdateSessionConfigDto,
        @AuditMeta() requestMeta?: AuditLogRequestMeta,
    ): Promise<SessionStorageConfig> {
        const change = await this.sessionConfigService.planUpdate(
            token.entity!.id,
            config,
        );
        await this.apply("session_config_updated", change, token, requestMeta);
        return change.next ?? {};
    }

    /**
     * Reset the session storage configuration to defaults.
     */
    @Delete()
    @ApiOperation({
        summary: "Reset session storage configuration",
        description:
            "Resets the session storage configuration to use global defaults. Needs `tenant:admin` while `keepIssuanceRecords` is stored, and when a global default loses data earlier than the stored settings: a shorter period, or `full` instead of `anonymize`. The audit log records the effective values before and after.",
    })
    @ApiResponse({
        status: 403,
        description:
            "`keepIssuanceRecords` is stored, or a global default is shorter or deletes sessions the stored settings anonymize, and the caller lacks `tenant:admin`; nothing is changed",
    })
    @ApiResponse({
        status: 204,
        description: "Configuration reset successfully",
    })
    @HttpCode(204)
    async resetConfig(
        @Token() token: TokenPayload,
        @AuditMeta() requestMeta?: AuditLogRequestMeta,
    ): Promise<void> {
        const change = await this.sessionConfigService.planReset(
            token.entity!.id,
        );
        await this.apply("session_config_reset", change, token, requestMeta);
    }

    /**
     * Stores the change if the caller may make it, and records it with the
     * effective values, which decide what the retention job deletes.
     */
    private async apply(
        actionType: "session_config_updated" | "session_config_reset",
        change: SessionConfigChange,
        token: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
    ): Promise<void> {
        const tenantId = token.entity!.id;
        const restricted = settingsNeedingTenantAdmin(change);
        if (restricted.length > 0 && !token.roles?.includes(Role.TenantAdmin))
            throw new ForbiddenException(
                `Shortening retention, switching cleanupMode to full or changing keepIssuanceRecords requires the tenant:admin role; this request does so for ${restricted.join(", ")}`,
            );
        await this.sessionConfigService.applyChange(tenantId, change);
        const before = { ...change.before };
        const after = { ...change.after };
        await this.auditLog.recordSafely({
            tenantId,
            actionType,
            actor: resolveAuditActor(token),
            // Also an override that is stored or removed with the value of
            // the default, and evidence that follows a new TTL.
            changedFields: [
                ...new Set([
                    ...getChangedFields(
                        { ...change.stored },
                        { ...change.next },
                    ),
                    ...getChangedFields(before, after),
                ]),
            ],
            before,
            after,
            requestMeta,
        });
    }
}
