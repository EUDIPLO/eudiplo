import { describe, expect, it } from "vitest";
import { TenantDeliveryLimiter } from "./tenant-delivery-limiter.js";

/** A delivery that runs until the test finishes it. */
function held() {
    let finish!: () => void;
    let fail!: (error: Error) => void;
    let started = false;
    const deliver = () =>
        new Promise<void>((resolve, reject) => {
            started = true;
            finish = resolve;
            fail = reject;
        });
    return {
        deliver,
        started: () => started,
        finish: () => finish(),
        fail: (error: Error) => fail(error),
    };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("TenantDeliveryLimiter", () => {
    it("runs at most the given number of a tenant's deliveries at a time", async () => {
        const limiter = new TenantDeliveryLimiter(2, 10);
        const deliveries = [held(), held(), held()];
        const runs = deliveries.map((d) => limiter.run("t1", d.deliver));
        await tick();

        expect(deliveries.map((d) => d.started())).toEqual([true, true, false]);
        deliveries[0].finish();
        await tick();
        expect(deliveries[2].started()).toBe(true);

        deliveries[1].finish();
        deliveries[2].finish();
        expect(await Promise.all(runs)).toEqual([true, true, true]);
    });

    it("does not let one tenant's deliveries hold up another tenant", async () => {
        const limiter = new TenantDeliveryLimiter(1, 10);
        const slow = [held(), held()];
        const runs = slow.map((d) => limiter.run("t1", d.deliver));
        const other = held();
        const otherRun = limiter.run("t2", other.deliver);
        await tick();

        expect(other.started()).toBe(true);
        expect(slow[1].started()).toBe(false);

        other.finish();
        for (const d of slow) {
            d.finish();
            await tick();
        }
        await Promise.all([...runs, otherRun]);
    });

    it("refuses a delivery when the tenant's queue is full, without running it", async () => {
        const limiter = new TenantDeliveryLimiter(1, 1);
        const running = held();
        const waiting = held();
        const refused = held();
        const runs = [
            limiter.run("t1", running.deliver),
            limiter.run("t1", waiting.deliver),
        ];
        await tick();

        expect(await limiter.run("t1", refused.deliver)).toBe(false);
        expect(refused.started()).toBe(false);

        running.finish();
        await tick();
        waiting.finish();
        expect(await Promise.all(runs)).toEqual([true, true]);
    });

    it("frees the slot of a delivery that failed", async () => {
        const limiter = new TenantDeliveryLimiter(1, 1);
        const failing = held();
        const next = held();
        const failed = limiter.run("t1", failing.deliver);
        const queued = limiter.run("t1", next.deliver);
        await tick();

        failing.fail(new Error("unreachable"));
        await expect(failed).rejects.toThrow("unreachable");
        await tick();
        expect(next.started()).toBe(true);
        next.finish();
        expect(await queued).toBe(true);
    });
});
