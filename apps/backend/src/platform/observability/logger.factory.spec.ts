import type { ConfigService } from "@nestjs/config";
import type { SerializedRequest } from "pino";
import { describe, expect, it } from "vitest";
import type { LogTargets } from "./log-transport.js";
import { createLoggerOptions } from "./logger.factory.js";

/** The HTTP logger as configured with LOG_ENABLE_HTTP_LOGGER=true. */
function httpLogger() {
    const values: Record<string, unknown> = {
        LOG_ENABLE_HTTP_LOGGER: true,
        LOG_HTTP_RESPONSE_BODY: false,
        LOG_TO_FILE: false,
        LOG_FILE_PATH: "",
        LOG_HTTP_RESPONSE_BODY_MAX_LENGTH: 0,
        LOG_REDACT_SENSITIVE_DATA: true,
        OTEL_SDK_DISABLED: true,
        LOG_LEVEL: "info",
    };
    const config = {
        get: (key: string) => values[key],
        getOrThrow: (key: string) => values[key],
    } as unknown as ConfigService;
    const [options] = createLoggerOptions(config, () => ({
        write: () => undefined,
    })).pinoHttp as [
        {
            autoLogging: { ignore: (req: unknown) => boolean };
            serializers: { req: (req: SerializedRequest) => unknown };
            customReceivedMessage: (req: unknown) => string;
        },
    ];
    return options;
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
    it("puts console and file in the local transport and OpenTelemetry in the remote one", () => {
        const values: Record<string, unknown> = {
            LOG_ENABLE_HTTP_LOGGER: true,
            LOG_HTTP_RESPONSE_BODY: false,
            LOG_TO_FILE: true,
            LOG_FILE_PATH: "/tmp/eudiplo.log",
            LOG_HTTP_RESPONSE_BODY_MAX_LENGTH: 0,
            LOG_REDACT_SENSITIVE_DATA: true,
            OTEL_SDK_DISABLED: false,
            LOG_LEVEL: "warn",
        };
        const config = {
            get: (key: string) => values[key],
            getOrThrow: (key: string) => values[key],
        } as unknown as ConfigService;
        const destination = { write: () => undefined };
        let targets: LogTargets | undefined;

        const [options, stream] = createLoggerOptions(config, (given) => {
            targets = given;
            return destination;
        }).pinoHttp as [Record<string, unknown>, unknown];

        expect(targets?.local.map((target) => target.target)).toEqual([
            "pino-pretty",
            "pino/file",
        ]);
        expect(targets?.remote.map((target) => target.target)).toEqual([
            "pino-opentelemetry-transport",
        ]);
        expect(targets?.level).toBe("warn");
        expect(stream).toBe(destination);
        // A transport option would start a third worker that no stop knows.
        expect(options).not.toHaveProperty("transport");
    });

    it("has no remote targets with OpenTelemetry disabled", () => {
        const values: Record<string, unknown> = {
            LOG_ENABLE_HTTP_LOGGER: true,
            LOG_HTTP_RESPONSE_BODY: false,
            LOG_TO_FILE: false,
            LOG_FILE_PATH: "",
            LOG_HTTP_RESPONSE_BODY_MAX_LENGTH: 0,
            LOG_REDACT_SENSITIVE_DATA: true,
            OTEL_SDK_DISABLED: true,
            LOG_LEVEL: "info",
        };
        const config = {
            get: (key: string) => values[key],
            getOrThrow: (key: string) => values[key],
        } as unknown as ConfigService;
        let targets: LogTargets | undefined;

        createLoggerOptions(config, (given) => {
            targets = given;
            return { write: () => undefined };
        });

        expect(targets?.local.map((target) => target.target)).toEqual([
            "pino-pretty",
        ]);
        expect(targets?.remote).toEqual([]);
    });
});
