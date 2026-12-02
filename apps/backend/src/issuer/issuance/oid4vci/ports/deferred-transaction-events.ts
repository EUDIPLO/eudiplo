import type { DeferredTransactionEvent } from "../domain/deferred-transaction-event.js";

/**
 * Reports changes of deferred transactions, for the webhooks that listen
 * for them. Called after the change was stored; `publish` never rejects, so
 * a failed report cannot undo or fail the change.
 */
export interface DeferredTransactionEvents {
    publish(event: DeferredTransactionEvent): Promise<void>;
}

export const DEFERRED_TRANSACTION_EVENTS = Symbol(
    "DEFERRED_TRANSACTION_EVENTS",
);

/** Reports nothing; the default of classes that tests construct directly. */
export const NO_DEFERRED_TRANSACTION_EVENTS: DeferredTransactionEvents = {
    publish: () => Promise.resolve(),
};
