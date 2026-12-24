import { EventEmitter } from "node:events";
import type { AddressInfo } from "node:net";
import {
    type BeforeApplicationShutdown,
    Controller,
    Get,
    type INestApplication,
    Injectable,
    Module,
    type OnApplicationShutdown,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    type GracefulShutdownOptions,
    registerGracefulShutdown,
} from "./graceful-shutdown.js";

type SetupOptions = Partial<GracefulShutdownOptions> & {
    /** The application's close; `null` leaves no application attached. */
    close?: (() => Promise<void>) | null;
};

function setup({ close, ...overrides }: SetupOptions = {}) {
    const signals = new EventEmitter();
    const steps: string[] = [];
    let exited: (code: number) => void = () => undefined;
    const exitCode = new Promise<number>((resolve) => {
        exited = resolve;
    });
    const closeApplication =
        close === undefined
            ? vi.fn(async () => {
                  steps.push("close");
              })
            : close;
    const options: GracefulShutdownOptions = {
        flushTelemetry: vi.fn(async () => {
            steps.push("flush");
        }),
        log: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        exit: vi.fn((code: number) => {
            steps.push(`exit ${code}`);
            exited(code);
        }),
        signals,
        ...overrides,
    };
    const shutdown = registerGracefulShutdown(options);
    if (closeApplication) shutdown.attach(closeApplication);
    return { signals, steps, options, exitCode, closeApplication, shutdown };
}

describe("registerGracefulShutdown", () => {
    it.each(["SIGTERM", "SIGINT"])(
        "closes the application, then flushes telemetry, then exits 0 on %s",
        async (signal) => {
            const { signals, steps, exitCode } = setup();

            signals.emit(signal);

            expect(await exitCode).toBe(0);
            expect(steps).toEqual(["close", "flush", "exit 0"]);
        },
    );

    it("flushes telemetry and exits 0 on a signal before an application is attached", async () => {
        const { signals, steps, exitCode } = setup({ close: null });

        signals.emit("SIGTERM");

        expect(await exitCode).toBe(0);
        expect(steps).toEqual(["flush", "exit 0"]);
    });

    it("exits 1 when the application fails to close, after flushing telemetry", async () => {
        const failure = new Error("database gone");
        const steps: string[] = [];
        const { signals, options, exitCode } = setup({
            close: async () => {
                steps.push("close");
                throw failure;
            },
            flushTelemetry: async () => {
                steps.push("flush");
            },
        });

        signals.emit("SIGTERM");

        expect(await exitCode).toBe(1);
        expect(steps).toEqual(["close", "flush"]);
        expect(options.error).toHaveBeenCalledWith(
            "Application did not close cleanly",
            failure,
        );
    });

    it("stops waiting for a close that hangs", async () => {
        const { signals, options, exitCode } = setup({
            close: () => new Promise(() => undefined),
            closeTimeoutMs: 20,
        });

        signals.emit("SIGTERM");

        expect(await exitCode).toBe(1);
        expect(options.flushTelemetry).toHaveBeenCalledOnce();
        expect(options.error).toHaveBeenCalledWith(
            "Application did not close cleanly",
            expect.objectContaining({
                message: "Closing the application took longer than 20 ms",
            }),
        );
    });

    it("still exits 0 when telemetry cannot be flushed", async () => {
        const { signals, options, exitCode } = setup({
            flushTelemetry: () => new Promise(() => undefined),
            telemetryTimeoutMs: 20,
        });

        signals.emit("SIGTERM");

        expect(await exitCode).toBe(0);
        expect(options.error).not.toHaveBeenCalled();
        expect(options.warn).toHaveBeenCalledWith(
            "Telemetry was not flushed",
            expect.any(Error),
        );
    });

    it("exits without telemetry when none is configured", async () => {
        const { signals, steps, exitCode } = setup({
            flushTelemetry: undefined,
        });

        signals.emit("SIGTERM");

        expect(await exitCode).toBe(0);
        expect(steps).toEqual(["close", "exit 0"]);
    });

    it("exports the logs of a failed start, then stops the logs and exits 1", async () => {
        const steps: string[] = [];
        const cause = new Error("listen EADDRINUSE");
        const { shutdown, options, closeApplication } = setup({
            error: vi.fn(() => void steps.push("log")),
            flushTelemetry: async () => void steps.push("flush"),
            stopLogging: async () => void steps.push("stop logs"),
            exit: (code) => void steps.push(`exit ${code}`),
        });

        await shutdown.fail(cause);

        expect(options.error).toHaveBeenCalledWith(
            "The backend did not start",
            cause,
        );
        expect(steps).toEqual(["log", "flush", "stop logs", "exit 1"]);
        expect(closeApplication).not.toHaveBeenCalled();
    });

    it("leaves a shutdown by a signal alone when the start fails because of it", async () => {
        const { signals, shutdown, options, exitCode } = setup();

        signals.emit("SIGTERM");
        await shutdown.fail(new Error("closed"));

        expect(await exitCode).toBe(0);
        expect(options.error).not.toHaveBeenCalled();
    });

    it("stops the log transport last, right before exiting", async () => {
        const steps: string[] = [];
        const { signals } = setup({
            close: async () => {
                steps.push("close");
            },
            flushTelemetry: async () => {
                steps.push("flush");
            },
            log: (message) => steps.push(message),
            stopLogging: async () => {
                steps.push("stop logging");
            },
            exit: (code) => steps.push(`exit ${code}`),
        });

        signals.emit("SIGTERM");

        await vi.waitFor(() => expect(steps.at(-1)).toBe("exit 0"));
        expect(steps).toEqual([
            "Received SIGTERM, shutting down",
            "close",
            "Application closed",
            "flush",
            "stop logging",
            "exit 0",
        ]);
    });

    it("exits even when the log transport does not stop", async () => {
        const { signals, exitCode } = setup({
            stopLogging: () => new Promise(() => undefined),
            logStopTimeoutMs: 20,
        });

        signals.emit("SIGTERM");

        expect(await exitCode).toBe(0);
    });

    it("stops the log transport before exiting 1 when closing failed", async () => {
        const steps: string[] = [];
        const { signals } = setup({
            close: async () => {
                throw new Error("database gone");
            },
            flushTelemetry: async () => {
                steps.push("flush");
            },
            stopLogging: async () => {
                steps.push("stop logging");
            },
            exit: (code) => steps.push(`exit ${code}`),
        });

        signals.emit("SIGTERM");

        await vi.waitFor(() => expect(steps.at(-1)).toBe("exit 1"));
        expect(steps).toEqual(["flush", "stop logging", "exit 1"]);
    });

    it("exits when stopping the log transport throws", async () => {
        const { signals, exitCode } = setup({
            stopLogging: () => {
                throw new Error("no transport");
            },
        });

        signals.emit("SIGTERM");

        expect(await exitCode).toBe(0);
    });

    it("stops the log transport on a second signal too", async () => {
        const steps: string[] = [];
        const { signals } = setup({
            close: () => new Promise<void>(() => undefined),
            closeTimeoutMs: 20,
            stopLogging: async () => {
                steps.push("stop logging");
            },
            exit: (code) => steps.push(`exit ${code}`),
        });

        signals.emit("SIGTERM");
        signals.emit("SIGTERM");

        await vi.waitFor(() =>
            expect(steps.slice(0, 2)).toEqual(["stop logging", "exit 1"]),
        );
        // Let the first shutdown run out within this test.
        await vi.waitFor(() => expect(steps).toHaveLength(4));
    });

    it("exits 1 on a second signal while shutting down, without closing again", async () => {
        const { signals, options, closeApplication, exitCode } = setup({
            close: vi.fn(() => new Promise<void>(() => undefined)),
            closeTimeoutMs: 20,
        });

        signals.emit("SIGTERM");
        signals.emit("SIGINT");

        expect(closeApplication).toHaveBeenCalledOnce();
        await vi.waitFor(() =>
            expect(options.exit).toHaveBeenCalledExactlyOnceWith(1),
        );
        // Let the first shutdown run out within this test.
        await exitCode;
        await vi.waitFor(() => expect(options.exit).toHaveBeenCalledTimes(2));
    });
});

