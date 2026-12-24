import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { logConfig } from "../../../test/shared/log-config.js";

/**
 * Runs the real `tracing.ts` against a local OTLP receiver. The logs reach the
 * collector only through @opentelemetry/instrumentation-pino, which patches
 * the pino versions it knows: an upgrade that breaks this stops the export
 * without an error.
 */
describe("log export via OpenTelemetry", () => {
    const received: string[] = [];
    const collector = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
            // Protobuf keeps strings as they are.
            if (request.url === "/v1/logs")
                received.push(Buffer.concat(chunks).toString("latin1"));
            response.writeHead(200).end();
        });
    });

    beforeAll(async () => {
        await new Promise<void>((resolve) => collector.listen(0, resolve));
        const { port } = collector.address() as AddressInfo;
        vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", `http://127.0.0.1:${port}`);
        vi.stubEnv("OTEL_SDK_DISABLED", "false");
        // An operator who turned off the instrumentation still gets logs.
        vi.stubEnv("OTEL_NODE_DISABLED_INSTRUMENTATIONS", "pino");
    });

    afterAll(() => {
        vi.unstubAllEnvs();
        collector.close();
    });

    it("sends each line once, the last ones on shutdown, at LOG_OTEL_LEVEL", async () => {
        const { otelSDK } = await import("../../tracing.js");
        otelSDK.start();
        // Loaded after the start, as main.ts does: the SDK patches pino.
        const { createLoggerOptions } = await import("./logger.factory.js");
        const { pinoHttp } = await import("pino-http");
        const config = logConfig({
            LOG_LEVEL: "debug",
            LOG_OTEL_LEVEL: "info",
        });
        const [options, stream] = createLoggerOptions(config, () => ({
            write: () => undefined,
        })).pinoHttp as [
            Parameters<typeof pinoHttp>[0],
            Parameters<typeof pinoHttp>[1],
        ];
        const { logger } = pinoHttp(options, stream);

        logger.debug("below the level");
        logger.error("Could not start", new Error("the reason"));
        logger.info("last line before exit");
        await otelSDK.shutdown();

        const logs = received.join("");
        const count = (text: string) => logs.split(text).length - 1;
        expect(count("Could not start")).toBe(1);
        expect(count("last line before exit")).toBe(1);
        expect(count("below the level")).toBe(0);
        expect(logs).toContain("@opentelemetry/instrumentation-pino");
        expect(logs).toContain("exception.message");
        expect(logs).toContain("the reason");
    }, 30_000);
});
