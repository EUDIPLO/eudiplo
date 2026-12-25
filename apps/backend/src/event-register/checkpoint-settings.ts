export const CHECKPOINT_SETTINGS = Symbol("CHECKPOINT_SETTINGS");

export interface CheckpointSettings {
    intervalMs: number;
    /** Prepended to every object key as is. */
    prefix: string;
    s3: {
        bucket: string;
        region: string;
        endpoint?: string;
        forcePathStyle: boolean;
        /** Unset: the AWS SDK's default credential chain. */
        credentials?: { accessKeyId: string; secretAccessKey: string };
    };
}
