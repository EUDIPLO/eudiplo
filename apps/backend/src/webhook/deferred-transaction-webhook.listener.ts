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
    DEFERRED_TRANSACTION_CHANGED,
    type DeferredTransactionChange,
    type DeferredTransactionEvent,
} from "../issuer/issuance/oid4vci/domain/deferred-transaction-event.js";
import { DeferredTransactionStatus } from "../issuer/issuance/oid4vci/domain/deferred-transaction-status.js";
import { SessionNotFound } from "../session/application/session-errors.js";
import { SessionStore } from "../session/application/session-store.js";
import { resolveIssuanceWebhook } from "./application/issuance-webhook.js";
import { WebhookEventsService } from "./application/webhook-events.service.js";
import type { DeferredTransactionPayload } from "./domain/webhook-event-payloads.js";
import { WebhookEvent, wantsWebhookEvent } from "./domain/webhook-events.js";

/**
 * The webhook event and the transaction's status after each change, unless
 * the event names it (the approval that issues leaves `ready` or `failed`).
 */
const CHANGES: Record<
    DeferredTransactionChange,
    {
        type: DeferredTransactionPayload["type"];
        status: DeferredTransactionStatus;
    }
> = {
    pending: {
        type: WebhookEvent.DeferredPending,
        status: DeferredTransactionStatus.Pending,
    },
    completed: {
        type: WebhookEvent.DeferredCompleted,
        status: DeferredTransactionStatus.Ready,
    },
    failed: {
        type: WebhookEvent.DeferredFailed,
        status: DeferredTransactionStatus.Failed,
    },
    approved: {
        type: WebhookEvent.DeferredApproved,
        status: DeferredTransactionStatus.Pending,
    },
    rejected: {
        type: WebhookEvent.DeferredRejected,
        status: DeferredTransactionStatus.Rejected,
    },
    delivered: {
        type: WebhookEvent.DeferredDelivered,
        status: DeferredTransactionStatus.Retrieved,
    },
};

/**
 * Reports changes of deferred transactions (`deferred.*`) to the webhook
 * endpoint of the credential configuration, else to the webhook of the
 * issuance session. Only webhooks that list the event receive it. The event
 * goes through the webhook outbox; the publisher waits for this listener, so
 * the event is stored before the wallet or the API caller is answered. An
 * error while storing it is logged, since the change is stored and in the
 * event register already.
 */
@Injectable()
export class DeferredTransactionWebhookListener {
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
        this.logger.setContext("DeferredTransactionWebhookListener");
    }

    // Not `async: true`: the publisher's `emitAsync` then waits for this.
    @OnEvent(DEFERRED_TRANSACTION_CHANGED)
    async handle(event: DeferredTransactionEvent): Promise<void> {
        const { type } = CHANGES[event.change];
        const status = event.status ?? CHANGES[event.change].status;
        try {
            // A session removed by retention leaves the event without its
            // reference; other errors are logged below.
            const session = await this.sessionStore
                .getForTenant(event.tenantId, event.sessionId)
                .catch((error: unknown) => {
                    if (error instanceof SessionNotFound) return undefined;
                    throw error;
                });
            const webhook = await resolveIssuanceWebhook(
                event,
                () => Promise.resolve(session),
                {
                    endpoints: this.endpoints,
                    credentialConfigurations: this.credentialConfigurations,
                },
            );
            if (!webhook || !wantsWebhookEvent(webhook, type)) return;
            await this.webhooks.sendDeferredTransactionWebhook(
                event.tenantId,
                webhook,
                {
                    type,
                    status,
                    transaction_id: event.transactionId,
                    session: event.sessionId,
                    ...(session?.reference && {
                        reference: session.reference,
                    }),
                    credentialConfigurationId: event.credentialConfigurationId,
                    ...(event.cause && { cause: event.cause }),
                    ...(event.interval !== undefined && {
                        interval: event.interval,
                    }),
                    ...(event.expiresAt && {
                        expiresAt: event.expiresAt.toISOString(),
                    }),
                    ...(event.reason && { reason: event.reason }),
                    ...(event.approvals && {
                        approvalsGiven: event.approvals.given,
                        approvalsRequired: event.approvals.required,
                    }),
                    changedAt: event.changedAt.toISOString(),
                },
            );
        } catch (error) {
            this.logger.warn(
                {
                    sessionId: event.sessionId,
                    transactionId: event.transactionId,
                    event: type,
                    error: error instanceof Error ? error.message : error,
                },
                "Could not report the deferred transaction change to the webhook",
            );
        }
    }
}
