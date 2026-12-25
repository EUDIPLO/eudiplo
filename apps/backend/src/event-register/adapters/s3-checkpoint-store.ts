import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { CheckpointSettings } from "../checkpoint-settings.js";
import type { CheckpointStore } from "../ports/checkpoint-store.js";

/** Time for one checkpoint, the SDK's retries included. */
const PUT_DEADLINE_MS = 30_000;

/**
 * Stores checkpoints in an S3-compatible bucket. Write-once protection is up
 * to the bucket (versioning with Object Lock); no retention is sent, so the
 * backend's credentials need `s3:PutObject` only.
 */
export class S3CheckpointStore implements CheckpointStore {
    private readonly client: S3Client;

    constructor(
        private readonly settings: CheckpointSettings["s3"],
        private readonly deadlineMs = PUT_DEADLINE_MS,
    ) {
        this.client = new S3Client({
            region: settings.region,
            endpoint: settings.endpoint,
            forcePathStyle: settings.forcePathStyle,
            ...(settings.credentials
                ? { credentials: settings.credentials }
                : {}),
        });
    }

    async put(key: string, jws: string): Promise<void> {
        await this.client.send(
            new PutObjectCommand({
                Bucket: this.settings.bucket,
                Key: key,
                Body: jws,
                ContentType: "application/jose",
            }),
            { abortSignal: AbortSignal.timeout(this.deadlineMs) },
        );
    }
}
