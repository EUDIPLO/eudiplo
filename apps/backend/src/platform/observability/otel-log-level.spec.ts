import type { LogRecordProcessor } from "@opentelemetry/sdk-logs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OtelLogLevelProcessor, setOtelLogLevel } from "./otel-log-level.js";

type LogRecord = Parameters<LogRecordProcessor["onEmit"]>[0];

function processor() {
    const next = {
        onEmit: vi.fn(),
        forceFlush: vi.fn(async () => undefined),
        shutdown: vi.fn(async () => undefined),
    };
    return { next, filter: new OtelLogLevelProcessor(next) };
}

describe("OtelLogLevelProcessor", () => {
    afterEach(() => setOtelLogLevel("trace"));

    it("hands on only records of the level and above", () => {
        const { next, filter } = processor();
        setOtelLogLevel("warn");

        for (const severityNumber of [5, 9, 13, 17, 21]) {
            filter.onEmit({ severityNumber } as LogRecord);
        }

        expect(next.onEmit.mock.calls.map(([r]) => r.severityNumber)).toEqual([
            13, 17, 21,
        ]);
    });

    it("hands on a record without a severity", () => {
        const { next, filter } = processor();
        setOtelLogLevel("fatal");

        filter.onEmit({} as LogRecord);

        expect(next.onEmit).toHaveBeenCalledOnce();
    });

    it("flushes and shuts down the processor behind it", async () => {
        const { next, filter } = processor();

        await filter.forceFlush();
        await filter.shutdown();

        expect(next.forceFlush).toHaveBeenCalledOnce();
        expect(next.shutdown).toHaveBeenCalledOnce();
    });
});
