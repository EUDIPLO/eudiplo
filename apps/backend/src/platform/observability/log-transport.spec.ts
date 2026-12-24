import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PinoLogger } from "nestjs-pino";
import { multistream, pino, symbols, transport } from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { logDestinationOnce, stopLogTransport } from "./log-transport.js";

const writable = PinoLogger as unknown as { root: unknown };
const original = writable.root;

/** The parts of a real worker transport the tests wait for. */
function workerOf(stream: unknown) {
    return (stream as { worker: { exited?: boolean } }).worker;
}

function tempFile(): string {
    return join(mkdtempSync(join(tmpdir(), "log-transport-")), "out.log");
}

describe("stopLogTransport", () => {
    afterEach(() => {
        writable.root = original;
    });

    it("ends the transport and waits until it closed", async () => {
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
            worker: { terminate: vi.fn(async () => 1) },
        };
        writable.root = {
            [symbols.streamSym]: {
                streams: [
                    { stream: local },
                    // @opentelemetry/instrumentation-pino's in-process stream.
                    { stream: { write: vi.fn() } },
                ],
            },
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
                targets: [
                    {
                        target: "pino/file",
                        level: "info",
                        options: { destination },
                    },
                ],
            });
            await new Promise((resolve) => worker.once("ready", resolve));
            const logger = pino(
                { level: "debug" },
                wrapped ? multistream([{ level: 0, stream: worker }]) : worker,
            );
            writable.root = logger;
            const errors: unknown[] = [];
            const onError = (error: unknown) => errors.push(error);
            process.on("uncaughtException", onError);
            try {
                // Below the level of the target: LOG_OTEL_LEVEL may be lower.
                logger.debug("below the level");
                logger.info("last line before exit");
                // A second signal stops the logs while the first one does.
                await Promise.all([stopLogTransport(), stopLogTransport()]);

                const written = readFileSync(destination, "utf8");
                expect(written).toContain("last line before exit");
                expect(written).not.toContain("below the level");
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

    it("builds the process's log destination once, as nestjs-pino builds its logger once", async () => {
        const local = tempFile();
        const targets = [
            { target: "pino/file", options: { destination: local } },
        ];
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
            PinoLogger.root.info("last line before exit");
            await stopLogTransport();
            expect(readFileSync(local, "utf8")).toContain(
                "last line before exit",
            );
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
