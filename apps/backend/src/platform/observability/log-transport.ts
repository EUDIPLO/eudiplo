import { PinoLogger } from "nestjs-pino";
import {
    type DestinationStream,
    symbols,
    type TransportTargetOptions,
    transport,
} from "pino";

/** The parts of pino's worker-thread transport (thread-stream) used here. */
interface TransportStream {
    on?: (event: "error", listener: (error: unknown) => void) => unknown;
    once?: (event: "close", listener: () => void) => unknown;
    end?: () => void;
    /** Set once the worker exited. */
    closed?: boolean;
    worker?: { terminate: () => Promise<number> };
    /** Set on a pino multistream, which @opentelemetry/instrumentation-pino adds. */
    streams?: { stream?: TransportStream }[];
}

/**
 * How long a worker may take to write what it was given before it is
 * terminated anyway; below the shutdown's budget for stopping the logs.
 */
const STOP_DEADLINE_MS = 300;

let processDestination: DestinationStream | undefined;

/**
 * The destination of the process's logger, built on the first call. nestjs-pino
 * builds one logger per process, on first use, and keeps it; workers built for
 * a later application in the same process (as E2E tests create them) would
 * never be written to or stopped.
 */
export function logDestinationOnce(
    targets: TransportTargetOptions[],
): DestinationStream {
    processDestination ??= transport({ targets });
    return processDestination;
}

/** The worker-thread transports behind the logger's stream. */
function transportsOf(stream: TransportStream | undefined): TransportStream[] {
    if (!stream) return [];
    if (stream.worker) return [stream];
    return (stream.streams ?? []).flatMap((entry) =>
        transportsOf(entry.stream),
    );
}

/** Wait until `start` reports done or `deadlineMs` passed. */
async function within(
    deadlineMs: number,
    start: (done: () => void) => void,
): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await new Promise<void>((resolve) => {
        timer = setTimeout(resolve, deadlineMs);
        start(resolve);
    });
    clearTimeout(timer);
}

/**
 * Stop the logger's transport worker once it wrote its records.
 *
 * Without this, pino ends the transport on exit and waits up to 10 s for its
 * worker to close, as long as Docker waits before SIGKILL. The worker closes
 * once its targets wrote everything they were given, also an asynchronous
 * target such as `pino/file` or `pino-pretty`. Ending blocks the main thread
 * while the targets close (thread-stream caps that at 10 s), which takes
 * milliseconds for console and file. A worker that does not finish in time is
 * terminated, so that pino's exit hook finds nothing to wait for.
 *
 * Logs exported via OpenTelemetry do not pass this worker: the shutdown of the
 * SDK exports what it still holds.
 */
export async function stopLogTransport(
    deadlineMs = STOP_DEADLINE_MS,
): Promise<void> {
    const root = PinoLogger.root;
    if (!root) return;
    const stream = (root as unknown as Record<symbol, unknown>)[
        symbols.streamSym
    ] as TransportStream | undefined;
    await Promise.all(
        transportsOf(stream).map(async (transport) => {
            // An ended transport refuses later records with an error, a
            // terminated worker makes the stream emit one; nothing logs
            // anymore.
            transport.on?.("error", () => undefined);
            // end() hands over what is buffered; the transport emits close
            // once its worker exited after closing the targets. A second stop
            // waits for the same close.
            await within(deadlineMs, (done) => {
                if (transport.closed) return done();
                transport.once?.("close", done);
                transport.end?.();
            });
            if (!transport.closed) await transport.worker?.terminate();
        }),
    );
}
