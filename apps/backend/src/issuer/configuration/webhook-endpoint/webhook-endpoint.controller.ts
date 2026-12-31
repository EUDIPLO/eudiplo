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
import { REFERENCED_BY_OTHER_SIDE_DESCRIPTION } from "../../../auth/roles/shared-resource-access.js";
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
import { OUTBOUND_API_KEY_REFUSED_DESCRIPTION } from "../outbound-api-key.openapi.js";
import { WebhookEndpointReferences } from "./application/webhook-endpoint-references.js";
import type { WebhookEndpointData } from "./domain/webhook-endpoint-data.js";
import { WebhookEndpointInUseError } from "./domain/webhook-endpoint-reference.js";
import { CreateWebhookEndpointDto } from "./dto/create-webhook-endpoint.dto.js";
import { UpdateWebhookEndpointDto } from "./dto/update-webhook-endpoint.dto.js";
import { WebhookEndpointInUseDto } from "./dto/webhook-endpoint-in-use.dto.js";
import { WebhookEndpointEntity } from "./entities/webhook-endpoint.entity.js";
import { WebhookEndpointService } from "./webhook-endpoint.service.js";
import { assertMayChangeWebhookEndpoint } from "./webhook-endpoint-access.js";

// Webhook endpoints are referenced from both sides: issuance configs and,
// since 7.0 replaced the inline `webhook` payload with `webhookEndpointId`,
// presentation configs too. Gating them on issuance alone meant a
// verification-only tenant could not register the webhook its own presentation
// config needs. RolesGuard is OR, so either role grants access; a change also
// needs the role of every side that uses the endpoint (assertMayChange).
@ApiTags("Issuer")
@Secured([Role.Issuances, Role.Presentations])
@Controller("issuer/webhook-endpoints")
export class WebhookEndpointController {
    constructor(
        private readonly service: WebhookEndpointService,
        @Inject(SECRET_REFERENCES)
        private readonly secrets: SecretReferences,
        private readonly references: WebhookEndpointReferences,
    ) {}

    /** The entry for a response: a literal API key redacted, a reference shown. */
    private redact<T>(entry: T): T {
        return redactApiKey(entry, (value) => this.secrets.isShown(value));
    }

    /**
     * List all webhook endpoints for the tenant.
     * @param user
     * @returns
     */
    @Secured([Role.IssuanceRead, Role.PresentationRead])
    @Get()
    @ApiResponse({
        status: 200,
        description: "List of webhook endpoints",
        type: [WebhookEndpointEntity],
    })
    async getAll(@Token() user: TokenPayload): Promise<WebhookEndpointData[]> {
        return (await this.service.getAll(user.entity!.id)).map((entry) =>
            this.redact(entry),
        );
    }

    @Secured([Role.IssuanceRead, Role.PresentationRead])
    @Get(":id")
    @ApiOperation({ summary: "Get a webhook endpoint by ID" })
    @ApiResponse({
        status: 200,
        description: "The webhook endpoint",
        type: WebhookEndpointEntity,
    })
    @ApiResponse({ status: 404, description: "Webhook endpoint not found" })
    async getById(@Param("id") id: string, @Token() user: TokenPayload) {
        return this.redact(await this.service.getById(user.entity!.id, id));
    }

    @Post()
    @ApiOperation({ summary: "Create a new webhook endpoint" })
    @ApiResponse({
        status: 201,
        description: "Webhook endpoint created",
        type: WebhookEndpointEntity,
    })
    @ApiResponse({
        status: 403,
        description: REFERENCED_BY_OTHER_SIDE_DESCRIPTION,
    })
    @ApiResponse({
        status: 409,
        description:
            "The tenant already has a webhook endpoint with this ID. Change it with PATCH.",
    })
    @ApiResponse({
        status: 400,
        description: OUTBOUND_API_KEY_REFUSED_DESCRIPTION,
    })
    @ApiBody({ type: CreateWebhookEndpointDto })
    async create(
        @Body() dto: CreateWebhookEndpointDto,
        @Token() user: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ) {
        // Configurations and sessions may name an endpoint that was deleted.
        await assertMayChangeWebhookEndpoint(this.references, user, dto.id);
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
    @ApiOperation({ summary: "Update a webhook endpoint" })
    @ApiResponse({
        status: 200,
        description: "Webhook endpoint updated",
        type: WebhookEndpointEntity,
    })
    @ApiResponse({
        status: 403,
        description: REFERENCED_BY_OTHER_SIDE_DESCRIPTION,
    })
    @ApiResponse({ status: 404, description: "Webhook endpoint not found" })
    @ApiResponse({
        status: 400,
        description: OUTBOUND_API_KEY_REFUSED_DESCRIPTION,
    })
    @ApiBody({ type: UpdateWebhookEndpointDto })
    async update(
        @Param("id") id: string,
        @Body() dto: UpdateWebhookEndpointDto,
        @Token() user: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ) {
        const endpoint = await this.service.getById(user.entity!.id, id);
        await assertMayChangeWebhookEndpoint(this.references, user, id);
        const endpointUpdate = restoreApiKey(dto, endpoint);
        return this.redact(
            await this.service.update(
                user.entity!.id,
                id,
                endpointUpdate,
                user,
                requestMeta,
            ),
        );
    }

    @Delete(":id")
    @ApiOperation({ summary: "Delete a webhook endpoint" })
    @ApiResponse({ status: 204, description: "Webhook endpoint deleted" })
    @ApiResponse({
        status: 403,
        description: REFERENCED_BY_OTHER_SIDE_DESCRIPTION,
    })
    @ApiResponse({ status: 404, description: "Webhook endpoint not found" })
    @ApiResponse({
        status: 409,
        type: WebhookEndpointInUseDto,
        description:
            "Presentation or credential configs of the tenant still name the webhook endpoint; the response names them. Offers, sessions and events that name it do not count",
    })
    @HttpCode(204)
    async delete(
        @Param("id") id: string,
        @Token() user: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<void> {
        await assertMayChangeWebhookEndpoint(this.references, user, id);
        try {
            await this.service.delete(user.entity!.id, id, user, requestMeta);
        } catch (error) {
            if (error instanceof WebhookEndpointInUseError) {
                // The caller manages, and so reads, every side that uses the
                // endpoint (checked above), so no reference is hidden.
                throw new ConflictException({
                    errorCode: "WEBHOOK_ENDPOINT_IN_USE",
                    message: error.message,
                    references: error.references,
                });
            }
            throw error;
        }
    }
}
