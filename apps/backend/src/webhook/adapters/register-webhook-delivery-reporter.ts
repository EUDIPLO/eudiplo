import { Inject, Injectable } from "@nestjs/common";
import { EVENT_REASONS } from "../../event-register/domain/event-reasons.js";
import {
    EVENT_READER,
    type EventReader,
} from "../../event-register/ports/event-reader.js";
import {
    EVENT_RECORDER,
    type EventRecorder,
    type RecordEventInput,
} from "../../event-register/ports/event-recorder.js";
import { SessionStatus } from "../../session/domain/session-state.js";
import type { WebhookEventRecord } from "../domain/webhook-event.js";
import { WebhookEvent } from "../domain/webhook-events.js";
import type { WebhookDeliveryReporter } from "../ports/webhook-transport.js";
import { PinoWebhookDeliveryReporter } from "./pino-webhook-delivery-reporter.js";

/**
 * Logs like {@link PinoWebhookDeliveryReporter} and records in the event
 * register when the claims of an accepted presentation reached the webhook,
 * or that they never will. The receiver's URL and its answer stay out.
 */
@Injectable()
export class RegisterWebhookDeliveryReporter
    implements WebhookDeliveryReporter
{
    constructor(
        private readonly log: PinoWebhookDeliveryReporter,
        @Inject(EVENT_RECORDER)
        private readonly events: Pick<EventRecorder, "recordQuietly">,
        @Inject(EVENT_READER)
        private readonly register: Pick<EventReader, "list">,
    ) {}

    async delivered(
        event: WebhookEventRecord,
        attempts: number,
    ): Promise<void> {
        await this.record(event, { details: { attempts } });
    }

    async failed(
        event: WebhookEventRecord,
        error: string,
        final: boolean,
    ): Promise<void> {
        await this.log.failed(event, error, final);
        if (!final) return;
        await this.record(event, {
            outcome: "failure",
            reason: EVENT_REASONS.resultNotDelivered,
            diagnosis: error,
        });
    }

    unexpected(error: unknown): void {
        this.log.unexpected(error);
    }

    private async record(
        event: WebhookEventRecord,
        result: Pick<
            RecordEventInput,
            "outcome" | "reason" | "diagnosis" | "details"
        >,
    ): Promise<void> {
        // A failed presentation is reported without claims.
        if (
            event.type !== WebhookEvent.PresentationResult ||
            event.payload.status !== SessionStatus.Completed ||
            !event.sessionId ||
            !(await this.accepted(event.tenantId, event.sessionId))
        ) {
            return;
        }
        await this.events.recordQuietly({
            ...result,
            tenantId: event.tenantId,
            type: "presentation.result_delivered",
            sessionId: event.sessionId,
            details: {
                presentationConfigId: event.scope.requestId,
                webhookEventId: event.id,
                target: event.target.kind,
                ...(event.target.kind === "endpoint"
                    ? { webhookEndpointId: event.target.endpointId }
                    : {}),
                ...result.details,
            },
        });
    }

    /**
     * Whether the verifier recorded the presentation; one of an
     * authorization of an issuance has its event on the issuance session.
     * Asks the register, not the session, which may be deleted by now.
     */
    private async accepted(
        tenantId: string,
        sessionId: string,
    ): Promise<boolean> {
        const accepted = await this.register.list(
            tenantId,
            { sessionId, type: ["presentation.accepted"] },
            1,
        );
        return accepted.length > 0;
    }
}
