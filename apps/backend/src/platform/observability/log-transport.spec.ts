import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PinoLogger } from "nestjs-pino";
import { multistream, pino, symbols, transport } from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    createLogDestination,
    logDestinationOnce,
    stopLogTransport,
    terminateOnStop,
} from "./log-transport.js";

const writable = PinoLogger as unknown as { root: unknown };
const original = writable.root;

/** A transport that a stop flushes and terminates. */
function fakeTransport(steps: string[], name: string) {
    return terminateOnStop({
        on: vi.fn(),
        flush: vi.fn((callback: () => void) => {
            steps.push(`flush ${name}`);
            setTimeout(callback, 5);
        }),
        worker: {
            terminate: vi.fn(async () => {
                steps.push(`terminate ${name}`);
                return 1;
            }),
        },
    });
}

/** The parts of a real worker transport the tests wait for. */
function workerOf(stream: unknown) {
    return (stream as { worker: { exited?: boolean } }).worker;
}

const NEVER_CLOSING_TARGET = fileURLToPath(
    new URL("./fixtures/never-closing-target.mjs", import.meta.url),
);

function tempFile(): string {
    return join(mkdtempSync(join(tmpdir(), "log-transport-")), "out.log");
}

describe("stopLogTransport", () => {
    afterEach(() => {
        writable.root = original;
    });

    it("flushes and then terminates each worker transport behind a multistream", async () => {
        const steps: string[] = [];
        const transport = fakeTransport(steps, "workers");
        writable.root = {
            [symbols.streamSym]: {
                streams: [
                    // @opentelemetry/instrumentation-pino's in-process stream.
                    { stream: { write: vi.fn() } },
                    { stream: transport },
                ],
            },
        };

        await stopLogTransport();

        expect(steps).toEqual(["flush workers", "terminate workers"]);
        // The stream's error from the terminated worker is not unhandled.
        expect(transport.on).toHaveBeenCalledWith(
            "error",
            expect.any(Function),
        );
    });

    it("stops a transport that is the logger's stream itself", async () => {
        const steps: string[] = [];
        writable.root = {
            [symbols.streamSym]: fakeTransport(steps, "direct"),
        };

        await stopLogTransport();

        expect(steps).toEqual(["flush direct", "terminate direct"]);
    });

    it("ends a transport not marked to terminate and waits until it closed", async () => {
        const steps: string[] = [];
        const closeListeners: (() => void)[] = [];
        const local = {
            closed: false,
            on: vi.fn(),
            once: (_: "close", listener: () => void) =>
                closeListeners.push(listener),
            end: vi.fn(() => {
                steps.push("end");
                setTimeout(() => {
                    steps.push("closed");
                    local.closed = true;
                    for (const listener of closeListeners) listener();
                }, 5);
            }),
            flush: vi.fn(),
            worker: { terminate: vi.fn(async () => 1) },
        };
        writable.root = {
            [symbols.streamSym]: { streams: [{ stream: local }] },
        };

        await Promise.all([stopLogTransport(), stopLogTransport()]);
        steps.push("stopped");
        await stopLogTransport();

        // Both stops resolve only once the transport closed.
        expect(steps.filter((step) => step !== "end")).toEqual([
            "closed",
            "stopped",
        ]);
        expect(local.end).toHaveBeenCalled();
        expect(local.flush).not.toHaveBeenCalled();
        expect(local.worker.terminate).not.toHaveBeenCalled();
        expect(local.on).toHaveBeenCalledWith("error", expect.any(Function));
    });

    // Covers a close that does not come in time without blocking; a real
    // thread-stream blocks inside end() while its targets close.
    it("terminates a transport whose close does not come in time", async () => {
        const stuck = {
            once: vi.fn(),
            end: vi.fn(),
            worker: { terminate: vi.fn(async () => 1) },
        };
        writable.root = { [symbols.streamSym]: stuck };

        await stopLogTransport(20);

        expect(stuck.end).toHaveBeenCalledOnce();
        expect(stuck.worker.terminate).toHaveBeenCalledOnce();
    });

    it("terminates a transport whose flush fails, and one without flush", async () => {
        const failing = terminateOnStop({
            flush: (callback: (error?: Error) => void) =>
                callback(new Error("flush failed")),
            worker: { terminate: vi.fn(async () => 1) },
        });
        const noFlush = terminateOnStop({
            worker: { terminate: vi.fn(async () => 1) },
        });
        writable.root = {
            [symbols.streamSym]: {
                streams: [{ stream: failing }, { stream: noFlush }],
            },
        };

        await stopLogTransport();

        expect(failing.worker.terminate).toHaveBeenCalledOnce();
        expect(noFlush.worker.terminate).toHaveBeenCalledOnce();
    });

    it("terminates a transport whose flush never answers", async () => {
        const hanging = terminateOnStop({
            flush: () => undefined,
            worker: { terminate: vi.fn(async () => 1) },
        });
        writable.root = { [symbols.streamSym]: hanging };

        await stopLogTransport(20);

        expect(hanging.worker.terminate).toHaveBeenCalledOnce();
    });

    // Pins the pino and thread-stream internals the stop relies on, so an
    // upgrade that changes them fails here instead of in a slow shutdown.
    // pino/file writes asynchronously: a flush answers before the file holds
    // the record, so only ending the transport makes this deterministic.
    it.each([
        ["the logger's stream", false],
        ["a multistream entry", true],
    ])(
        "writes the records and stops a real worker transport as %s",
        async (_, wrapped) => {
            const destination = tempFile();
            const worker = transport({
                targets: [{ target: "pino/file", options: { destination } }],
            });
            await new Promise((resolve) => worker.once("ready", resolve));
            const logger = pino(
                {},
                wrapped ? multistream([{ stream: worker }]) : worker,
            );
            writable.root = logger;
            const errors: unknown[] = [];
            const onError = (error: unknown) => errors.push(error);
            process.on("uncaughtException", onError);
            try {
                logger.info("last line before exit");
                // A second signal stops the logs while the first one does.
                await Promise.all([stopLogTransport(), stopLogTransport()]);

                expect(readFileSync(destination, "utf8")).toContain(
                    "last line before exit",
                );
                // Records after the stop are dropped without an error.
                logger.info("after the stop");
                await vi.waitFor(() =>
                    expect(workerOf(worker).exited).toBe(true),
                );
                expect(errors).toEqual([]);
            } finally {
                process.off("uncaughtException", onError);
                rmSync(dirname(destination), { recursive: true, force: true });
            }
        },
    );

    it("writes the local targets and does not wait for a remote one that never closes", async () => {
        const local = tempFile();
        const destination = createLogDestination({
            local: [{ target: "pino/file", options: { destination: local } }],
            remote: [{ target: NEVER_CLOSING_TARGET }],
            level: "info",
        }) as unknown as { streams: { stream: unknown }[] };
        const [localTransport, remoteTransport] = destination.streams.map(
            (entry) => entry.stream as NodeJS.EventEmitter,
        );
        await Promise.all(
            [localTransport, remoteTransport].map(
                (stream) =>
                    new Promise((resolve) => stream.once("ready", resolve)),
            ),
        );
        // The destination filters by its level, below the logger's.
        const logger = pino({ level: "debug" }, destination as never);
        writable.root = logger;
        const errors: unknown[] = [];
        const onError = (error: unknown) => errors.push(error);
        process.on("uncaughtException", onError);
        try {
            logger.debug("below the level");
            logger.info("last line before exit");
            const started = Date.now();
            await stopLogTransport();

            // Ending the remote transport would block for thread-stream's
            // 10 s; terminating it stays within the deadline.
            expect(Date.now() - started).toBeLessThan(2_000);
            const written = readFileSync(local, "utf8");
            expect(written).toContain("last line before exit");
            expect(written).not.toContain("below the level");
            await vi.waitFor(() => {
                expect(workerOf(localTransport).exited).toBe(true);
                expect(workerOf(remoteTransport).exited).toBe(true);
            });
            expect(errors).toEqual([]);
        } finally {
            process.off("uncaughtException", onError);
            rmSync(dirname(local), { recursive: true, force: true });
        }
    });

    it("uses the local transport itself as the destination without remote targets", async () => {
        const local = tempFile();
        const destination = createLogDestination({
            local: [{ target: "pino/file", options: { destination: local } }],
            remote: [],
            level: "info",
        });
        await new Promise((resolve) =>
            (destination as unknown as NodeJS.EventEmitter).once(
                "ready",
                resolve,
            ),
        );
        expect(destination).not.toHaveProperty("streams");
        const logger = pino({}, destination);
        writable.root = logger;
        try {
            logger.info("last line before exit");
            await stopLogTransport();

            expect(readFileSync(local, "utf8")).toContain(
                "last line before exit",
            );
            await vi.waitFor(() =>
                expect(workerOf(destination).exited).toBe(true),
            );
        } finally {
            rmSync(dirname(local), { recursive: true, force: true });
        }
    });

    it("builds the process's log destination once, as nestjs-pino builds its logger once", async () => {
        const local = tempFile();
        const targets = {
            local: [{ target: "pino/file", options: { destination: local } }],
            remote: [],
            level: "info" as const,
        };
        const first = logDestinationOnce(targets);
        // A second application in the same process starts no further worker.
        expect(logDestinationOnce(targets)).toBe(first);
        writable.root = pino({}, first);
        try {
            await new Promise((resolve) =>
                (first as unknown as NodeJS.EventEmitter).once(
                    "ready",
                    resolve,
                ),
            );
            await stopLogTransport();
            await vi.waitFor(() => expect(workerOf(first).exited).toBe(true));
        } finally {
            rmSync(dirname(local), { recursive: true, force: true });
        }
    });

    it("does nothing before a logger exists or without a worker transport", async () => {
        writable.root = undefined;
        await expect(stopLogTransport()).resolves.toBeUndefined();

        writable.root = { [symbols.streamSym]: { write: vi.fn() } };
        await expect(stopLogTransport()).resolves.toBeUndefined();
    });
});
