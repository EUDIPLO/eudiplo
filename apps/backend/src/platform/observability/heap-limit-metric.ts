import { getHeapStatistics } from "node:v8";
import {
    Injectable,
    type OnModuleDestroy,
    type OnModuleInit,
} from "@nestjs/common";
import type { ObservableGauge, ObservableResult } from "@opentelemetry/api";
import { MetricService } from "nestjs-otel";

/**
 * The `eudiplo_heap_size_limit` gauge: the most the V8 heap of this process
 * may grow to (`--max-old-space-size`, or the default V8 derives from the
 * memory it sees). The runtime instrumentation reports heap use but not this
 * limit, which is what turns heap use into "how close to an out-of-memory
 * crash".
 */
@Injectable()
export class HeapLimitMetric implements OnModuleInit, OnModuleDestroy {
    private readonly gauge: ObservableGauge;
    private readonly callback = (result: ObservableResult) =>
        this.observe(result);

    constructor(metrics: MetricService) {
        // Exported to Prometheus as eudiplo_heap_size_limit_bytes, which the
        // HeapNearLimit alert in monitor/prometheus/rules/eudiplo.yml reads.
        this.gauge = metrics.getObservableGauge("eudiplo_heap_size_limit", {
            description: "Maximum size of the V8 heap of this process",
            unit: "By",
        });
    }

    onModuleInit(): void {
        this.gauge.addCallback(this.callback);
    }

    onModuleDestroy(): void {
        this.gauge.removeCallback(this.callback);
    }

    observe(result: ObservableResult): void {
        result.observe(getHeapStatistics().heap_size_limit);
    }
}
