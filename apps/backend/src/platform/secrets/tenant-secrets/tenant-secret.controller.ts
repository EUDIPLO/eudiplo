import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    Param,
    Post,
    Put,
} from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { AuditLogRequestMeta } from "../../../audit-log/audit-log.service.js";
import { AuditMeta } from "../../../audit-log/audit-log-context.util.js";
import { Role } from "../../../auth/roles/role.enum.js";
import { Secured } from "../../../auth/secure.decorator.js";
import { requireTenantContext } from "../../../auth/tenant-context.util.js";
import { Token, TokenPayload } from "../../../auth/token.decorator.js";
import type { TenantSecret } from "./domain/tenant-secret.js";
import {
    CreateSecretDto,
    SecretResponseDto,
    UpdateSecretDto,
} from "./dto/secret.dto.js";
import type { SecretResponse } from "./schemas/tenant-secret.schema.js";
import { TenantSecretService } from "./tenant-secret.service.js";

const REFUSED =
    "The request is invalid: an entry of `uses` is no field that takes a secret, a destination is no origin, the source is not one of the tenant's own, the tenant's KMS configuration names the source, or a stored field of the tenant names the source directly as a secret reference.";

/**
 * The response for a secret. Every field is named, so nothing else of the
 * stored secret can reach a response.
 */
function toResponse(secret: TenantSecret): SecretResponse {
    return {
        id: secret.id,
        description: secret.description ?? null,
        source: secret.source,
        uses: secret.uses,
        destinations: secret.destinations ?? null,
        allowAnyDestination: secret.allowAnyDestination === true,
        valueUpdatedAt: secret.valueUpdatedAt?.toISOString() ?? null,
        createdAt: secret.createdAt.toISOString(),
        updatedAt: secret.updatedAt.toISOString(),
    };
}

@ApiTags("Secrets")
@Secured([Role.Secrets])
@Controller("secrets")
export class TenantSecretController {
    constructor(private readonly service: TenantSecretService) {}

    @Get()
    @ApiOperation({
        summary: "List the secrets of the tenant",
        description:
            "Returns where each secret comes from, which fields may use it and which origins it may be sent to. A value is never returned. Requires the `secrets:manage` role.",
    })
    @ApiResponse({
        status: 200,
        standardSchema: SecretResponseDto,
        isArray: true,
    })
    async getAll(@Token() token: TokenPayload): Promise<SecretResponse[]> {
        const secrets = await this.service.getAll(requireTenantContext(token));
        return secrets.map(toResponse);
    }

    @Get(":id")
    @ApiOperation({
        summary: "Get a secret by ID",
        description:
            "Returns the secret without its value, with the resources of the tenant that name it (`usedBy`). Requires the `secrets:manage` role.",
    })
    @ApiResponse({ status: 200, standardSchema: SecretResponseDto })
    @ApiResponse({ status: 404, description: "Secret not found" })
    async getById(
        @Param("id") id: string,
        @Token() token: TokenPayload,
    ): Promise<SecretResponse> {
        const tenantId = requireTenantContext(token);
        return {
            ...toResponse(await this.service.getById(tenantId, id)),
            usedBy: await this.service.usedBy(tenantId, id),
        };
    }

    @Post()
    @ApiOperation({
        summary: "Create a secret",
        description:
            "Stores a value (`stored`, encrypted in the database) or names where it is read (`env`, `vault`). A source other than `stored` must be one of the tenant's own: a variable `EUDIPLO_<TENANT>__…` or a Vault secret below `<mount>/eudiplo/<tenant>/`. The response never contains the value. Requires the `secrets:manage` role.",
    })
    @ApiResponse({ status: 201, standardSchema: SecretResponseDto })
    @ApiResponse({ status: 400, description: REFUSED })
    @ApiResponse({
        status: 409,
        description:
            "The tenant already has a secret with this ID. Replace it with PUT.",
    })
    async create(
        @Body({ schema: CreateSecretDto }) dto: CreateSecretDto,
        @Token() token: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<SecretResponse> {
        return toResponse(
            await this.service.create(
                requireTenantContext(token),
                dto,
                token,
                requestMeta,
            ),
        );
    }

    @Put(":id")
    @ApiOperation({
        summary: "Replace a secret",
        description:
            "Replaces the secret; fields that are left out are removed. For a `stored` source, leaving out `source.value` keeps the stored value, unless the request adds a field to `uses` or lets the value go to another origin: then the value must be sent again (400). Requires the `secrets:manage` role, and for a secret that is the secret of a client the right to grant each of the client's roles (403 otherwise): whoever sets its value can sign in as the client.",
    })
    @ApiResponse({ status: 200, standardSchema: SecretResponseDto })
    @ApiResponse({ status: 400, description: REFUSED })
    @ApiResponse({
        status: 403,
        description:
            "The secret is the secret of a client with a role the caller may not grant",
    })
    @ApiResponse({ status: 404, description: "Secret not found" })
    @ApiResponse({
        status: 409,
        description:
            "Another request changed the secret at the same time. Read it again and repeat the change.",
    })
    async replace(
        @Param("id") id: string,
        @Body({ schema: UpdateSecretDto }) dto: UpdateSecretDto,
        @Token() token: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<SecretResponse> {
        return toResponse(
            await this.service.replace(
                requireTenantContext(token),
                id,
                dto,
                token,
                requestMeta,
            ),
        );
    }

    @Delete(":id")
    @ApiOperation({
        summary: "Delete a secret",
        description:
            "Removes the secret and its stored value. Refused with 409 while a resource of the tenant names the secret. Requires the `secrets:manage` role.",
    })
    @ApiResponse({ status: 204, description: "Secret deleted" })
    @ApiResponse({ status: 404, description: "Secret not found" })
    @ApiResponse({
        status: 409,
        description:
            "A webhook endpoint, attribute provider, authorization server or KMS provider of the tenant names the secret. The message lists them.",
    })
    @HttpCode(204)
    delete(
        @Param("id") id: string,
        @Token() token: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<void> {
        return this.service.delete(
            requireTenantContext(token),
            id,
            token,
            requestMeta,
        );
    }
}
