import { getHeapStatistics } from "node:v8";
import type { MetricService } from "nestjs-otel";
import { describe, expect, it, vi } from "vitest";
import { HeapLimitMetric } from "./heap-limit-metric.js";

describe("HeapLimitMetric", () => {
    it("registers a gauge in bytes that reports the limit, and unregisters it on shutdown", () => {
        const addCallback = vi.fn();
        const removeCallback = vi.fn();
        const getObservableGauge = vi.fn(() => ({
            addCallback,
            removeCallback,
        }));
        const metric = new HeapLimitMetric({
            getObservableGauge,
        } as unknown as MetricService);

        expect(getObservableGauge).toHaveBeenCalledExactlyOnceWith(
            "eudiplo_heap_size_limit",
            {
                description: "Maximum size of the V8 heap of this process",
                unit: "By",
            },
        );
        metric.onModuleInit();
        expect(addCallback).toHaveBeenCalledOnce();
        const observe = vi.fn();
        addCallback.mock.calls[0][0]({ observe });
        expect(observe).toHaveBeenCalledExactlyOnceWith(
            getHeapStatistics().heap_size_limit,
        );
        metric.onModuleDestroy();
        expect(removeCallback).toHaveBeenCalledWith(
            addCallback.mock.calls[0][0],
        );
    });
});
