import { type Context, SeverityNumber } from "@opentelemetry/api";
import type { LogRecordProcessor } from "@opentelemetry/sdk-logs";
import type { Level } from "pino";

const SEVERITY_NUMBERS: Record<Level, SeverityNumber> = {
    trace: SeverityNumber.TRACE,
    debug: SeverityNumber.DEBUG,
    info: SeverityNumber.INFO,
    warn: SeverityNumber.WARN,
    error: SeverityNumber.ERROR,
    fatal: SeverityNumber.FATAL,
};

let minimumSeverity = SeverityNumber.UNSPECIFIED;

/**
 * Export only log records of `level` and above. `tracing.ts` starts the SDK
 * before the configuration is read, so the logger sets the level later.
 */
export function setOtelLogLevel(level: Level): void {
    minimumSeverity = SEVERITY_NUMBERS[level];
}

/**
 * Hands a log record on when it reaches the level of {@link setOtelLogLevel}.
 * The logger itself runs at the lower one of `LOG_LEVEL` and `LOG_OTEL_LEVEL`,
 * so it also emits records that are meant for the console only.
 */
export class OtelLogLevelProcessor implements LogRecordProcessor {
    constructor(private readonly next: LogRecordProcessor) {}

    onEmit(
        record: Parameters<LogRecordProcessor["onEmit"]>[0],
        context?: Context,
    ): void {
        const severity = record.severityNumber;
        if (!severity || severity >= minimumSeverity) {
            this.next.onEmit(record, context);
        }
    }

    forceFlush(
        options?: Parameters<LogRecordProcessor["forceFlush"]>[0],
    ): Promise<void> {
        return this.next.forceFlush(options);
    }

    shutdown(): Promise<void> {
        return this.next.shutdown();
    }
}
