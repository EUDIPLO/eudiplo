import {
    Inject,
    Injectable,
    Logger,
    type OnApplicationBootstrap,
} from "@nestjs/common";
import { SchedulerRegistry } from "@nestjs/schedule";
import { CleanupSessions } from "../application/cleanup-sessions.js";

export const SESSION_MAINTENANCE_SETTINGS = Symbol(
    "SESSION_MAINTENANCE_SETTINGS",
);
export interface SessionMaintenanceSettings {
    cleanupIntervalMs: number;
}

/** How often {@link CleanupSessions.removeExpiredClaims} runs: every minute. */
const EXPIRED_CLAIMS_INTERVAL_MS = 60_000;

/** Framework scheduling only; use cases own maintenance policy and orchestration. */
@Injectable()
export class SessionMaintenanceJob implements OnApplicationBootstrap {
    private readonly logger = new Logger(SessionMaintenanceJob.name);
    /** A run in progress; the next tick is skipped instead of overlapping it. */
    private running = false;
    /** The same for the removal of expired claims. */
    private removingClaims = false;

    constructor(
        private readonly scheduler: SchedulerRegistry,
        private readonly cleanup: CleanupSessions,
        @Inject(SESSION_MAINTENANCE_SETTINGS)
        private readonly settings: SessionMaintenanceSettings,
    ) {}

    async onApplicationBootstrap(): Promise<void> {
        const interval = setInterval(() => {
            void this.runScheduled();
        }, this.settings.cleanupIntervalMs);
        this.scheduler.addInterval("tidyUpSessions", interval);
        const claims = setInterval(() => {
            void this.removeExpiredClaims();
        }, EXPIRED_CLAIMS_INTERVAL_MS);
        this.scheduler.addInterval("removeExpiredSessionClaims", claims);
        // A failure of the first run fails the startup, as before.
        await this.run();
    }

    /**
     * A scheduled run. Its error is logged: unhandled, it would end the
     * process, and the next tick tries again.
     */
    private async runScheduled(): Promise<void> {
        try {
            await this.run();
        } catch (error) {
            this.logger.error(
                `Session cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
                error instanceof Error ? error.stack : undefined,
            );
        }
    }

    /**
     * Removes claims whose session set an earlier end, between the runs of
     * the full maintenance. Its error is logged; the next tick tries again.
     */
    private async removeExpiredClaims(): Promise<void> {
        if (this.removingClaims) return;
        this.removingClaims = true;
        try {
            await this.cleanup.removeExpiredClaims();
        } catch (error) {
            this.logger.error(
                `Removing expired session claims failed: ${error instanceof Error ? error.message : String(error)}`,
                error instanceof Error ? error.stack : undefined,
            );
        } finally {
            this.removingClaims = false;
        }
    }

    private async run(): Promise<void> {
        if (this.running) return;
        this.running = true;
        try {
            await this.cleanup.execute();
        } finally {
            this.running = false;
        }
    }
}
