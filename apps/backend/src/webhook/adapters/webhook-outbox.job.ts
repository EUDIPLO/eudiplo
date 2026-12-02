import {
    Inject,
    Injectable,
    type OnApplicationBootstrap,
} from "@nestjs/common";
import { Cron, CronExpression, SchedulerRegistry } from "@nestjs/schedule";
import { PinoLogger } from "nestjs-pino";
import { WebhookOutbox } from "../application/webhook-outbox.js";
import { WEBHOOK_SETTINGS, type WebhookSettings } from "../webhook-settings.js";

/**
 * Delivers due webhook events every `WEBHOOK_DELIVERY_INTERVAL` and deletes
 * events after `WEBHOOK_EVENT_RETENTION`. Runs on every instance; the
 * outbox's leases decide which instance sends an event.
 */
@Injectable()
export class WebhookOutboxJob implements OnApplicationBootstrap {
    private running = false;

    constructor(
        private readonly scheduler: SchedulerRegistry,
        @Inject(WebhookOutbox) private readonly outbox: WebhookOutbox,
        @Inject(WEBHOOK_SETTINGS) private readonly settings: WebhookSettings,
        private readonly logger: PinoLogger,
    ) {
        this.logger.setContext("WebhookOutboxJob");
    }

    onApplicationBootstrap(): void {
        const interval = setInterval(
            () => void this.deliverDue(),
            this.settings.deliveryIntervalMs,
        );
        interval.unref();
        this.scheduler.addInterval("deliverWebhookEvents", interval);
    }

    /** One run; a run that has not finished yet is not started twice. */
    async deliverDue(): Promise<void> {
        if (this.running) return;
        this.running = true;
        try {
            await this.outbox.deliverDue();
        } catch (error) {
            this.logger.warn(
                { error: error instanceof Error ? error.message : error },
                "Could not deliver the due webhook events",
            );
        } finally {
            this.running = false;
        }
    }

    @Cron(CronExpression.EVERY_HOUR)
    async deleteExpired(): Promise<void> {
        try {
            const deleted = await this.outbox.deleteExpired();
            if (deleted > 0) {
                this.logger.info(
                    { deleted },
                    "Deleted webhook events after their retention",
                );
            }
        } catch (error) {
            this.logger.warn(
                { error: error instanceof Error ? error.message : error },
                "Could not delete expired webhook events",
            );
        }
    }
}