describe("registerGracefulShutdown with a NestJS application", () => {
    let app: INestApplication | undefined;

    afterEach(async () => {
        await app?.close();
        app = undefined;
    });

    it("lets a request finish while the HTTP server closes, then runs the last hooks and exits", async () => {
        const events: string[] = [];
        let releaseRequest: () => void = () => undefined;
        const requestReleased = new Promise<void>((resolve) => {
            releaseRequest = resolve;
        });
        let requestArrived: () => void = () => undefined;
        const arrived = new Promise<void>((resolve) => {
            requestArrived = resolve;
        });

        @Controller()
        class SlowController {
            @Get("slow")
            async slow(): Promise<string> {
                requestArrived();
                await requestReleased;
                events.push("request finished");
                return "done";
            }
        }

        @Injectable()
        class Hooks
            implements BeforeApplicationShutdown, OnApplicationShutdown
        {
            beforeApplicationShutdown(): void {
                events.push("beforeApplicationShutdown");
            }
            onApplicationShutdown(): void {
                events.push("onApplicationShutdown");
            }
        }

        @Module({ controllers: [SlowController], providers: [Hooks] })
        class TestModule {}

        const nest = await NestFactory.create(TestModule, { logger: false });
        app = nest;
        await nest.listen(0, "127.0.0.1");
        const server = nest.getHttpServer();
        const { port } = server.address() as AddressInfo;

        const { signals, exitCode } = setup({
            close: () => nest.close(),
            flushTelemetry: async () => {
                events.push("telemetry flushed");
            },
        });

        const response = fetch(`http://127.0.0.1:${port}/slow`);
        await arrived;
        signals.emit("SIGTERM");
        // Release the request only once the HTTP server has stopped listening.
        await vi.waitFor(() => expect(server.listening).toBe(false), {
            timeout: 5_000,
        });
        releaseRequest();

        const result = await response;
        expect(result.status).toBe(200);
        // A kept-alive connection cannot hold the shutdown open.
        expect(result.headers.get("connection")).toBe("close");
        expect(await result.text()).toBe("done");
        expect(await exitCode).toBe(0);
        expect(events).toEqual([
            "beforeApplicationShutdown",
            "request finished",
            "onApplicationShutdown",
            "telemetry flushed",
        ]);
    });
});
