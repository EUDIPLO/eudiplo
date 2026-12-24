import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-proto";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-proto";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { NodeSDK } from "@opentelemetry/sdk-node";
import {
    ATTR_SERVICE_NAME,
    ATTR_SERVICE_VERSION,
} from "@opentelemetry/semantic-conventions";
import { OtelLogLevelProcessor } from "./platform/observability/otel-log-level.js";
import {
    REDACTED_QUERY_PARAMETERS,
    redactSpanUrlPath,
} from "./platform/observability/redact-url.js";

/**
 * The query parameters @opentelemetry/instrumentation-http redacts by default
 * (not exported by the package).
 */
const DEFAULT_REDACTED_QUERY_PARAMETERS = [
    "sig",
    "Signature",
    "AWSAccessKeyId",
    "X-Goog-Signature",
    "X-Amz-Signature",
    "X-Amz-Credential",
    "X-Amz-Security-Token",
];

/**
 * OpenTelemetry SDK bootstrap — must be started BEFORE NestJS initializes.
 *
 * All three signals (metrics, traces, logs) are exported via OTLP to an
 * OpenTelemetry Collector. @opentelemetry/instrumentation-pino hands every log
 * line to this SDK, which exports the last ones on shutdown. Configure the
 * collector endpoint via:
 *
 *   OTEL_EXPORTER_OTLP_ENDPOINT  (default: http://localhost:4318)
 *
 * To disable OTel entirely (e.g. local dev without collector), set:
 *
 *   OTEL_SDK_DISABLED=true
 */
const otelSDK = new NodeSDK({
    resource: resourceFromAttributes({
        [ATTR_SERVICE_NAME]: process.env.OTEL_SERVICE_NAME || "eudiplo-backend",
        [ATTR_SERVICE_VERSION]: process.env.VERSION || "unknown",
    }),
    traceExporter: new OTLPTraceExporter(),
    metricReaders: [
        new PeriodicExportingMetricReader({
            exporter: new OTLPMetricExporter(),
            exportIntervalMillis: 30_000,
        }),
    ],
    logRecordProcessors: [
        new OtelLogLevelProcessor(
            new BatchLogRecordProcessor({
                exporter: new OTLPLogExporter(),
            }),
        ),
    ],
    instrumentations: [
        getNodeAutoInstrumentations({
            // fs instrumentation is very noisy and adds little value
            "@opentelemetry/instrumentation-fs": { enabled: false },
            // The only sender of logs, so OTEL_NODE_DISABLED_INSTRUMENTATIONS
            // and OTEL_NODE_ENABLED_INSTRUMENTATIONS must not turn it off.
            "@opentelemetry/instrumentation-pino": { enabled: true },
            // Enable HTTP metrics (server request duration, etc.)
            "@opentelemetry/instrumentation-http": {
                enabled: true,
                // Replaces the instrumentation's default list, so repeat it.
                redactedQueryParamsServer: [
                    ...DEFAULT_REDACTED_QUERY_PARAMETERS,
                    ...REDACTED_QUERY_PARAMETERS,
                ],
                // Wallet references in the path are bearer values as well.
                requestHook: redactSpanUrlPath,
            },
        }),
    ],
});

// Shut down by the backend's shutdown handler once the application has closed,
// so the spans and logs of the shutdown itself are exported too.
export { otelSDK };
