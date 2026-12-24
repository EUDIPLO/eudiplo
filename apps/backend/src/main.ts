// OpenTelemetry must be started before importing the application. NestJS and
// Express load Node's HTTP modules during their static import evaluation; once
// that has happened, the HTTP auto-instrumentation can no longer patch them.
let flushTelemetry: (() => Promise<void>) | undefined;
if (!process.env.DOC_GENERATE) {
    const { otelSDK } = await import("./tracing.js");
    otelSDK.start();
    flushTelemetry = () => otelSDK.shutdown();
}

// Registered before the application starts, so SIGTERM and SIGINT stop the
// backend during startup too; bootstrap attaches the application once it
// exists, so in-flight requests finish and provider shutdown hooks run.
const { Logger } = await import("@nestjs/common");
const { registerGracefulShutdown } = await import(
    "./platform/lifecycle/graceful-shutdown.js"
);
const { stopLogTransport } = await import(
    "./platform/observability/log-transport.js"
);
const shutdownLogger = new Logger("Shutdown");
const shutdown = registerGracefulShutdown({
    flushTelemetry,
    stopLogging: stopLogTransport,
    log: (message) => shutdownLogger.log(message),
    warn: (message, cause) =>
        shutdownLogger.warn(
            `${message}: ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
    error: (message, cause) =>
        shutdownLogger.error(
            message,
            cause instanceof Error ? cause.stack : String(cause),
        ),
    exit: (code) => process.exit(code),
});

const { bootstrap } = await import("./bootstrap.js");
try {
    await bootstrap({
        onApplicationCreated: (app) => shutdown.attach(() => app.close()),
    });
} catch (cause) {
    // Nest holds logs back until the application has its logger.
    Logger.flush();
    await shutdown.fail(cause);
}
