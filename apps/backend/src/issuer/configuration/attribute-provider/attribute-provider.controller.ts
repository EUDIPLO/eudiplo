import {
    Body,
    ConflictException,
    Controller,
    Delete,
    Get,
    HttpCode,
    Inject,
    Param,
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
    SECRET_REFERENCES,
    type SecretReferences,
} from "../../../platform/secrets/application/secret-references.js";
import {
    redactApiKey,
    restoreApiKey,
} from "../../../shared/utils/write-only-secrets.util.js";
import { AttributeProviderService } from "./attribute-provider.service.js";
import { AttributeProviderInUseError } from "./domain/attribute-provider-reference.js";
import { AttributeProviderInUseDto } from "./dto/attribute-provider-in-use.dto.js";
import { CreateAttributeProviderDto } from "./dto/create-attribute-provider.dto.js";
import { UpdateAttributeProviderDto } from "./dto/update-attribute-provider.dto.js";
import { AttributeProviderEntity } from "./entities/attribute-provider.entity.js";

@ApiTags("Issuer")
@Secured([Role.Issuances])
@Controller("issuer/attribute-providers")
export class AttributeProviderController {
    constructor(
        private readonly service: AttributeProviderService,
        @Inject(SECRET_REFERENCES)
        private readonly secrets: SecretReferences,
    ) {}

    /** The entry for a response: a literal API key redacted, a reference shown. */
    private redact<T>(entry: T): T {
        return redactApiKey(entry, (value) => this.secrets.isShown(value));
    }

    @Secured([Role.IssuanceRead])
    @Get()
    @ApiOperation({ summary: "List all attribute providers" })
    @ApiResponse({
        status: 200,
        description: "List of attribute providers",
        type: [AttributeProviderEntity],
    })
    async getAll(@Token() user: TokenPayload) {
        return (await this.service.getAll(user.entity!.id)).map((entry) =>
            this.redact(entry),
        );
    }

    @Secured([Role.IssuanceRead])
    @Get(":id")
    @ApiOperation({ summary: "Get an attribute provider by ID" })
    @ApiResponse({
        status: 200,
        description: "The attribute provider",
        type: AttributeProviderEntity,
    })
    @ApiResponse({ status: 404, description: "Attribute provider not found" })
    async getById(@Param("id") id: string, @Token() user: TokenPayload) {
        return this.redact(await this.service.getById(user.entity!.id, id));
    }

    @Post()
    @ApiOperation({ summary: "Create a new attribute provider" })
    @ApiResponse({
        status: 201,
        description: "Attribute provider created",
        type: AttributeProviderEntity,
    })
    @ApiResponse({
        status: 409,
        description:
            "The tenant already has an attribute provider with this ID. Change it with PATCH.",
    })
    @ApiResponse({
        status: 400,
        description:
            "The request is invalid, the URL is refused by the outbound URL policy, or the API key names a secret (`secretRef`) or secret reference that this field may not use for this URL. The message names the reason.",
    })
    @ApiBody({ type: CreateAttributeProviderDto })
    async create(
        @Body() dto: CreateAttributeProviderDto,
        @Token() user: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ) {
        return this.redact(
            await this.service.create(
                user.entity!.id,
                restoreApiKey(dto),
                user,
                requestMeta,
            ),
        );
    }

    @Patch(":id")
    @ApiOperation({ summary: "Update an attribute provider" })
    @ApiResponse({
        status: 200,
        description: "Attribute provider updated",
        type: AttributeProviderEntity,
    })
    @ApiResponse({ status: 404, description: "Attribute provider not found" })
    @ApiResponse({
        status: 400,
        description:
            "The request is invalid, the URL is refused by the outbound URL policy, or the API key names a secret (`secretRef`) or secret reference that this field may not use for this URL. The message names the reason.",
    })
    @ApiBody({ type: UpdateAttributeProviderDto })
    async update(
        @Param("id") id: string,
        @Body() dto: UpdateAttributeProviderDto,
        @Token() user: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ) {
        const provider = await this.service.getById(user.entity!.id, id);
        const providerUpdate = restoreApiKey(dto, provider);
        return this.redact(
            await this.service.update(
                user.entity!.id,
                id,
                providerUpdate,
                user,
                requestMeta,
            ),
        );
    }

    @Delete(":id")
    @ApiOperation({ summary: "Delete an attribute provider" })
    @ApiResponse({ status: 204, description: "Attribute provider deleted" })
    @ApiResponse({ status: 404, description: "Attribute provider not found" })
    @ApiResponse({
        status: 409,
        type: AttributeProviderInUseDto,
        description:
            "Credential configs of the tenant still name the attribute provider; the response names them",
    })
    @HttpCode(204)
    async delete(
        @Param("id") id: string,
        @Token() user: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<void> {
        try {
            await this.service.delete(user.entity!.id, id, user, requestMeta);
        } catch (error) {
            if (error instanceof AttributeProviderInUseError) {
                throw new ConflictException({
                    code: "ATTRIBUTE_PROVIDER_IN_USE",
                    message: error.message,
                    references: error.references,
                });
            }
            throw error;
        }
    }
}
