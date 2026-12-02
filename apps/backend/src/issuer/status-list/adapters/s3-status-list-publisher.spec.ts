import { createServer } from "node:http";
import { lookup } from "node:dns";
import { describe, expect, test, vi } from "vitest";
import { SecretValue } from "../../../platform/secrets/domain/secret-value.js";
import { S3StatusListPublisher } from "./s3-status-list-publisher.js";

const target = {
    type: "s3" as const,
    endpoint: "https://10.0.0.1",
    region: "eu-central-1",
    bucket: "status",
    accessKeyId: "AKIA",
    secretAccessKey: new SecretValue("secret"),
};

describe("S3StatusListPublisher", () => {
    test("refuses an endpoint the outbound URL policy refuses, before connecting", async () => {
        const safeLookup = vi.fn();
        const publisher = new S3StatusListPublisher({
            safeLookup,
            refusedUrl: () =>
                "Outbound URL target resolves to a private or loopback IP",
        });
        await expect(
            publisher.publish(target, [
                {
                    key: "k",
                    body: new Uint8Array([1]),
                    contentType: "application/statuslist+jwt",
                    cacheControl: "public, max-age=60",
                },
            ]),
        ).rejects.toThrow("endpoint refused: Outbound URL target resolves");
        expect(safeLookup).not.toHaveBeenCalled();
    });

    test("connects through the policy's lookup", async () => {
        const safeLookup = vi.fn((_host, _options, callback) =>
            callback(new Error("blocked by policy"), "", 0),
        );
        const publisher = new S3StatusListPublisher({
            safeLookup: safeLookup as never,
            refusedUrl: () => undefined,
        });
        await expect(
            publisher.publish(
                { ...target, endpoint: "https://s3.blocked.example" },
                [
                    {
                        key: "k",
                        body: new Uint8Array([1]),
                        contentType: "application/statuslist+jwt",
                        cacheControl: "public, max-age=60",
                    },
                ],
            ),
        ).rejects.toThrow();
        expect(safeLookup).toHaveBeenCalled();
        // Virtual-hosted style: the bucket is part of the host name.
        expect(safeLookup.mock.calls[0][0]).toBe("status.s3.blocked.example");
        // The SDK loads its request pipeline lazily on the first call.
    }, 60_000);

    test("aborts when the target answers with more than a small body", async () => {
        const server = createServer((req, res) => {
            req.resume();
            req.on("end", () => {
                res.statusCode = 400;
                res.setHeader("content-type", "application/xml");
                res.end("<Error>" + "x".repeat(4 * 1024 * 1024) + "</Error>");
            });
        });
        await new Promise<void>((resolve) =>
            server.listen(0, "127.0.0.1", () => resolve()),
        );
        const port = (server.address() as { port: number }).port;
        try {
            const publisher = new S3StatusListPublisher({
                safeLookup: lookup as never,
                refusedUrl: () => undefined,
            });
            await expect(
                publisher.publish(
                    {
                        ...target,
                        endpoint: `http://127.0.0.1:${port}`,
                        forcePathStyle: true,
                    },
                    [
                        {
                            key: "k",
                            body: new Uint8Array([1]),
                            contentType: "application/statuslist+jwt",
                            cacheControl: "public, max-age=60",
                        },
                    ],
                ),
            ).rejects.toThrow(/aborted|more than 65536 bytes/);
        } finally {
            server.close();
        }
    }, 60_000);
});
