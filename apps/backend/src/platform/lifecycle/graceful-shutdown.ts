/** The signals that stop the backend: `docker stop`, Kubernetes, systemd and Ctrl+C. */
const SHUTDOWN_SIGNALS = ["SIGTERM", "SIGINT"] as const;

/**
 * How long the application may take to close. Docker sends SIGKILL 10 s after
 * SIGTERM by default; the three budgets together stay below that.
 */
const APPLICATION_CLOSE_TIMEOUT_MS = 7_000;

/** How long the last telemetry export may take after the application closed. */
const TELEMETRY_FLUSH_TIMEOUT_MS = 1_500;

/** How long handing the last log records to the log transport may take. */
const LOG_STOP_TIMEOUT_MS = 500;

export interface GracefulShutdownOptions {
    /** Exports what OpenTelemetry still holds, once the application closed. */
    flushTelemetry?: () => Promise<void>;
    /**
     * Stops the log transport right before exiting, so that exiting does not
     * wait for it. Called after the last log line of the shutdown.
     */
    stopLogging?: () => Promise<void>;
    log: (message: string) => void;
    /** A telemetry flush that failed, e.g. without a reachable collector. */
    warn: (message: string, cause?: unknown) => void;
    error: (message: string, cause?: unknown) => void;
    exit: (code: number) => void;
    /** Where the signal handlers are registered; the process by default. */
    signals?: Pick<NodeJS.EventEmitter, "on">;
    closeTimeoutMs?: number;
    telemetryTimeoutMs?: number;
    logStopTimeoutMs?: number;
}

/**
 * Stop the backend on SIGTERM or SIGINT: close the application, so in-flight
 * requests finish and the shutdown hooks of its providers run, then flush
 * telemetry and exit. Each step is bounded, so a hanging one cannot keep the
 * process alive; a second signal stops the log transport and exits with 1.
 *
 * The backend runs as PID 1 in its container, where a signal without a
 * handler is ignored, so the handlers are registered before the application
 * starts. A signal before an application is attached (during migrations,
 * the config import or a database that does not answer) only flushes
 * telemetry and exits.
 */
export function registerGracefulShutdown(options: GracefulShutdownOptions): {
    /** Close this application on the next signal: lifecycle hooks, HTTP server, database. */
    attach: (close: () => Promise<void>) => void;
    /** Stop after a failed start: log the cause, export telemetry, exit with 1. */
    fail: (cause: unknown) => Promise<void>;
} {
    const target = options.signals ?? process;
    let shuttingDown = false;
    let close: (() => Promise<void>) | undefined;

    /**
     * Stop the log transport and exit. Nothing is logged after the transport
     * stopped; a failure only costs log records, so it never keeps the
     * process from exiting.
     */
    const exit = async (code: number): Promise<void> => {
        if (options.stopLogging) {
            try {
                await withTimeout(
                    options.stopLogging(),
                    options.logStopTimeoutMs ?? LOG_STOP_TIMEOUT_MS,
                    "Stopping the log transport",
                );
            } catch {
                // Records not yet written are lost.
            }
        }
        options.exit(code);
    };

    const flushTelemetry = async (): Promise<void> => {
        if (!options.flushTelemetry) return;
        try {
            await withTimeout(
                options.flushTelemetry(),
                options.telemetryTimeoutMs ?? TELEMETRY_FLUSH_TIMEOUT_MS,
                "Flushing telemetry",
            );
        } catch (cause) {
            // Lost telemetry does not make the shutdown fail.
            options.warn("Telemetry was not flushed", cause);
        }
    };

    const shutdown = async (signal: string): Promise<void> => {
        if (shuttingDown) {
            options.log(`Received ${signal} again, exiting immediately`);
            await exit(1);
            return;
        }
        shuttingDown = true;
        options.log(`Received ${signal}, shutting down`);

        let code = 0;
        if (close) {
            try {
                await withTimeout(
                    close(),
                    options.closeTimeoutMs ?? APPLICATION_CLOSE_TIMEOUT_MS,
                    "Closing the application",
                );
                options.log("Application closed");
            } catch (cause) {
                code = 1;
                options.error("Application did not close cleanly", cause);
            }
        }

        await flushTelemetry();
        await exit(code);
    };

    for (const signal of SHUTDOWN_SIGNALS) {
        target.on(signal, () => void shutdown(signal));
    }

    return {
        attach: (closeApplication) => {
            close = closeApplication;
        },
        fail: async (cause) => {
            // A signal during startup can make it fail; that shutdown goes on.
            if (shuttingDown) return;
            shuttingDown = true;
            options.error("The backend did not start", cause);
            await flushTelemetry();
            await exit(1);
        },
    };
}

async function withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    what: string,
): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
            () => reject(new Error(`${what} took longer than ${timeoutMs} ms`)),
            timeoutMs,
        );
    });
    try {
        return await Promise.race([promise, timeout]);
    } finally {
        clearTimeout(timer);
    }
}
