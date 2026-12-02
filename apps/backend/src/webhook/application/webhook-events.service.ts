import { Inject, Injectable } from "@nestjs/common";
import type {
    Notification,
    SessionData as Session,
} from "../../session/domain/session-data.js";
import type { SessionStatus } from "../../session/domain/session-state.js";
import type { WebhookConfiguration } from "../domain/webhook-configuration.js";
import {
    type CredentialStatusChange,
    credentialNotificationPayload,
    credentialStatusChangedPayload,
    credentialsRevokedPayload,
    type DeferredTransactionPayload,
    deferredTransactionPayload,
    type PresentationWebhookResult,
    presentationResultPayload,
    sessionCancelledPayload,
    sessionStatusPayload,
} from "../domain/webhook-event-payloads.js";
import type { WebhookResponse } from "../domain/webhook-response.js";
import { WebhookOutbox } from "./webhook-outbox.js";

/**
 * The events EUDIPLO sends to session webhooks. Each one goes through the
 * outbox: it is stored with its `event_id` and `sequence` before this
 * returns, and delivered, with retries, after that. A webhook whose
 * `events` leave an event out gets nothing.
 */
@Injectable()
export class WebhookEventsService {
    constructor(
        @Inject(WebhookOutbox) private readonly outbox: WebhookOutbox,
    ) {}

    /**
     * Records a presentation result and, when no earlier event of the
     * webhook is waiting, delivers it now and returns the answer, which may
     * carry a `redirectUri`. Otherwise the answer is empty and the result is
     * delivered after the earlier events.
     * @throws Error when the delivery now failed; it is retried later
     */
    async sendWebhook(values: {
        webhook: WebhookConfiguration;
        session: Session;
        credentials?: any[];
        rawPresentationPayload?: any;
        result?: PresentationWebhookResult;
    }): Promise<WebhookResponse> {
        const answer = await this.outbox.publishAndAwaitAnswer({
            tenantId: values.session.tenantId,
            webhook: values.webhook,
            session: values.session,
            payload: presentationResultPayload(values),
        });
        return (answer as WebhookResponse | undefined) ?? {};
    }

    /** Records a wallet's OID4VCI notification (`credential.notification`). */
    sendWebhookNotification(
        webhook: WebhookConfiguration,
        session: Session,
        notification: Notification,
    ): Promise<void> {
        return this.outbox.publish({
            tenantId: session.tenantId,
            webhook,
            session,
            payload: credentialNotificationPayload(session, notification),
        });
    }

    /** Records that an operator cancelled the session (`session.cancelled`). */
    sendSessionCancelledWebhook(
        webhook: WebhookConfiguration,
        session: Session,
        reason?: string,
    ): Promise<void> {
        return this.outbox.publish({
            tenantId: session.tenantId,
            webhook,
            session,
            payload: sessionCancelledPayload(session, reason),
        });
    }

    /**
     * Records credentials revoked with their wallet unit
     * (`credentials.revoked`). The issuance session may already be deleted.
     */
    sendCredentialsRevokedWebhook(
        tenantId: string,
        webhook: WebhookConfiguration,
        payload: {
            session: string;
            reference?: string;
            credentialConfigurationId: string;
            statusEntries: { uri: string; idx: number }[];
        },
    ): Promise<void> {
        return this.outbox.publish({
            tenantId,
            webhook,
            session: {
                id: payload.session,
                scope: {
                    sessionType: "issuance",
                    requestId: null,
                    credentialConfigurationIds: [
                        payload.credentialConfigurationId,
                    ],
                },
            },
            payload: credentialsRevokedPayload(payload),
        });
    }

    /**
     * Records a status change of issued credentials
     * (`credentials.status_changed`). The issuance session may already be
     * deleted.
     */
    sendCredentialStatusChangedWebhook(
        tenantId: string,
        webhook: WebhookConfiguration,
        change: CredentialStatusChange,
    ): Promise<void> {
        return this.outbox.publish({
            tenantId,
            webhook,
            session: {
                id: change.session,
                scope: {
                    sessionType: "issuance",
                    requestId: null,
                    credentialConfigurationIds: [
                        change.credentialConfigurationId,
                    ],
                },
            },
            payload: credentialStatusChangedPayload(change),
        });
    }

    /** Records a change of a deferred transaction (`deferred.*`). */
    sendDeferredTransactionWebhook(
        tenantId: string,
        webhook: WebhookConfiguration,
        change: DeferredTransactionPayload,
    ): Promise<void> {
        return this.outbox.publish({
            tenantId,
            webhook,
            session: {
                id: change.session,
                scope: {
                    sessionType: "issuance",
                    requestId: null,
                    credentialConfigurationIds: [
                        change.credentialConfigurationId,
                    ],
                },
            },
            payload: deferredTransactionPayload(change),
        });
    }

    /** Records `session.fetched` or `session.expired`. */
    sendSessionStatusWebhook(
        webhook: WebhookConfiguration,
        session: Session,
        status: SessionStatus.Fetched | SessionStatus.Expired,
        updatedAt: Date,
    ): Promise<void> {
        return this.outbox.publish({
            tenantId: session.tenantId,
            webhook,
            session,
            payload: sessionStatusPayload(session, status, updatedAt),
        });
    }
}
