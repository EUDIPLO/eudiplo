/** Where signed checkpoints go: outside the database, write-once. */
export interface CheckpointStore {
    /** Store a compact JWS under `key`; storing the same key again is harmless. */
    put(key: string, jws: string): Promise<void>;
}
