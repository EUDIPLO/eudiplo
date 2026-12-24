import {
    Inject,
    Injectable,
    type OnApplicationBootstrap,
} from "@nestjs/common";
import { SchedulerRegistry } from "@nestjs/schedule";
import { PinoLogger } from "nestjs-pino";
import { PublishCheckpoints } from "../application/publish-checkpoints.js";
import {
    CHECKPOINT_SETTINGS,
    type CheckpointSettings,
} from "../checkpoint-settings.js";

/**
 * Publishes checkpoints of the event registers at startup and every
 * `EVENT_CHECKPOINT_INTERVAL`, on every instance. Does nothing without a
 * checkpoint bucket. A failure is logged and never blocks the backend.
 */
@Injectable()
export class CheckpointJob implements OnApplicationBootstrap {
    private running = false;
    private keyLogged = false;

    constructor(
        private readonly scheduler: SchedulerRegistry,
        @Inject(PublishCheckpoints)
        private readonly checkpoints: PublishCheckpoints | null,
        @Inject(CHECKPOINT_SETTINGS)
        private readonly settings: CheckpointSettings | null,
        private readonly logger: PinoLogger,
    ) {
        this.logger.setContext("CheckpointJob");
    }

    onApplicationBootstrap(): void {
        if (!this.settings) return;
        const interval = setInterval(
            () => void this.publish(),
            this.settings.intervalMs,
        );
        interval.unref();
        this.scheduler.addInterval("publishEventCheckpoints", interval);
        void this.publish();
    }

    /** One run; a run that has not finished yet is not started twice. */
    async publish(): Promise<void> {
        if (!this.checkpoints || this.running) return;
        this.running = true;
        try {
            const { thumbprint, failed, rewritten } =
                await this.checkpoints.execute();
            if (!this.keyLogged) {
                this.keyLogged = true;
                this.logger.info(
                    { thumbprint },
                    `Event register checkpoints are signed with key ${thumbprint}`,
                );
            }
            for (const { tenantId, sequence } of rewritten) {
                this.logger.error(
                    { tenantId, sequence },
                    `The event register of tenant ${tenantId} was changed: event ${sequence} is no longer the one its last checkpoint attests`,
                );
            }
            if (failed.length > 0) {
                this.logger.error(
                    {
                        tenantIds: failed.map(({ tenantId }) => tenantId),
                        error: messageOf(failed[0].error),
                    },
                    `Could not store the event register checkpoints of ${failed.length} tenant(s), retrying at the next interval`,
                );
            }
        } catch (error) {
            this.logger.error(
                { error: messageOf(error) },
                "Could not publish the event register checkpoints",
            );
        } finally {
            this.running = false;
        }
    }
}

function messageOf(error: unknown): unknown {
    return error instanceof Error ? error.message : error;
}
