import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    Param,
    Patch,
    Post,
} from "@nestjs/common";
import {
    ApiBody,
    ApiExtraModels,
    ApiOperation,
    ApiResponse,
    ApiTags,
} from "@nestjs/swagger";
import type { AuditLogRequestMeta } from "../../audit-log/audit-log.service.js";
import { AuditMeta } from "../../audit-log/audit-log-context.util.js";
import { Role } from "../roles/role.enum.js";
import { Secured } from "../secure.decorator.js";
import { Token, TokenPayload } from "../token.decorator.js";
import { CreateTenantDto } from "./dto/create-tenant.dto.js";
import { ImportTenantDto } from "./dto/import-tenant.dto.js";
import {
    TenantCreateResponseDto,
    TenantResponseDto,
} from "./dto/tenant-response.dto.js";
import { UpdateTenantDto } from "./dto/update-tenant.dto.js";
import { TenantService } from "./tenant.service.js";

/**
 * Tenant management controller
 */
@ApiExtraModels(ImportTenantDto)
@ApiTags("Tenant")
// Tenant management is the operator's, who has no tenant.
@Secured([Role.Tenants], { tenant: "optional" })
@Controller("tenant")
export class TenantController {
    constructor(private readonly tenantService: TenantService) {}

    /**
     * Get all tenants
     * @returns
     */
    @ApiOperation({ summary: "Get all tenants" })
    @ApiResponse({ status: 200, type: [TenantResponseDto] })
    @Get()
    getTenants(): Promise<TenantResponseDto[]> {
        return this.tenantService.getAll();
    }

    /**
     * Initialize a tenant
     * @param data
     * @returns
     */
    @ApiOperation({ summary: "Initialize a tenant" })
    @ApiBody({ type: CreateTenantDto })
    @ApiResponse({ status: 201, type: TenantCreateResponseDto })
    @ApiResponse({
        status: 409,
        description:
            "The admin client ID `<id>-admin` is used by another tenant or the root client, or the ID maps to the same variable prefix (`EUDIPLO_<TENANT>__`) as a stored tenant, such as `acme_shop` next to `acme-shop`, or Keycloak still has users or clients whose tenant is this ID",
    })
    @ApiResponse({
        status: 502,
        description:
            "Keycloak could not be asked for users and clients of this ID; the tenant was not created",
    })
    @ApiResponse({
        status: 501,
        description:
            "With `OIDC_PROVIDER=generic`, `roles` are refused: the identity provider manages the clients",
    })
    @Post()
    initTenant(
        @Body() data: CreateTenantDto,
        @Token() token: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ) {
        return this.tenantService.createTenant(data, token, requestMeta);
    }

    /**
     * Get a tenant by ID
     * @param id The ID of the tenant
     * @returns The tenant
     */
    @ApiOperation({ summary: "Get a tenant by ID" })
    @ApiResponse({ status: 200, type: TenantResponseDto })
    @Get(":id")
    getTenant(@Param("id") id: string): Promise<TenantResponseDto> {
        return this.tenantService.getTenant(id);
    }

    /**
     * Update a tenant by ID
     * @param id The ID of the tenant
     * @param data The updated tenant data
     * @returns The updated tenant
     */
    @ApiOperation({ summary: "Update a tenant by ID" })
    @ApiBody({ type: UpdateTenantDto })
    @ApiResponse({ status: 200, type: TenantResponseDto })
    @Patch(":id")
    updateTenant(
        @Param("id") id: string,
        @Body() data: UpdateTenantDto,
        @Token() token: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ) {
        return this.tenantService.updateTenant(id, data, token, requestMeta);
    }

    /**
     * Deletes a tenant by ID
     * @param id The ID of the tenant to delete
     */
    @ApiOperation({
        summary: "Delete a tenant by ID",
        description:
            "Deletes the tenant with its data and, with Keycloak, its users and clients there. A user EUDIPLO did not create, or one with `tenants:manage` or roles of another Keycloak client, keeps the account and only loses the tenant. For an ID without a tenant, it removes the users and clients Keycloak still has for it.",
    })
    @ApiResponse({ status: 204, description: "Tenant deleted" })
    @ApiResponse({
        status: 409,
        description:
            "Another delete of this tenant is running, or was interrupted less than 10 minutes ago; or this delete took too long and another one took over",
    })
    @ApiResponse({
        status: 502,
        description:
            "Keycloak did not remove every user and client of the tenant. The tenant was not deleted, but some of its users and clients may be gone; send the request again. If the message names a user, first change in Keycloak what it says",
    })
    @Delete(":id")
    @HttpCode(204)
    deleteTenant(
        @Param("id") id: string,
        @Token() token: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ) {
        return this.tenantService.deleteTenant(id, token, requestMeta);
    }
}
