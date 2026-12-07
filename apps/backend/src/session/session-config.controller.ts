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
import { Audited } from "../audit-log/audited.decorator.js";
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
    constructor(private readonly sessionConfigService: SessionConfigService) {}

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
    @Audited("session_config_updated", { bodyFields: true })
    @ApiOperation({
        summary: "Update session storage configuration",
        description:
            "Updates the session storage configuration for the current tenant. Changing `keepIssuanceRecords` needs `tenant:admin`, since it decides whether issuance records can be deleted.",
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
    ): Promise<SessionStorageConfig> {
        const tenantId = token.entity!.id;
        if (config.keepIssuanceRecords !== undefined) {
            const stored = await this.sessionConfigService.getConfig(tenantId);
            if (
                (config.keepIssuanceRecords ?? undefined) !==
                stored?.keepIssuanceRecords
            )
                this.requireTenantAdmin(token);
        }
        return this.sessionConfigService.updateConfig(tenantId, config);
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
    @Audited("session_config_reset")
    @ApiOperation({
        summary: "Reset session storage configuration",
        description:
            "Resets the session storage configuration to use global defaults. Needs `tenant:admin` while `keepIssuanceRecords` is stored.",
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
    async resetConfig(@Token() token: TokenPayload): Promise<void> {
        const tenantId = token.entity!.id;
        const stored = await this.sessionConfigService.getConfig(tenantId);
        if (stored?.keepIssuanceRecords !== undefined)
            this.requireTenantAdmin(token);
        await this.sessionConfigService.resetConfig(tenantId);
    }
}
