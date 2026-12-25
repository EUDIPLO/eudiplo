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
import {
    type AuditLogRequestMeta,
    AuditLogService,
} from "../audit-log/audit-log.service.js";
import {
    AuditMeta,
    resolveAuditActor,
} from "../audit-log/audit-log-context.util.js";
import { Role } from "../auth/roles/role.enum.js";
import { Secured } from "../auth/secure.decorator.js";
import { SessionStorageConfig } from "../auth/tenant/entities/session-storage-config.js";
import { Token, TokenPayload } from "../auth/token.decorator.js";
import { UpdateSessionConfigDto } from "./dto/update-session-config.dto.js";
import {
    type SessionConfigChange,
    SessionConfigService,
} from "./session-config.service.js";

const NEEDS_TENANT_ADMIN =
    "Without `tenant:admin`: the request changes `keepIssuanceRecords`, or (code RETENTION_SHORTENED, with the `settings` concerned) it removes data sooner than the settings in effect do";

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
            "Updates the session storage configuration for the current tenant. The settings apply to the sessions of both sides, so a change by which data is removed sooner needs `tenant:admin`: a shorter `ttlSeconds`, `evidenceRetentionSeconds` or `logRetentionSeconds` than the one in effect (a value removed with `null` counts with the default that replaces it), or `cleanupMode` `full` instead of `anonymize`. Changing `keepIssuanceRecords` needs `tenant:admin` as well, since it decides whether issuance records can be deleted. Longer periods and `anonymize` stay with `issuance:manage` and `presentation:manage`.",
    })
    @ApiResponse({ status: 403, description: NEEDS_TENANT_ADMIN })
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
        const change = await this.sessionConfigService.applyChange(
            tenantId,
            config,
            (judged) => this.assertMayChange(token, judged),
        );
        await this.recordChange(
            "session_config_updated",
            token,
            change.before,
            change.after,
            requestMeta,
            config,
        );
        return change.after!;
    }

    /**
     * Reset the session storage configuration to defaults.
     */
    @Delete()
    @ApiOperation({
        summary: "Reset session storage configuration",
        description:
            "Resets the session storage configuration to use global defaults. Needs `tenant:admin` while `keepIssuanceRecords` is stored, or when a default removes data sooner than the stored setting it replaces.",
    })
    @ApiResponse({ status: 403, description: NEEDS_TENANT_ADMIN })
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
        const change = await this.sessionConfigService.applyChange(
            tenantId,
            null,
            (judged) => this.assertMayChange(token, judged),
        );
        await this.recordChange(
            "session_config_reset",
            token,
            change.before,
            null,
            requestMeta,
        );
    }

    /**
     * The settings apply to every session of the tenant. Whether issuance
     * records are kept, and a change that removes sessions, evidence or
     * logs sooner, are the tenant administrator's decision: a manage role
     * of one side would otherwise delete data of the other side that it can
     * neither read nor delete.
     */
    private assertMayChange(
        token: TokenPayload,
        change: SessionConfigChange,
    ): void {
        if (token.roles?.includes(Role.TenantAdmin)) return;
        if (
            change.before?.keepIssuanceRecords !==
            change.after?.keepIssuanceRecords
        )
            throw new ForbiddenException(
                "Changing keepIssuanceRecords requires the tenant:admin role",
            );
        if (change.removesSooner.length > 0)
            throw new ForbiddenException({
                code: "RETENTION_SHORTENED",
                message: `Removing data sooner (${change.removesSooner.join(", ")}) requires the tenant:admin role: the retention settings apply to the sessions of both sides`,
                settings: change.removesSooner,
            });
    }

    /**
     * With the settings before and after: they decide what is deleted, and
     * when. The changed fields stay the fields the request sent, as for the
     * other objects of the management API.
     */
    private recordChange(
        actionType: "session_config_updated" | "session_config_reset",
        token: TokenPayload,
        before: SessionStorageConfig | null,
        after: SessionStorageConfig | null,
        requestMeta: AuditLogRequestMeta,
        sent?: UpdateSessionConfigDto,
    ): Promise<void> {
        // The change is done: a failed write must not answer it with 500.
        return this.auditLog.recordSafely({
            tenantId: token.entity!.id,
            actionType,
            actor: resolveAuditActor(token),
            changedFields: sent
                ? Object.keys(sent).sort((a, b) => a.localeCompare(b))
                : undefined,
            before: { ...before },
            after: { ...after },
            requestMeta,
        });
    }
}
