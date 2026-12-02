import { Injectable, Logger } from "@nestjs/common";
import { Interval } from "@nestjs/schedule";
import { StatusListPublicationService } from "../status-list-publication.service.js";

/** How often lists are renewed and failed pushes retried. */
const SWEEP_INTERVAL_MS = 15_000;

/**
 * Runs {@link StatusListPublicationService.sweep}: renews the tokens of
 * published lists before they expire and retries failed pushes once their
 * backoff is over. Pushes after a signing do not wait for it.
 */
@Injectable()
export class StatusListPublicationJob {
    private readonly logger = new Logger(StatusListPublicationJob.name);
    private running = false;

    constructor(private readonly publication: StatusListPublicationService) {}

    @Interval(SWEEP_INTERVAL_MS)
    async run(): Promise<void> {
        // A slow target must not make sweeps pile up.
        if (this.running) return;
        this.running = true;
        try {
            await this.publication.sweep();
        } catch (error) {
            this.logger.error(
                `Status list publication sweep failed: ${error instanceof Error ? error.message : String(error)}`,
            );
        } finally {
            this.running = false;
        }
    }
}
