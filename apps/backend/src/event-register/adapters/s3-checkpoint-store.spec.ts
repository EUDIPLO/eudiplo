import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { S3CheckpointStore } from "./s3-checkpoint-store.js";

/** A local HTTP server in place of S3: records the requests it gets. */
describe("S3CheckpointStore", () => {
    let server: Server;
    let endpoint: string;
    /** The answer; `null` for a server that never answers. */
    let status: number | null;
    let requests: {
        method?: string;
        url?: string;
        headers: IncomingHttpHeaders;
        body: string;
    }[];

    beforeEach(async () => {
        status = 200;
        requests = [];
        server = createServer(async (request, response) => {
            let body = "";
            for await (const chunk of request) body += chunk;
            const { method, url, headers } = request;
            requests.push({ method, url, headers, body });
            if (status) response.writeHead(status).end();
        });
        await new Promise<void>((resolve) =>
            server.listen(0, "127.0.0.1", resolve),
        );
        endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterEach(() => {
        server.closeAllConnections();
        server.close();
    });

    const store = (deadlineMs?: number) =>
        new S3CheckpointStore(
            {
                bucket: "checkpoints",
                region: "eu-central-1",
                endpoint,
                forcePathStyle: true,
                credentials: {
                    accessKeyId: "key-id",
                    secretAccessKey: "secret",
                },
            },
            deadlineMs,
        );

    it("puts the checkpoint with the checksum Object Lock buckets require", async () => {
        await store().put("event-checkpoints/acme/1-ab.jwt", "a.b.c");
        expect(requests).toHaveLength(1);
        const [{ method, url, headers, body }] = requests;
        expect(method).toBe("PUT");
        expect(url?.split("?")[0]).toBe(
            "/checkpoints/event-checkpoints/acme/1-ab.jwt",
        );
        expect(body).toBe("a.b.c");
        expect(headers["content-type"]).toBe("application/jose");
        expect(headers["x-amz-checksum-crc32"]).toBeDefined();
        expect(headers.authorization).toContain("Credential=key-id/");
        // Retention comes from the bucket's default.
        expect(headers).not.toHaveProperty("x-amz-object-lock-mode");
    });

    it("rejects when the bucket refuses the object", async () => {
        status = 403;
        await expect(store().put("k.jwt", "a.b.c")).rejects.toThrow();
        expect(requests).toHaveLength(1);
    });

    // The job skips its runs while one hangs, so a put has to end.
    it("rejects at the deadline when the bucket never answers", async () => {
        status = null;
        await expect(store(200).put("k.jwt", "a.b.c")).rejects.toThrow(
            /abort|timeout/i,
        );
        expect(requests).toHaveLength(1);
    });
});
