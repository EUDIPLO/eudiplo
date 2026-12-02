import { Injectable } from "@nestjs/common";
import { PinoLogger } from "nestjs-pino";
import type { WebhookDeliveryReporter } from "../ports/webhook-transport.js";

/** Logs failed attempts of the outbox; the transport logs their details. */
@Injectable()
export class PinoWebhookDeliveryReporter implements WebhookDeliveryReporter {
    constructor(private readonly logger: PinoLogger) {
        this.logger.setContext("WebhookOutbox");
    }

    failed(
        event: { id: string; tenantId: string; type: string },
        error: string,
        final: boolean,
    ): void {
        const fields = {
            eventId: event.id,
            tenantId: event.tenantId,
            type: event.type,
            error,
        };
        // The transport already logged the attempt with its details.
        if (final) {
            this.logger.warn(
                fields,
                "Webhook event not delivered within the retry window",
            );
        } else {
            this.logger.debug(
                fields,
                "Webhook event not delivered; it is retried",
            );
        }
    }

    unexpected(error: unknown): void {
        this.logger.error(
            { error: error instanceof Error ? error.message : error },
            "Webhook delivery stopped",
        );
    }
}
