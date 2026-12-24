import { afterEach, describe, expect, it, vi } from "vitest";
import type { PublishCheckpoints } from "../application/publish-checkpoints.js";
import { CheckpointJob } from "./checkpoint.job.js";

const done = { thumbprint: "kid", failed: [], rewritten: [] };

function setup(execute: PublishCheckpoints["execute"] | null) {
    const scheduler = { addInterval: vi.fn() };
    const logger = { setContext: vi.fn(), error: vi.fn(), info: vi.fn() };
    const job = new CheckpointJob(
        scheduler as never,
        execute && ({ execute } as never),
        execute && ({ intervalMs: 60_000 } as never),
        logger as never,
    );
    return { job, scheduler, logger };
}

describe("CheckpointJob", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("publishes at startup and every EVENT_CHECKPOINT_INTERVAL", async () => {
        vi.useFakeTimers();
        const execute = vi.fn().mockResolvedValue(done);
        const { job, scheduler, logger } = setup(execute);
        job.onApplicationBootstrap();

        expect(execute).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(execute).toHaveBeenCalledTimes(2);
        // The thumbprint to pin is logged once.
        expect(logger.info).toHaveBeenCalledTimes(1);
        expect(logger.info.mock.calls[0][1]).toContain("kid");
        clearInterval(scheduler.addInterval.mock.calls[0][1]);
    });

    it("does nothing without a bucket", () => {
        const { job, scheduler, logger } = setup(null);
        job.onApplicationBootstrap();
        expect(scheduler.addInterval).not.toHaveBeenCalled();
        expect(logger.error).not.toHaveBeenCalled();
    });

    it("does not start a run while one is still going", async () => {
        let finish!: (result: typeof done) => void;
        const execute = vi
            .fn()
            .mockImplementationOnce(
                () => new Promise((resolve) => (finish = resolve)),
            )
            .mockResolvedValue(done);
        const { job } = setup(execute);

        const first = job.publish();
        await job.publish();
        finish(done);
        await first;
        await job.publish();
        expect(execute).toHaveBeenCalledTimes(2);
    });

    it("logs failures as errors and runs again next time", async () => {
        const execute = vi
            .fn()
            .mockRejectedValueOnce(new Error("no key"))
            .mockResolvedValue({
                ...done,
                failed: [{ tenantId: "t1", error: new Error("no bucket") }],
                rewritten: [{ tenantId: "t2", sequence: 7 }],
            });
        const { job, logger } = setup(execute);
        await job.publish();
        await job.publish();
        expect(logger.error.mock.calls.map(([fields]) => fields)).toEqual([
            { error: "no key" },
            { tenantId: "t2", sequence: 7 },
            { tenantIds: ["t1"], error: "no bucket" },
        ]);
    });
});
