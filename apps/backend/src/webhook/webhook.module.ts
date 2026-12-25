import { HttpModule } from "@nestjs/axios";
import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AuditLogModule } from "../audit-log/audit-log.module.js";
import { WebhookEndpointUsers } from "../issuer/configuration/webhook-endpoint/application/webhook-endpoint-users.js";
import {
    WEBHOOK_ENDPOINT_REPOSITORY,
    type WebhookEndpointRepository,
} from "../issuer/configuration/webhook-endpoint/ports/webhook-endpoint.repository.js";
import { WebhookEndpointModule } from "../issuer/configuration/webhook-endpoint/webhook-endpoint.module.js";
import { SecretsModule } from "../platform/secrets/secrets.module.js";
import { TenantSecretModule } from "../platform/secrets/tenant-secrets/tenant-secret.module.js";
import { SessionStore } from "../session/application/session-store.js";
import { SessionModule } from "../session/session.module.js";
import { PinoWebhookDeliveryReporter } from "./adapters/pino-webhook-delivery-reporter.js";
import { RegisterWebhookDeliveryReporter } from "./adapters/register-webhook-delivery-reporter.js";
import { TypeOrmWebhookOutboxStore } from "./adapters/typeorm-webhook-outbox-store.js";
import { WebhookOutboxJob } from "./adapters/webhook-outbox.job.js";
import { StoredWebhookEndpointUsers } from "./application/stored-webhook-endpoint-users.js";
import { WebhookEventsService } from "./application/webhook-events.service.js";
import { WebhookOutbox } from "./application/webhook-outbox.js";
import {
    WebhookEndpointDeliveryEntity,
    WebhookEventEntity,
    WebhookEventSequenceEntity,
} from "./entities/webhook-event.entity.js";
import { OutboundUrlPolicyModule } from "./outbound-url-policy.module.js";
import { PRESENTATION_RESULT_PUBLISHER } from "./ports/presentation-result-publisher.js";
import {
    WEBHOOK_OUTBOX_STORE,
    type WebhookOutboxStore,
} from "./ports/webhook-outbox-store.js";
import {
    WEBHOOK_DELIVERY_REPORTER,
    WEBHOOK_TRANSPORT,
    type WebhookDeliveryReporter,
    type WebhookTransport,
} from "./ports/webhook-transport.js";
import { SessionCancellationWebhookListener } from "./session-cancellation-webhook.listener.js";
import { SessionStatusWebhookListener } from "./session-status-webhook.listener.js";
import { WEBHOOK_TIMEOUT_MS, WebhookService } from "./webhook.service.js";
import { WebhookEndpointDeliveryController } from "./webhook-endpoint-delivery.controller.js";
import { WebhookEventController } from "./webhook-event.controller.js";
import { WebhookPresentationResultPublisher } from "./webhook-presentation-result-publisher.js";
import { WEBHOOK_SETTINGS, type WebhookSettings } from "./webhook-settings.js";

/**
 * One attempt holds its event this long: longer than a delivery may take,
 * so that no other instance sends it at the same time.
 */
const LEASE_MS = 3 * WEBHOOK_TIMEOUT_MS;

/**
 * Owns outbound webhook delivery: the outbox with its retries, signatures
 * and event API. It re-exports the outbound URL policy for consumers that
 * also deliver webhooks; modules that only need the policy import
 * OutboundUrlPolicyModule.
 */
@Module({
    imports: [
        HttpModule,
        SessionModule,
        OutboundUrlPolicyModule,
        WebhookEndpointModule,
        SecretsModule,
        TenantSecretModule,
        AuditLogModule,
        TypeOrmModule.forFeature([
            WebhookEventEntity,
            WebhookEventSequenceEntity,
            WebhookEndpointDeliveryEntity,
        ]),
    ],
    controllers: [WebhookEventController, WebhookEndpointDeliveryController],
    providers: [
        WebhookService,
        { provide: WEBHOOK_TRANSPORT, useExisting: WebhookService },
        TypeOrmWebhookOutboxStore,
        {
            provide: WEBHOOK_OUTBOX_STORE,
            useExisting: TypeOrmWebhookOutboxStore,
        },
        PinoWebhookDeliveryReporter,
        RegisterWebhookDeliveryReporter,
        {
            provide: WEBHOOK_DELIVERY_REPORTER,
            useExisting: RegisterWebhookDeliveryReporter,
        },
        {
            provide: WEBHOOK_SETTINGS,
            inject: [ConfigService],
            useFactory: (config: ConfigService): WebhookSettings => ({
                retryWindowMs:
                    config.getOrThrow<number>("WEBHOOK_RETRY_WINDOW") * 1000,
                retentionMs:
                    config.getOrThrow<number>("WEBHOOK_EVENT_RETENTION") * 1000,
                deliveryIntervalMs:
                    config.getOrThrow<number>("WEBHOOK_DELIVERY_INTERVAL") *
                    1000,
            }),
        },
        {
            provide: WebhookOutbox,
            inject: [
                WEBHOOK_OUTBOX_STORE,
                WEBHOOK_TRANSPORT,
                WEBHOOK_ENDPOINT_REPOSITORY,
                WEBHOOK_DELIVERY_REPORTER,
                WEBHOOK_SETTINGS,
            ],
            useFactory: (
                store: WebhookOutboxStore,
                transport: WebhookTransport,
                endpoints: WebhookEndpointRepository,
                reporter: WebhookDeliveryReporter,
                settings: WebhookSettings,
            ) =>
                new WebhookOutbox(store, transport, endpoints, reporter, {
                    retryWindowMs: settings.retryWindowMs,
                    retentionMs: settings.retentionMs,
                    leaseMs: LEASE_MS,
                }),
        },
        {
            provide: StoredWebhookEndpointUsers,
            inject: [SessionStore, WEBHOOK_OUTBOX_STORE, WebhookEndpointUsers],
            useFactory: (
                sessions: SessionStore,
                store: WebhookOutboxStore,
                users: WebhookEndpointUsers,
            ) => {
                const source = new StoredWebhookEndpointUsers(sessions, store);
                users.register(source);
                return source;
            },
        },
        WebhookEventsService,
        WebhookOutboxJob,
        SessionCancellationWebhookListener,
        SessionStatusWebhookListener,
        WebhookPresentationResultPublisher,
        {
            provide: PRESENTATION_RESULT_PUBLISHER,
            useExisting: WebhookPresentationResultPublisher,
        },
    ],
    exports: [
        WebhookService,
        WebhookEventsService,
        OutboundUrlPolicyModule,
        PRESENTATION_RESULT_PUBLISHER,
    ],
})
export class WebhookModule {}
