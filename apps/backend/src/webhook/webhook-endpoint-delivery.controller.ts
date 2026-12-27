import { Controller, Get, HttpCode, Inject, Param, Post } from "@nestjs/common";
import { ApiOperation, ApiParam, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { AuditLogRequestMeta } from "../audit-log/audit-log.service.js";
import { AuditLogService } from "../audit-log/audit-log.service.js";
import {
    AuditMeta,
    resolveAuditActor,
} from "../audit-log/audit-log-context.util.js";
import { Role } from "../auth/roles/role.enum.js";
import { REFERENCED_BY_OTHER_SIDE_DESCRIPTION } from "../auth/roles/shared-resource-access.js";
import { Secured } from "../auth/secure.decorator.js";
import { Token, type TokenPayload } from "../auth/token.decorator.js";
import { WebhookEndpointReferences } from "../issuer/configuration/webhook-endpoint/application/webhook-endpoint-references.js";
import { WebhookEndpointSides } from "../issuer/configuration/webhook-endpoint/application/webhook-endpoint-sides.js";
import {
    assertMayChangeWebhookEndpoint,
    recordSideOfChange,
} from "../issuer/configuration/webhook-endpoint/webhook-endpoint-access.js";
import { WebhookOutbox } from "./application/webhook-outbox.js";
import {
    WebhookEndpointDeliveryDto,
    WebhookEndpointResumeDto,
    WebhookSigningSecretDto,
} from "./dto/webhook-event.dto.js";
import { webhookEventRedeliverer } from "./webhook-event-reader.js";

/**
 * Delivery of a webhook endpoint: its signing secret and its pause. Not part
 * of the endpoint's configuration, so neither is exported or imported with
 * it.
 */
@ApiTags("Issuer")
@Secured([Role.Issuances, Role.Presentations])
@Controller("issuer/webhook-endpoints")
export class WebhookEndpointDeliveryController {
    constructor(
        @Inject(WebhookOutbox) private readonly outbox: WebhookOutbox,
        private readonly auditLog: AuditLogService,
        private readonly references: WebhookEndpointReferences,
        private readonly sides: WebhookEndpointSides,
    ) {}

    @Get(":id/delivery")
    @Secured([Role.IssuanceRead, Role.PresentationRead])
    @ApiOperation({
        summary: "Get the delivery state of a webhook endpoint",
        description:
            "Whether deliveries are signed, whether the endpoint is paused and how many of its events are pending, delivered and failed.",
    })
    @ApiParam({ name: "id", description: "The webhook endpoint ID" })
    @ApiResponse({ status: 200, type: WebhookEndpointDeliveryDto })
    @ApiResponse({ status: 404, description: "Webhook endpoint not found" })
    async delivery(
        @Param("id") id: string,
        @Token() token: TokenPayload,
    ): Promise<WebhookEndpointDeliveryDto> {
        const state = await this.outbox.endpointState(token.entity!.id, id);
        return {
            ...state,
            pausedAt: state.pausedAt?.toISOString() ?? null,
        };
    }

    @Post(":id/signing-secret")
    @HttpCode(200)
    @ApiOperation({
        summary: "Generate a new signing secret for a webhook endpoint",
        description:
            "Generates a signing secret and returns it once. From now on every delivery to the endpoint carries a `webhook-signature` header made with it (Standard Webhooks, HMAC-SHA256); a previous secret stops working at once.",
    })
    @ApiParam({ name: "id", description: "The webhook endpoint ID" })
    @ApiResponse({ status: 200, type: WebhookSigningSecretDto })
    @ApiResponse({
        status: 403,
        description: REFERENCED_BY_OTHER_SIDE_DESCRIPTION,
    })
    @ApiResponse({ status: 404, description: "Webhook endpoint not found" })
    async rotateSigningSecret(
        @Param("id") id: string,
        @Token() token: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<WebhookSigningSecretDto> {
        const tenantId = token.entity!.id;
        await assertMayChangeWebhookEndpoint(this.references, token, id);
        // The receiver checks deliveries with it, so a new one is a change
        // of the endpoint like a new address.
        await recordSideOfChange(this.sides, tenantId, id, token, requestMeta);
        const signingSecret = await this.outbox.rotateSigningSecret(
            tenantId,
            id,
        );
        await this.auditLog.record({
            tenantId,
            actionType: "webhook_endpoint_signing_secret_generated",
            actor: resolveAuditActor(token),
            after: { id },
            requestMeta,
        });
        return { signingSecret };
    }

    @Post(":id/resume")
    @HttpCode(200)
    @ApiOperation({
        summary: "Resume a paused webhook endpoint",
        description:
            "Makes the endpoint's failed and waiting events pending again, with a new retry window and without attempts, last attempt or last error, and delivers them in sequence order. Also requeues the failed events of an endpoint that is not paused. Only failed events the caller may redeliver are sent again (`POST /api/webhook-events/{id}/redeliver`); a client limited to some configurations leaves the others failed. Events are still deleted at the end of WEBHOOK_EVENT_RETENTION, counted from when they were stored.",
    })
    @ApiParam({ name: "id", description: "The webhook endpoint ID" })
    @ApiResponse({ status: 200, type: WebhookEndpointResumeDto })
    @ApiResponse({
        status: 403,
        description: REFERENCED_BY_OTHER_SIDE_DESCRIPTION,
    })
    @ApiResponse({ status: 404, description: "Webhook endpoint not found" })
    async resume(
        @Param("id") id: string,
        @Token() token: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<WebhookEndpointResumeDto> {
        const tenantId = token.entity!.id;
        await assertMayChangeWebhookEndpoint(this.references, token, id);
        const result = await this.outbox.resumeEndpoint(
            tenantId,
            id,
            webhookEventRedeliverer(token),
        );
        await this.auditLog.record({
            tenantId,
            actionType: "webhook_endpoint_resumed",
            actor: resolveAuditActor(token),
            after: { id, ...result },
            requestMeta,
        });
        return result;
    }
}
