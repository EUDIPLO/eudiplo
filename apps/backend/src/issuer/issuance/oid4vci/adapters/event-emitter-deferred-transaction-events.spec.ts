import { describe, expect, it, vi } from "vitest";
import { DEFERRED_TRANSACTION_CHANGED } from "../domain/deferred-transaction-event.js";
import { EventEmitterDeferredTransactionEvents } from "./event-emitter-deferred-transaction-events.js";

const event = {
    tenantId: "tenant-1",
    sessionId: "session-1",
    transactionId: "tx-1",
    credentialConfigurationId: "pid",
    change: "pending" as const,
    changedAt: new Date(),
};

describe("EventEmitterDeferredTransactionEvents", () => {
    it("settles only after the listeners of the change settled", async () => {
        let finish: () => void = () => undefined;
        const listeners = new Promise<unknown[]>((resolve) => {
            finish = () => resolve([]);
        });
        const emitAsync = vi.fn(() => listeners);
        let settled = false;
        const publishing = new EventEmitterDeferredTransactionEvents({
            emitAsync,
        } as never)
            .publish(event)
            .then(() => {
                settled = true;
            });
        await new Promise((resolve) => setImmediate(resolve));
        expect(emitAsync).toHaveBeenCalledWith(
            DEFERRED_TRANSACTION_CHANGED,
            event,
        );
        expect(settled).toBe(false);
        finish();
        await publishing;
        expect(settled).toBe(true);
    });

    it("never rejects, since the change is stored already", async () => {
        const emitAsync = vi.fn(async () => {
            throw new Error("listener failed");
        });
        await expect(
            new EventEmitterDeferredTransactionEvents({
                emitAsync,
            } as never).publish(event),
        ).resolves.toBeUndefined();
    });
});
