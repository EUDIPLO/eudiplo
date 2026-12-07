import { describe, expect, it, vi } from "vitest";
import { WebhookOutboxJob } from "./webhook-outbox.job.js";

function setup(outbox: { deliverDue: any; deleteExpired: any }) {
    const scheduler = { addInterval: vi.fn() };
    const logger = { setContext: vi.fn(), warn: vi.fn(), info: vi.fn() };
    const job = new WebhookOutboxJob(
        scheduler as never,
        outbox as never,
        { deliveryIntervalMs: 5000, retryWindowMs: 1, retentionMs: 1 },
        logger as never,
    );
    return { job, scheduler, logger };
}

describe("WebhookOutboxJob", () => {
    it("delivers due events every WEBHOOK_DELIVERY_INTERVAL", async () => {
        vi.useFakeTimers();
        const deliverDue = vi.fn().mockResolvedValue(0);
        const { job, scheduler } = setup({
            deliverDue,
            deleteExpired: vi.fn(),
        });
        job.onApplicationBootstrap();

        expect(scheduler.addInterval).toHaveBeenCalledWith(
            "deliverWebhookEvents",
            expect.anything(),
        );
        await vi.advanceTimersByTimeAsync(4999);
        expect(deliverDue).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(deliverDue).toHaveBeenCalledTimes(1);
        clearInterval(scheduler.addInterval.mock.calls[0][1]);
        vi.useRealTimers();
    });

    it("does not start a run while one is still going", async () => {
        let finish!: () => void;
        const deliverDue = vi
            .fn()
            .mockImplementationOnce(
                () => new Promise<void>((resolve) => (finish = resolve)),
            )
            .mockResolvedValue(0);
        const { job } = setup({ deliverDue, deleteExpired: vi.fn() });

        const first = job.deliverDue();
        await job.deliverDue();
        finish();
        await first;
        await job.deliverDue();

        expect(deliverDue).toHaveBeenCalledTimes(2);
    });

    it("logs a failed run and runs again next time", async () => {
        const deliverDue = vi
            .fn()
            .mockRejectedValueOnce(new Error("db down"))
            .mockResolvedValue(0);
        const { job, logger } = setup({ deliverDue, deleteExpired: vi.fn() });

        await job.deliverDue();
        await job.deliverDue();

        expect(logger.warn).toHaveBeenCalledWith(
            { error: "db down" },
            "Could not deliver the due webhook events",
        );
        expect(deliverDue).toHaveBeenCalledTimes(2);
    });

    it("logs deleted events only when there were some", async () => {
        const deleteExpired = vi
            .fn()
            .mockResolvedValueOnce(0)
            .mockResolvedValueOnce(3);
        const { job, logger } = setup({ deliverDue: vi.fn(), deleteExpired });

        await job.deleteExpired();
        expect(logger.info).not.toHaveBeenCalled();
        await job.deleteExpired();
        expect(logger.info).toHaveBeenCalledWith(
            { deleted: 3 },
            "Deleted webhook events after their retention",
        );
    });
});
