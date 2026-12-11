import {
    Controller,
    Get,
    HttpCode,
    Inject,
    Param,
    Post,
    Query,
} from "@nestjs/common";
import { ApiOperation, ApiParam, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { AuditLogRequestMeta } from "../audit-log/audit-log.service.js";
import { AuditLogService } from "../audit-log/audit-log.service.js";
import {
    AuditMeta,
    resolveAuditActor,
} from "../audit-log/audit-log-context.util.js";
import { Role } from "../auth/roles/role.enum.js";
import { Secured } from "../auth/secure.decorator.js";
import { Token, type TokenPayload } from "../auth/token.decorator.js";
import {
    readOnlySessionTypes,
    sessionChangeScope,
    sessionConfigLimits,
    sessionReadScope,
} from "../session/session-scope.js";
import { WebhookOutbox } from "./application/webhook-outbox.js";
import type { WebhookEventReader } from "./domain/webhook-event-access.js";
import {
    toWebhookEventDto,
    WebhookEventDto,
    WebhookEventPageDto,
    WebhookEventQueryDto,
} from "./dto/webhook-event.dto.js";

const READ_NOTE =
    "A client reads the events of the session types and configurations whose sessions it may read, as for GET /api/session. A client that reads sessions of a type only through `sessions:read` does not get their `session.fetched` events, since the session may still be open for a wallet.";

/** Who may read events: as for reading their sessions. */
function readerOf(token: TokenPayload): WebhookEventReader {
    const scope = sessionReadScope(token);
    return {
        types: scope ? [scope] : ["issuance", "presentation"],
        readOnly: readOnlySessionTypes(token),
        limits: sessionConfigLimits(token),
    };
}

/** Who may redeliver events: as for cancelling their sessions. */
function redelivererOf(token: TokenPayload): WebhookEventReader {
    const scope = sessionChangeScope(token);
    return {
        types: scope ? [scope] : ["issuance", "presentation"],
        readOnly: [],
        limits: sessionConfigLimits(token),
    };
}

/**
 * The tenant's webhook events in sequence order, the same ones and the same
 * bodies the webhooks receive, kept for `WEBHOOK_EVENT_RETENTION`.
 */
@ApiTags("Webhook Events")
@Secured([Role.IssuanceOffer, Role.PresentationRequest, Role.SessionsRead])
@Controller("webhook-events")
export class WebhookEventController {
    constructor(
        @Inject(WebhookOutbox) private readonly outbox: WebhookOutbox,
        private readonly auditLog: AuditLogService,
    ) {}

    @Get()
    @ApiOperation({
        summary: "List webhook events after a cursor",
        description: `Returns the tenant's webhook events with a sequence greater than \`after\`, in sequence order, each with the body its webhook receives and the delivery state. Use it to catch up after an outage: store the last \`sequence\` you processed and pass it as \`after\`. Only events a webhook receives are stored. ${READ_NOTE}`,
    })
    @ApiResponse({ status: 200, type: WebhookEventPageDto })
    async list(
        @Token() token: TokenPayload,
        @Query() query: WebhookEventQueryDto,
    ): Promise<WebhookEventPageDto> {
        const page = await this.outbox.listEvents(
            token.entity!.id,
            readerOf(token),
            query,
        );
        return { ...page, events: page.events.map(toWebhookEventDto) };
    }

    @Get(":id")
    @ApiOperation({ summary: "Get a webhook event", description: READ_NOTE })
    @ApiParam({ name: "id", description: "The event_id" })
    @ApiResponse({ status: 200, type: WebhookEventDto })
    @ApiResponse({
        status: 404,
        description: "No such event the caller may read",
    })
    async get(
        @Token() token: TokenPayload,
        @Param("id") id: string,
    ): Promise<WebhookEventDto> {
        return toWebhookEventDto(
            await this.outbox.getEvent(token.entity!.id, readerOf(token), id),
        );
    }

    @Post(":id/redeliver")
    @HttpCode(202)
    @Secured([Role.IssuanceOffer, Role.PresentationRequest])
    @ApiOperation({
        summary: "Send a webhook event again",
        description:
            "Makes the event pending again with a new retry window, without attempts, last attempt or last error, and sends it, with the same `event_id` and `sequence`, before the later pending events of its webhook. An event of a paused endpoint is held until the endpoint is resumed. It is still deleted at the end of WEBHOOK_EVENT_RETENTION, counted from when it was stored. Needs the roles that cancel sessions of the event's type (`issuance:offer` with an issuance role, `presentation:request` with a presentation role).",
    })
    @ApiParam({ name: "id", description: "The event_id" })
    @ApiResponse({
        status: 202,
        description: "The event is pending again",
        type: WebhookEventDto,
    })
    @ApiResponse({
        status: 404,
        description: "No such event the caller may redeliver",
    })
    async redeliver(
        @Token() token: TokenPayload,
        @Param("id") id: string,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<WebhookEventDto> {
        const tenantId = token.entity!.id;
        const event = await this.outbox.redeliver(
            tenantId,
            id,
            redelivererOf(token),
        );
        await this.auditLog.record({
            tenantId,
            actionType: "webhook_event_redelivered",
            actor: resolveAuditActor(token),
            after: { eventId: id, sequence: event.sequence, type: event.type },
            requestMeta,
        });
        return toWebhookEventDto(event);
    }
}
