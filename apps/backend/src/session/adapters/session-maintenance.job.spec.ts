import { SchedulerRegistry } from "@nestjs/schedule";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CleanupSessions } from "../application/cleanup-sessions.js";
import { SessionMaintenanceJob } from "./session-maintenance.job.js";

describe("SessionMaintenanceJob", () => {
    afterEach(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
    });
    it("registers the same interval, cleans up once on bootstrap, and repeats", async () => {
        vi.useFakeTimers();
        const order: string[] = [];
        const addInterval = vi.fn(() => {
            order.push("schedule");
        });
        const cleanup = vi.fn(async () => {
            order.push("cleanup");
        });
        const job = new SessionMaintenanceJob(
            { addInterval } as unknown as SchedulerRegistry,
            { execute: cleanup } as unknown as CleanupSessions,
            { cleanupIntervalMs: 5000 },
        );
        await job.onApplicationBootstrap();
        expect(addInterval).toHaveBeenCalledWith(
            "tidyUpSessions",
            expect.anything(),
        );
        // Both intervals are scheduled before the first run.
        expect(order).toEqual(["schedule", "schedule", "cleanup"]);
        await vi.advanceTimersByTimeAsync(4999);
        expect(cleanup).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(cleanup).toHaveBeenCalledTimes(2);
    });
});

describe("SessionMaintenanceJob scheduled runs", () => {
    afterEach(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
    });

    function jobWith(execute: () => Promise<void>) {
        return new SessionMaintenanceJob(
            { addInterval: vi.fn() } as unknown as SchedulerRegistry,
            { execute } as unknown as CleanupSessions,
            { cleanupIntervalMs: 1000 },
        );
    }

    it("logs a failed scheduled run instead of leaving the rejection unhandled, and runs again", async () => {
        vi.useFakeTimers();
        const execute = vi
            .fn<() => Promise<void>>()
            .mockResolvedValueOnce(undefined)
            .mockRejectedValueOnce(new Error("database down"))
            .mockResolvedValue(undefined);
        const job = jobWith(execute);
        const logged = vi
            .spyOn(
                (job as unknown as { logger: { error: () => void } }).logger,
                "error",
            )
            .mockImplementation(() => undefined);
        const unhandled = vi.fn();
        process.on("unhandledRejection", unhandled);
        try {
            await job.onApplicationBootstrap();
            await vi.advanceTimersByTimeAsync(1000);
            expect(logged).toHaveBeenCalledWith(
                "Session cleanup failed: database down",
                expect.any(String),
            );
            await vi.advanceTimersByTimeAsync(1000);
            expect(execute).toHaveBeenCalledTimes(3);
            // Let a rejection that escaped reach the process handler.
            vi.useRealTimers();
            await new Promise((resolve) => setImmediate(resolve));
            expect(unhandled).not.toHaveBeenCalled();
        } finally {
            process.off("unhandledRejection", unhandled);
        }
    });

    it("fails the startup when the first run fails", async () => {
        const job = jobWith(() => Promise.reject(new Error("database down")));
        await expect(job.onApplicationBootstrap()).rejects.toThrow(
            "database down",
        );
    });

    it("skips a tick while the previous run is still in progress", async () => {
        vi.useFakeTimers();
        let finish: () => void = () => undefined;
        const execute = vi
            .fn<() => Promise<void>>()
            .mockResolvedValueOnce(undefined)
            .mockImplementationOnce(
                () =>
                    new Promise<void>((resolve) => {
                        finish = resolve;
                    }),
            )
            .mockResolvedValue(undefined);
        const job = jobWith(execute);
        await job.onApplicationBootstrap();
        await vi.advanceTimersByTimeAsync(1000);
        expect(execute).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(2000);
        expect(execute).toHaveBeenCalledTimes(2);
        finish();
        await vi.advanceTimersByTimeAsync(1000);
        expect(execute).toHaveBeenCalledTimes(3);
    });
});

describe("SessionMaintenanceJob expired claims", () => {
    afterEach(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
    });

    it("removes expired claims every minute between the full runs", async () => {
        vi.useFakeTimers();
        const addInterval = vi.fn();
        const execute = vi.fn(async () => undefined);
        const removeExpiredClaims = vi.fn(async () => undefined);
        const job = new SessionMaintenanceJob(
            { addInterval } as unknown as SchedulerRegistry,
            { execute, removeExpiredClaims } as unknown as CleanupSessions,
            { cleanupIntervalMs: 3_600_000 },
        );
        await job.onApplicationBootstrap();
        expect(addInterval).toHaveBeenCalledWith(
            "removeExpiredSessionClaims",
            expect.anything(),
        );
        await vi.advanceTimersByTimeAsync(59_999);
        expect(removeExpiredClaims).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(removeExpiredClaims).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(removeExpiredClaims).toHaveBeenCalledTimes(2);
        expect(execute).toHaveBeenCalledTimes(1);
    });

    it("logs a failed removal and tries again on the next tick", async () => {
        vi.useFakeTimers();
        const removeExpiredClaims = vi
            .fn<() => Promise<void>>()
            .mockRejectedValueOnce(new Error("database down"))
            .mockResolvedValue(undefined);
        const job = new SessionMaintenanceJob(
            { addInterval: vi.fn() } as unknown as SchedulerRegistry,
            {
                execute: async () => undefined,
                removeExpiredClaims,
            } as unknown as CleanupSessions,
            { cleanupIntervalMs: 3_600_000 },
        );
        const logged = vi
            .spyOn(
                (job as unknown as { logger: { error: () => void } }).logger,
                "error",
            )
            .mockImplementation(() => undefined);
        await job.onApplicationBootstrap();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(logged).toHaveBeenCalledWith(
            "Removing expired session claims failed: database down",
            expect.any(String),
        );
        await vi.advanceTimersByTimeAsync(60_000);
        expect(removeExpiredClaims).toHaveBeenCalledTimes(2);
    });

    it("skips a tick while the previous removal still runs", async () => {
        vi.useFakeTimers();
        let finish = () => {};
        const removeExpiredClaims = vi.fn(
            () =>
                new Promise<void>((resolve) => {
                    finish = resolve;
                }),
        );
        const job = new SessionMaintenanceJob(
            { addInterval: vi.fn() } as unknown as SchedulerRegistry,
            {
                execute: async () => undefined,
                removeExpiredClaims,
            } as unknown as CleanupSessions,
            { cleanupIntervalMs: 3_600_000 },
        );
        await job.onApplicationBootstrap();
        await vi.advanceTimersByTimeAsync(120_000);
        expect(removeExpiredClaims).toHaveBeenCalledTimes(1);
        finish();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(removeExpiredClaims).toHaveBeenCalledTimes(2);
    });
});
