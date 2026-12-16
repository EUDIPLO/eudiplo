import { PinoLogger } from "nestjs-pino";
import { symbols } from "pino";

/** The parts of pino's worker-thread transport (thread-stream) used here. */
interface TransportStream {
    on?: (event: "error", listener: (error: unknown) => void) => unknown;
    flush?: (callback: (error?: Error) => void) => void;
    worker?: { terminate: () => Promise<number> };
    /** Set on a pino multistream, which @opentelemetry/instrumentation-pino adds. */
    streams?: { stream?: TransportStream }[];
}

/**
 * How long a worker may take to write what it was given before it is
 * terminated anyway; below the shutdown's budget for stopping the logs.
 */
const FLUSH_DEADLINE_MS = 300;

/** The worker-thread transports behind the logger's stream. */
function transportsOf(stream: TransportStream | undefined): TransportStream[] {
    if (!stream) return [];
    if (stream.worker) return [stream];
    return (stream.streams ?? []).flatMap((entry) =>
        transportsOf(entry.stream),
    );
}

/**
 * Stop pino's transport worker once its buffered records were handed to it.
 *
 * On exit, pino ends the transport synchronously and waits up to 10 s for the
 * worker to close. The OpenTelemetry log target closes by exporting its last
 * batch, which an unreachable collector holds for the exporter's full
 * timeout, so without this a stop would not fit Docker's 10 s before SIGKILL.
 * The last OpenTelemetry log batch may be lost; console and file targets have
 * written what they were given.
 */
export async function stopLogTransport(
    flushDeadlineMs = FLUSH_DEADLINE_MS,
): Promise<void> {
    const root = PinoLogger.root;
    if (!root) return;
    const stream = (root as unknown as Record<symbol, unknown>)[
        symbols.streamSym
    ] as TransportStream | undefined;
    await Promise.all(
        transportsOf(stream).map(async (transport) => {
            // The terminated worker makes the stream emit an error; nothing
            // logs anymore.
            transport.on?.("error", () => undefined);
            // A multistream does not pass flush() on: flush each transport,
            // which waits until its worker has written what it was given.
            // A worker that does not answer in time is terminated anyway, so
            // that pino's exit hook finds nothing to wait for.
            let timer: NodeJS.Timeout | undefined;
            await new Promise<void>((resolve) => {
                timer = setTimeout(resolve, flushDeadlineMs);
                if (transport.flush) transport.flush(() => resolve());
                else resolve();
            });
            clearTimeout(timer);
            await transport.worker?.terminate();
        }),
    );
}
