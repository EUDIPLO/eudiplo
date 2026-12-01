import { Inject, Injectable } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { PinoLogger } from "nestjs-pino";
import {
    CREDENTIAL_CONFIGURATION_REPOSITORY,
    type CredentialConfigurationRepository,
} from "../issuer/configuration/credentials/ports/credential-configuration.repository.js";
import {
    WEBHOOK_ENDPOINT_REPOSITORY,
    type WebhookEndpointRepository,
} from "../issuer/configuration/webhook-endpoint/ports/webhook-endpoint.repository.js";
import {
    CREDENTIAL_STATUS_CHANGED,
    type CredentialStatusChangedEvent,
} from "../issuer/status-list/domain/status-change.js";
import { SessionStore } from "../session/application/session-store.js";
import { resolveSessionWebhook } from "./application/session-webhook.js";
import { WebhookEventsService } from "./application/webhook-events.service.js";
import {
    storedWebhook,
    type WebhookConfiguration,
} from "./domain/webhook-configuration.js";
import { WebhookEvent, wantsWebhookEvent } from "./domain/webhook-events.js";

/**
 * Reports a status change of issued credentials
 * (`credentials.status_changed`) to the webhook endpoint of the credential
 * configuration, else to the webhook of the issuance session while it
 * exists. Only webhooks that list the event receive it. The event goes
 * through the webhook outbox, which delivers it with retries; an error while
 * storing it is logged, since the change is stored and in the audit log
 * already.
 */
@Injectable()
export class CredentialStatusWebhookListener {
    constructor(
        private readonly sessionStore: SessionStore,
        private readonly webhooks: WebhookEventsService,
        @Inject(WEBHOOK_ENDPOINT_REPOSITORY)
        private readonly endpoints: Pick<
            WebhookEndpointRepository,
            "findForTenant"
        >,
        @Inject(CREDENTIAL_CONFIGURATION_REPOSITORY)
        private readonly credentialConfigurations: Pick<
            CredentialConfigurationRepository,
            "findForTenant"
        >,
        private readonly logger: PinoLogger,
    ) {
        this.logger.setContext("CredentialStatusWebhookListener");
    }

    @OnEvent(CREDENTIAL_STATUS_CHANGED, { async: true })
    async handle(event: CredentialStatusChangedEvent): Promise<void> {
        try {
            const webhook = await this.resolveWebhook(event);
            if (
                !webhook ||
                !wantsWebhookEvent(
                    webhook,
                    WebhookEvent.CredentialsStatusChanged,
                )
            )
                return;
            await this.send(webhook, event);
        } catch (error) {
            this.logger.warn(
                {
                    sessionId: event.sessionId,
                    error: error instanceof Error ? error.message : error,
                },
                "Could not report the credential status change to the webhook",
            );
        }
    }

    private send(
        webhook: WebhookConfiguration,
        event: CredentialStatusChangedEvent,
    ): Promise<void> {
        return this.webhooks.sendCredentialStatusChangedWebhook(
            event.tenantId,
            webhook,
            {
                session: event.sessionId,
                ...(event.reference && { reference: event.reference }),
                credentialConfigurationId: event.credentialConfigurationId,
                status: event.status,
                previousStatus: event.entries.map((e) => e.previousStatus),
                ...(event.context.reason && { reason: event.context.reason }),
                cause: event.context.cause,
                statusEntries: event.entries.map((e) => ({
                    uri: e.uri,
                    idx: e.index,
                })),
                changedAt: event.changedAt.toISOString(),
                ...(event.publishedAt && {
                    publishedAt: event.publishedAt.toISOString(),
                }),
                ...(event.context.bulkRevocationId && {
                    bulkRevocationId: event.context.bulkRevocationId,
                }),
            },
        );
    }

    private async resolveWebhook(
        event: CredentialStatusChangedEvent,
    ): Promise<WebhookConfiguration | undefined> {
        const configuration = await this.credentialConfigurations.findForTenant(
            event.tenantId,
            event.credentialConfigurationId,
        );
        if (configuration?.webhookEndpointId) {
            const endpoint = await this.endpoints.findForTenant(
                event.tenantId,
                configuration.webhookEndpointId,
            );
            if (endpoint) return storedWebhook("WebhookEndpoint", endpoint);
        }
        const session = await this.sessionStore
            .getForTenant(event.tenantId, event.sessionId)
            .catch(() => undefined);
        return session
            ? resolveSessionWebhook(session, this.endpoints)
            : undefined;
    }
}
