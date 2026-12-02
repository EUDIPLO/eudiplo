import { Inject, Injectable } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { PinoLogger } from "nestjs-pino";
import {
    WEBHOOK_ENDPOINT_REPOSITORY,
    type WebhookEndpointRepository,
} from "../issuer/configuration/webhook-endpoint/ports/webhook-endpoint.repository.js";
import { SessionStore } from "../session/application/session-store.js";
import { SessionStatus } from "../session/domain/session-state.js";
import {
    SESSION_STATUS_CHANGED,
    type SessionStatusChangedEvent,
} from "../session/ports/session-event-publisher.js";
import { resolveSessionWebhook } from "./application/session-webhook.js";
import { WebhookEventsService } from "./application/webhook-events.service.js";
import {
    type WebhookEvent,
    WebhookEvent as WebhookEvents,
    wantsWebhookEvent,
} from "./domain/webhook-events.js";

/**
 * The status changes this listener reports. A session's final statuses have
 * webhooks of their own (presentation result, credential notification,
 * cancellation), so they are not sent a second time.
 */
const STATUS_EVENTS = {
    [SessionStatus.Fetched]: WebhookEvents.SessionFetched,
    [SessionStatus.Expired]: WebhookEvents.SessionExpired,
} as const satisfies Partial<Record<SessionStatus, WebhookEvent>>;

type ReportedStatus = keyof typeof STATUS_EVENTS;

function isReported(status: SessionStatus): status is ReportedStatus {
    return status in STATUS_EVENTS;
}

/**
 * Records `fetched` and `expired` for the session webhook when it lists
 * `session.fetched` or `session.expired` in its `events`. The outbox
 * delivers them, with retries; an error while recording is logged.
 */
@Injectable()
export class SessionStatusWebhookListener {
    constructor(
        private readonly sessionStore: SessionStore,
        private readonly webhooks: WebhookEventsService,
        @Inject(WEBHOOK_ENDPOINT_REPOSITORY)
        private readonly endpoints: Pick<
            WebhookEndpointRepository,
            "findForTenant"
        >,
        private readonly logger: PinoLogger,
    ) {
        this.logger.setContext("SessionStatusWebhookListener");
    }

    @OnEvent(SESSION_STATUS_CHANGED, { async: true })
    async handleStatusChanged(event: SessionStatusChangedEvent): Promise<void> {
        const status = event.status;
        if (!isReported(status)) return;
        try {
            const session = await this.sessionStore.getForTenant(
                event.tenantId,
                event.sessionId,
            );
            const webhook = await resolveSessionWebhook(
                session,
                this.endpoints,
            );
            if (!webhook || !wantsWebhookEvent(webhook, STATUS_EVENTS[status]))
                return;
            await this.webhooks.sendSessionStatusWebhook(
                webhook,
                session,
                status,
                event.updatedAt,
            );
        } catch (error) {
            this.logger.warn(
                {
                    sessionId: event.sessionId,
                    status,
                    error: error instanceof Error ? error.message : error,
                },
                "Could not report the session status to its webhook",
            );
        }
    }
}
