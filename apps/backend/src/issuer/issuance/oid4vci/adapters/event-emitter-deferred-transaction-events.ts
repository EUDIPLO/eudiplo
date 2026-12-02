import { Logger } from "@nestjs/common";
import type { EventEmitter2 } from "@nestjs/event-emitter";
import {
    DEFERRED_TRANSACTION_CHANGED,
    type DeferredTransactionEvent,
} from "../domain/deferred-transaction-event.js";
import type { DeferredTransactionEvents } from "../ports/deferred-transaction-events.js";

/**
 * Publishes deferred transaction changes in-process, where the webhook
 * listener stores them in the webhook outbox. Waits for the listener, so the
 * event is stored before the wallet or the API caller gets its answer. An
 * error is logged: the change is stored already and must not fail.
 */
export class EventEmitterDeferredTransactionEvents
    implements DeferredTransactionEvents
{
    private readonly logger = new Logger(
        EventEmitterDeferredTransactionEvents.name,
    );

    constructor(private readonly events: Pick<EventEmitter2, "emitAsync">) {}

    async publish(event: DeferredTransactionEvent): Promise<void> {
        try {
            await this.events.emitAsync(DEFERRED_TRANSACTION_CHANGED, event);
        } catch (error) {
            this.logger.warn(
                `[${event.tenantId}] Could not publish ${event.change} of deferred transaction ${event.transactionId}: ${error instanceof Error ? error.message : String(error)}`,
            );
        }
    }
}
