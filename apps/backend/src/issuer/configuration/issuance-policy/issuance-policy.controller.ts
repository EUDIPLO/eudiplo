import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    Param,
    ParseIntPipe,
    Patch,
    Post,
} from "@nestjs/common";
import { ApiBody, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { AuditLogRequestMeta } from "../../../audit-log/audit-log.service.js";
import { AuditMeta } from "../../../audit-log/audit-log-context.util.js";
import { Role } from "../../../auth/roles/role.enum.js";
import { Secured } from "../../../auth/secure.decorator.js";
import { Token, TokenPayload } from "../../../auth/token.decorator.js";
import {
    CreateIssuancePolicyDto,
    UpdateIssuancePolicyDto,
} from "./dto/issuance-policy.dto.js";
import {
    IssuancePolicyResponseDto,
    IssuancePolicyVersionResponseDto,
} from "./dto/issuance-policy-response.dto.js";
import { IssuancePolicyService } from "./issuance-policy.service.js";

/**
 * Issuance policies: an OID and declarative rules that the credential
 * configurations referencing a policy must meet. NotFoundError and
 * ConflictError subclasses become 404 and 409 in `AllExceptionsFilter`.
 */
@ApiTags("Issuer")
@Secured([Role.Issuances])
@Controller("issuer/policies")
export class IssuancePolicyController {
    constructor(private readonly service: IssuancePolicyService) {}

    @Secured([Role.IssuanceRead])
    @Get()
    @ApiOperation({ summary: "List the tenant's issuance policies" })
    @ApiResponse({ status: 200, type: [IssuancePolicyResponseDto] })
    getAll(@Token() user: TokenPayload) {
        return this.service.getAll(user.entity!.id);
    }

    @Secured([Role.IssuanceRead])
    @Get(":id")
    @ApiOperation({ summary: "Get the current version of an issuance policy" })
    @ApiResponse({ status: 200, type: IssuancePolicyResponseDto })
    @ApiResponse({ status: 404, description: "Issuance policy not found" })
    getById(@Param("id") id: string, @Token() user: TokenPayload) {
        return this.service.getById(user.entity!.id, id);
    }

    @Secured([Role.IssuanceRead])
    @Get(":id/versions")
    @ApiOperation({
        summary: "List every version of an issuance policy",
        description:
            "Oldest first. The versions stay readable after the policy was deleted, so that the version a session recorded can be looked up.",
    })
    @ApiResponse({ status: 200, type: [IssuancePolicyVersionResponseDto] })
    @ApiResponse({ status: 404, description: "No version of this policy ID" })
    getVersions(@Param("id") id: string, @Token() user: TokenPayload) {
        return this.service.getVersions(user.entity!.id, id);
    }

    @Secured([Role.IssuanceRead])
    @Get(":id/versions/:version")
    @ApiOperation({ summary: "Get one version of an issuance policy" })
    @ApiResponse({ status: 200, type: IssuancePolicyVersionResponseDto })
    @ApiResponse({ status: 404, description: "Version not found" })
    getVersion(
        @Param("id") id: string,
        @Param("version", ParseIntPipe) version: number,
        @Token() user: TokenPayload,
    ) {
        return this.service.getVersion(user.entity!.id, id, version);
    }

    @Post()
    @ApiOperation({ summary: "Create an issuance policy (version 1)" })
    @ApiResponse({ status: 201, type: IssuancePolicyResponseDto })
    @ApiResponse({
        status: 400,
        description:
            "Credential configurations that already reference the ID, or the issuance configuration, contradict the rules; the message names each rule",
    })
    @ApiResponse({ status: 409, description: "The ID is taken" })
    @ApiBody({ type: CreateIssuancePolicyDto })
    create(
        @Body() dto: CreateIssuancePolicyDto,
        @Token() user: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ) {
        return this.service.create(user.entity!.id, dto, user, requestMeta);
    }

    @Patch(":id")
    @ApiOperation({
        summary: "Update an issuance policy",
        description:
            "A change of the OID or the rules stores a new version; a new description alone keeps the version.",
    })
    @ApiResponse({ status: 200, type: IssuancePolicyResponseDto })
    @ApiResponse({
        status: 400,
        description:
            "A credential configuration referencing the policy, or the issuance configuration, contradicts the new rules; the message names each rule",
    })
    @ApiResponse({ status: 404, description: "Issuance policy not found" })
    @ApiResponse({
        status: 409,
        description: "A concurrent change stored the same version first",
    })
    @ApiBody({ type: UpdateIssuancePolicyDto })
    update(
        @Param("id") id: string,
        @Body() dto: UpdateIssuancePolicyDto,
        @Token() user: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ) {
        return this.service.update(user.entity!.id, id, dto, user, requestMeta);
    }

    @Delete(":id")
    @ApiOperation({
        summary: "Delete an issuance policy",
        description: "Its versions stay readable.",
    })
    @ApiResponse({ status: 204, description: "Issuance policy deleted" })
    @ApiResponse({ status: 404, description: "Issuance policy not found" })
    @ApiResponse({
        status: 409,
        description: "Credential configurations still reference the policy",
    })
    @HttpCode(204)
    delete(
        @Param("id") id: string,
        @Token() user: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ) {
        return this.service.delete(user.entity!.id, id, user, requestMeta);
    }
}
