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
import { TenantDeliveryLimiter } from "./application/tenant-delivery-limiter.js";
import {
    type WebhookEvent,
    WebhookEvent as WebhookEvents,
    wantsWebhookEvent,
} from "./domain/webhook-events.js";
import { WebhookService } from "./webhook.service.js";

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
 * At most this many deliveries of one tenant run at a time, and at most
 * this many more wait. The session cleanup expires every overdue session in
 * one run, and a slow receiver holds its delivery for up to the webhook
 * timeout; per tenant, neither delays the webhooks of other tenants.
 */
export const MAX_CONCURRENT_STATUS_WEBHOOKS = 8;
export const MAX_QUEUED_STATUS_WEBHOOKS = 500;

/**
 * Reports `fetched` and `expired` to the session webhook when it lists
 * `session.fetched` or `session.expired` in its `events`. Best effort: the
 * status is already persisted, so a delivery error is only logged, and an
 * event is lost when the process stops before it was delivered or when its
 * tenant already has too many waiting.
 */
@Injectable()
export class SessionStatusWebhookListener {
    private readonly limiter = new TenantDeliveryLimiter(
        MAX_CONCURRENT_STATUS_WEBHOOKS,
        MAX_QUEUED_STATUS_WEBHOOKS,
    );

    constructor(
        private readonly sessionStore: SessionStore,
        private readonly webhooks: WebhookService,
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
            const sent = await this.limiter.run(event.tenantId, () =>
                this.webhooks.sendSessionStatusWebhook(
                    webhook,
                    session,
                    status,
                    event.updatedAt,
                ),
            );
            if (!sent) {
                this.logger.warn(
                    { sessionId: event.sessionId, status },
                    "Too many session status webhooks of the tenant are waiting; this one is not sent",
                );
            }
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
