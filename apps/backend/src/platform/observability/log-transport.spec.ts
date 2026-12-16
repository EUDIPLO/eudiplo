import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PinoLogger } from "nestjs-pino";
import { multistream, pino, symbols, transport } from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stopLogTransport } from "./log-transport.js";

const writable = PinoLogger as unknown as { root: unknown };
const original = writable.root;

function fakeTransport(steps: string[], name: string) {
    return {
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
    };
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

    it("terminates a transport whose flush fails, and one without flush", async () => {
        const failing = {
            flush: (callback: (error?: Error) => void) =>
                callback(new Error("flush failed")),
            worker: { terminate: vi.fn(async () => 1) },
        };
        const noFlush = { worker: { terminate: vi.fn(async () => 1) } };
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
        const hanging = {
            flush: () => undefined,
            worker: { terminate: vi.fn(async () => 1) },
        };
        writable.root = { [symbols.streamSym]: hanging };

        await stopLogTransport(20);

        expect(hanging.worker.terminate).toHaveBeenCalledOnce();
    });

    // Pins the pino and thread-stream internals the stop relies on, so an
    // upgrade that changes them fails here instead of in a slow shutdown.
    it.each([
        ["the logger's stream", false],
        ["a multistream entry", true],
    ])(
        "writes the records and stops a real worker transport as %s",
        async (_, wrapped) => {
            const destination = join(
                mkdtempSync(join(tmpdir(), "log-transport-")),
                "out.log",
            );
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
                await vi.waitFor(() =>
                    expect(
                        (worker as unknown as { worker: { exited?: boolean } })
                            .worker.exited,
                    ).toBe(true),
                );
                expect(errors).toEqual([]);
            } finally {
                process.off("uncaughtException", onError);
                rmSync(dirname(destination), { recursive: true, force: true });
            }
        },
    );

    it("does nothing before a logger exists or without a worker transport", async () => {
        writable.root = undefined;
        await expect(stopLogTransport()).resolves.toBeUndefined();

        writable.root = { [symbols.streamSym]: { write: vi.fn() } };
        await expect(stopLogTransport()).resolves.toBeUndefined();
    });
});
