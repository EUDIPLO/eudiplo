import type { StatusListPublication } from "../../../auth/tenant/schemas/status-list-publication.schema.js";
import type { SecretValue } from "../../../platform/secrets/domain/secret-value.js";

/** One object to write to a publication target. */
export interface StatusListObject {
    key: string;
    body: Uint8Array;
    contentType: string;
    cacheControl: string;
}

/** A publication target whose secret has been read. */
export type ResolvedStatusListPublication = Omit<
    StatusListPublication,
    "secretAccessKey"
> & { secretAccessKey: SecretValue };

/**
 * Writes status list tokens to one kind of publication target. Throws when
 * an object could not be written; the caller retries the whole push.
 */
export interface StatusListPublisher {
    readonly type: StatusListPublication["type"];
    publish(
        target: ResolvedStatusListPublication,
        objects: readonly StatusListObject[],
    ): Promise<void>;
}

/** The publishers by target type: a new kind of target adds one. */
export const STATUS_LIST_PUBLISHERS = Symbol("STATUS_LIST_PUBLISHERS");
