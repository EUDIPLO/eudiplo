import { Logger as NestPinoLogger, type PinoLogger } from "nestjs-pino";
import { type SerializedRequest, type TransportTargetOptions } from "pino";
import { pinoHttp } from "pino-http";
import { describe, expect, it, vi } from "vitest";
import { logConfig } from "../../../test/shared/log-config.js";
import { createLoggerOptions } from "./logger.factory.js";
import { OtelLogLevelProcessor } from "./otel-log-level.js";

/** The options and log targets the backend builds from these variables. */
function configured(variables: Record<string, unknown>) {
    const config = logConfig(variables);
    const lines: string[] = [];
    let targets: TransportTargetOptions[] = [];
    const [options, stream] = createLoggerOptions(config, (given) => {
        targets = given;
        return { write: (line: string) => void lines.push(line) };
    }).pinoHttp as [
        Parameters<typeof pinoHttp>[0] & { level: string },
        Parameters<typeof pinoHttp>[1],
    ];
    return { options, stream, targets, lines };
}

/** The HTTP logger as configured with LOG_ENABLE_HTTP_LOGGER=true. */
function httpLogger() {
    return configured({
        LOG_ENABLE_HTTP_LOGGER: true,
        OTEL_SDK_DISABLED: true,
    }).options as unknown as {
        autoLogging: { ignore: (req: unknown) => boolean };
        serializers: { req: (req: SerializedRequest) => unknown };
        customReceivedMessage: (req: unknown) => string;
    };
}

describe("HTTP logger", () => {
    it("writes no caller IP for a public status list request", () => {
        const logger = httpLogger();
        const request = {
            id: 1,
            method: "GET",
            url: "/issuers/tenant-a/status-management/status-list/list-1",
            query: {},
            params: {},
            headers: {
                "user-agent": "wallet",
                "x-forwarded-for": "203.0.113.7",
                "x-real-ip": "203.0.113.7",
                forwarded: "for=203.0.113.7",
            },
            remoteAddress: "203.0.113.7",
            remotePort: 51234,
            raw: {} as never,
        } as SerializedRequest;

        // Public endpoints are logged when the HTTP logger is on.
        expect(logger.autoLogging.ignore(request)).toBe(false);
        const logged = JSON.stringify([
            logger.serializers.req(request),
            logger.customReceivedMessage(request),
        ]);
        expect(logged).not.toContain("203.0.113.7");
        expect(logged).not.toContain("remote");
    });
});

describe("log targets", () => {
    it("writes to console and file, and leaves OpenTelemetry to the instrumentation", () => {
        const { options, targets } = configured({
            LOG_LEVEL: "warn",
            LOG_TO_FILE: true,
        });

        // A target that also sends to the collector would store every line
        // twice.
        expect(targets.map(({ target, level }) => [target, level])).toEqual([
            ["pino-pretty", "warn"],
            ["pino/file", "warn"],
        ]);
        // A transport option would start a second worker that no stop knows.
        expect(options).not.toHaveProperty("transport");
    });

    it("writes JSON lines to stdout with LOG_FORMAT=json", () => {
        const { targets } = configured({
            LOG_LEVEL: "warn",
            LOG_FORMAT: "json",
        });

        expect(targets).toEqual([
            {
                target: "pino/file",
                level: "warn",
                options: { destination: 1 },
            },
        ]);
    });

    it.each([
        ["warn", "info", false, "info", 1],
        ["info", "warn", false, "info", 0],
        ["warn", "warn", false, "warn", 0],
        ["warn", "info", true, "warn", 0],
    ])(
        "LOG_LEVEL=%s, LOG_OTEL_LEVEL=%s, OTEL_SDK_DISABLED=%s: the logger runs at %s and the console at LOG_LEVEL",
        (LOG_LEVEL, LOG_OTEL_LEVEL, OTEL_SDK_DISABLED, expected, exported) => {
            const { options, targets } = configured({
                LOG_LEVEL,
                LOG_OTEL_LEVEL,
                OTEL_SDK_DISABLED,
            });

            expect(options.level).toBe(expected);
            expect(targets[0].level).toBe(LOG_LEVEL);

            // An info record is exported only when LOG_OTEL_LEVEL says so.
            const onEmit = vi.fn();
            new OtelLogLevelProcessor({ onEmit } as never).onEmit({
                severityNumber: 9,
            } as never);
            expect(onEmit).toHaveBeenCalledTimes(exported);
        },
    );
});

describe("logged errors", () => {
    /** A Nest logger on the options of the backend, as nestjs-pino wires it. */
    function nestLogger() {
        const { options, stream, lines } = configured({});
        const { logger } = pinoHttp(options, stream);
        const nest = new NestPinoLogger(logger as unknown as PinoLogger, {});
        return { nest, lines };
    }

    it("logs the error of logger.error(message, error) without the request's secrets", () => {
        const { nest, lines } = nestLogger();
        const error = Object.assign(
            new Error("Request failed with status code 401", {
                cause: new Error("the cause"),
            }),
            {
                code: "ERR_BAD_REQUEST",
                config: {
                    headers: { Authorization: "Basic c2VjcmV0" },
                    data: "client_secret=hunter2",
                },
                response: { status: 401, data: { id_token: "personal" } },
                toJSON: () => ({ config: "client_secret=hunter2" }),
            },
        );

        // Nest appends the context of `new Logger("ChainedAsService")`.
        nest.error("Failed to exchange code", error, "ChainedAsService");

        const line = JSON.parse(lines[0]);
        expect(line).toMatchObject({
            msg: "Failed to exchange code",
            context: "ChainedAsService",
            err: {
                type: "Error",
                message: "Request failed with status code 401: the cause",
                code: "ERR_BAD_REQUEST",
                status: 401,
            },
        });
        expect(line.err.stack).toContain("caused by: Error: the cause");
        expect(lines[0]).not.toMatch(/c2VjcmV0|hunter2|personal/);
    });

    it("logs the errors of an AggregateError, whose own message is empty", () => {
        const { nest, lines } = nestLogger();
        const refused = Object.assign(new Error("connect ECONNREFUSED ::1"), {
            code: "ECONNREFUSED",
            secret: "hunter2",
        });

        nest.error("Unreachable", new AggregateError([refused]), "Fetcher");

        expect(JSON.parse(lines[0]).err.aggregateErrors).toEqual([
            expect.objectContaining({
                message: "connect ECONNREFUSED ::1",
                code: "ECONNREFUSED",
            }),
        ]);
        expect(lines[0]).not.toContain("hunter2");
    });

    it("still logs a stack passed as text, as Nest's own exception handler does", () => {
        const { nest, lines } = nestLogger();

        nest.error("Broken", "Error: Broken\n    at a.js:1:1", "Handler");

        expect(JSON.parse(lines[0]).err).toMatchObject({
            message: "Broken",
            stack: "Error: Broken\n    at a.js:1:1",
        });
    });
});
