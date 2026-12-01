interface TenantQueue {
    running: number;
    waiting: Array<() => void>;
}

/**
 * Runs at most `concurrency` deliveries of one tenant at a time and lets at
 * most `queueLimit` more wait; further ones are refused. Tenants do not wait
 * for each other.
 */
export class TenantDeliveryLimiter {
    private readonly queues = new Map<string, TenantQueue>();

    constructor(
        private readonly concurrency: number,
        private readonly queueLimit: number,
    ) {}

    /**
     * Runs `deliver` once the tenant has a free slot.
     * @returns false, without running it, when the tenant's queue is full
     */
    async run(
        tenantId: string,
        deliver: () => Promise<void>,
    ): Promise<boolean> {
        if (!(await this.acquire(tenantId))) return false;
        try {
            await deliver();
        } finally {
            this.release(tenantId);
        }
        return true;
    }

    private async acquire(tenantId: string): Promise<boolean> {
        let queue = this.queues.get(tenantId);
        if (!queue) {
            queue = { running: 0, waiting: [] };
            this.queues.set(tenantId, queue);
        }
        if (queue.running < this.concurrency) {
            queue.running++;
            return true;
        }
        if (queue.waiting.length >= this.queueLimit) return false;
        // release() hands its slot over, so running stays the same.
        await new Promise<void>((resolve) => queue.waiting.push(resolve));
        return true;
    }

    private release(tenantId: string): void {
        const queue = this.queues.get(tenantId);
        if (!queue) return;
        const next = queue.waiting.shift();
        if (next) {
            next();
            return;
        }
        queue.running--;
        if (queue.running === 0) this.queues.delete(tenantId);
    }
}
