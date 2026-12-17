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

/** Framework scheduling only; use cases own maintenance policy and orchestration. */
@Injectable()
export class SessionMaintenanceJob implements OnApplicationBootstrap {
    private readonly logger = new Logger(SessionMaintenanceJob.name);
    /** A run in progress; the next tick is skipped instead of overlapping it. */
    private running = false;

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
