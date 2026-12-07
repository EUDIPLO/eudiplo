import { Agent as HttpAgent } from "node:http";
import { Agent as HttpsAgent } from "node:https";
import type { LookupFunction, Socket } from "node:net";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type {
    ResolvedStatusListPublication,
    StatusListObject,
    StatusListPublisher,
} from "../ports/status-list-publisher.js";

/** Time for one request to the S3 API, well below the push lease. */
const REQUEST_TIMEOUT_MS = 20_000;
const CONNECTION_TIMEOUT_MS = 5_000;
/** Time for one object, however slowly the target answers. */
const OBJECT_DEADLINE_MS = 30_000;
/**
 * Bytes a connection may receive: an S3 answer to `PutObject` is a few
 * hundred bytes, and the SDK reads an error body into memory.
 */
const MAX_RESPONSE_BYTES = 64 * 1024;

/** Ends a connection once it has received more than {@link MAX_RESPONSE_BYTES}. */
function capResponse(socket: Socket): Socket {
    let received = 0;
    socket.on("data", (chunk: Buffer) => {
        received += chunk.length;
        if (received > MAX_RESPONSE_BYTES)
            socket.destroy(
                new Error(
                    `Publication target answered with more than ${MAX_RESPONSE_BYTES} bytes`,
                ),
            );
    });
    return socket;
}

class CappedHttpsAgent extends HttpsAgent {
    createConnection(
        ...args: Parameters<HttpsAgent["createConnection"]>
    ): ReturnType<HttpsAgent["createConnection"]> {
        const socket = super.createConnection(...args);
        if (socket) capResponse(socket as Socket);
        return socket;
    }
}

class CappedHttpAgent extends HttpAgent {
    createConnection(
        ...args: Parameters<HttpAgent["createConnection"]>
    ): ReturnType<HttpAgent["createConnection"]> {
        const socket = super.createConnection(...args);
        if (socket) capResponse(socket as Socket);
        return socket;
    }
}

/**
 * Writes status list tokens to an S3-compatible bucket. Every connection
 * goes through the outbound URL policy's `lookup`, so the endpoint cannot
 * reach a private address, also not after a DNS change, and `refusedUrl`
 * checks the endpoint itself before every push.
 */
export class S3StatusListPublisher implements StatusListPublisher {
    readonly type = "s3" as const;

    constructor(
        private readonly outbound: {
            safeLookup: LookupFunction;
            refusedUrl(url: string): string | undefined;
        },
    ) {}

    async publish(
        target: ResolvedStatusListPublication,
        objects: readonly StatusListObject[],
    ): Promise<void> {
        const refused = this.outbound.refusedUrl(target.endpoint);
        if (refused) throw new Error(`endpoint refused: ${refused}`);
        // No keep-alive: every connection looks the address up again.
        const httpsAgent = new CappedHttpsAgent({
            keepAlive: false,
            lookup: this.outbound.safeLookup,
        });
        const httpAgent = new CappedHttpAgent({
            keepAlive: false,
            lookup: this.outbound.safeLookup,
        });
        const client = new S3Client({
            endpoint: target.endpoint,
            region: target.region,
            forcePathStyle: target.forcePathStyle ?? false,
            credentials: {
                accessKeyId: target.accessKeyId,
                secretAccessKey: target.secretAccessKey.reveal(),
            },
            // The SDK's own retries would hold the lease longer; the caller
            // retries with backoff instead.
            maxAttempts: 1,
            requestHandler: {
                httpsAgent,
                httpAgent,
                requestTimeout: REQUEST_TIMEOUT_MS,
                connectionTimeout: CONNECTION_TIMEOUT_MS,
            },
        });
        try {
            for (const object of objects) {
                await client.send(
                    new PutObjectCommand({
                        Bucket: target.bucket,
                        Key: object.key,
                        Body: object.body,
                        ContentType: object.contentType,
                        CacheControl: object.cacheControl,
                    }),
                    { abortSignal: AbortSignal.timeout(OBJECT_DEADLINE_MS) },
                );
            }
        } finally {
            client.destroy();
            httpsAgent.destroy();
            httpAgent.destroy();
        }
    }
}
