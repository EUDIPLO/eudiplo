import { PinoLogger } from "nestjs-pino";
import {
    type DestinationStream,
    type Level,
    multistream,
    symbols,
    type TransportTargetOptions,
    transport,
} from "pino";

/** The parts of pino's worker-thread transport (thread-stream) used here. */
interface TransportStream {
    on?: (event: "error", listener: (error: unknown) => void) => unknown;
    once?: (event: "close", listener: () => void) => unknown;
    flush?: (callback: (error?: Error) => void) => void;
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

/**
 * Transports whose targets may take long to close, such as an exporter to a
 * collector that does not answer: a stop does not wait for them to close.
 */
const transportsNotWaitedFor = new WeakSet<object>();

/** Let a stop terminate this transport instead of waiting for it to close. */
export function terminateOnStop<T extends object>(transport: T): T {
    transportsNotWaitedFor.add(transport);
    return transport;
}

/** Where the logs go, by how a shutdown stops them. */
export interface LogTargets {
    /** Console and file: written completely before the backend exits. */
    local: TransportTargetOptions[];
    /** OpenTelemetry: the last batch may be lost when the backend exits. */
    remote: TransportTargetOptions[];
    /** The logger's level; each target filters by its own level too. */
    level: Level;
}

/**
 * The logger's destination: the local targets in one worker transport and the
 * remote ones in another, so that a shutdown can wait until the local targets
 * wrote everything without waiting for a remote one to close.
 */
export function createLogDestination(targets: LogTargets): DestinationStream {
    const local = transport({ targets: targets.local });
    if (targets.remote.length === 0) return local;
    const remote = terminateOnStop(transport({ targets: targets.remote }));
    return multistream([
        { level: targets.level, stream: local },
        { level: targets.level, stream: remote },
    ]);
}

let processDestination: DestinationStream | undefined;

/**
 * The destination of the process's logger, built on the first call. nestjs-pino
 * builds one logger per process, on first use, and keeps it; workers built for
 * a later application in the same process (as E2E tests create them) would
 * never be written to or stopped.
 */
export function logDestinationOnce(targets: LogTargets): DestinationStream {
    processDestination ??= createLogDestination(targets);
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
 * Stop pino's transport workers once they wrote their records.
 *
 * Without this, pino ends each transport on exit and waits up to 10 s for its
 * worker to close. The OpenTelemetry target closes by exporting its last
 * batch, which an unreachable collector holds for the exporter's full
 * timeout, so a stop would not fit Docker's 10 s before SIGKILL.
 *
 * So a transport marked with `terminateOnStop` is flushed, which only waits
 * until its worker read the records, and then terminated: its last batch may
 * be lost. Any other transport is ended: its worker closes once its targets
 * wrote everything they were given, also an asynchronous target such as
 * `pino/file` or `pino-pretty`, whose writes a flush does not wait for.
 * Ending blocks the main thread while the targets close (thread-stream caps
 * that at 10 s), which for console and file takes milliseconds, so they stay
 * apart from the OpenTelemetry target. A worker that does not finish in time
 * is terminated anyway, so that pino's exit hook finds nothing to wait for.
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
            if (transportsNotWaitedFor.has(transport)) {
                // A multistream does not pass flush() on: flush each
                // transport.
                await within(deadlineMs, (done) => {
                    if (transport.flush) transport.flush(() => done());
                    else done();
                });
            } else {
                // end() hands over what is buffered; the transport emits
                // close once its worker exited after closing the targets.
                // A second stop waits for the same close.
                await within(deadlineMs, (done) => {
                    if (transport.closed) return done();
                    transport.once?.("close", done);
                    transport.end?.();
                });
                if (transport.closed) return;
            }
            await transport.worker?.terminate();
        }),
    );
}
