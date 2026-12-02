/**
 * Rules for pushing status list tokens to a tenant's publication target.
 * Pure: no I/O, no framework.
 */

/** The token formats a status list is published in. */
export type StatusListTokenFormat = "jwt" | "cwt";

/** Media types of the tokens (draft-ietf-oauth-status-list, section 14.7). */
export const STATUS_LIST_MEDIA_TYPES: Record<StatusListTokenFormat, string> = {
    jwt: "application/statuslist+jwt",
    cwt: "application/statuslist+cwt",
};

/**
 * Whether a list ID names the same object as URL path segment and as
 * object key: letters, digits, `.`, `_` and `-`, not `.` or `..`.
 */
export function isPublishableListId(listId: string): boolean {
    return /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,200}$/.test(listId);
}

/** The object key of one token of a list under a key prefix. */
export function statusListObjectKey(
    prefix: string,
    listId: string,
    format: StatusListTokenFormat,
): string {
    return `${prefix}${listId}.${format}`;
}

/**
 * The URIs a list gets when it is created while the target serves the
 * tokens publicly: one per format, since object storage ignores `Accept`.
 */
export function externalStatusListUris(
    publicBaseUrl: string,
    prefix: string,
    listId: string,
): { uri: string; cwtUri: string } {
    return {
        uri: `${publicBaseUrl}/${statusListObjectKey(prefix, listId, "jwt")}`,
        cwtUri: `${publicBaseUrl}/${statusListObjectKey(prefix, listId, "cwt")}`,
    };
}

/** First wait after a failed push. */
export const PUBLICATION_RETRY_BASE_MS = 30_000;
/** Longest wait between two attempts. */
export const PUBLICATION_RETRY_MAX_MS = 60 * 60_000;

/**
 * When to try again after the `attempts`-th failed push in a row:
 * exponential backoff from 30 seconds, capped at one hour, with up to 20 %
 * random jitter so that lists failing together do not retry together.
 */
export function publicationRetryAt(
    now: Date,
    attempts: number,
    random: () => number = Math.random,
): Date {
    const exponent = Math.max(0, Math.min(attempts - 1, 20));
    const base = Math.min(
        PUBLICATION_RETRY_BASE_MS * 2 ** exponent,
        PUBLICATION_RETRY_MAX_MS,
    );
    return new Date(now.getTime() + Math.round(base * (1 + 0.2 * random())));
}

/**
 * Whether a published list's tokens must be signed again: nobody fetches
 * them from EUDIPLO, which would sign them on demand, so they are renewed
 * once half their time to live is over, and the copy at the target never
 * expires while EUDIPLO runs.
 */
export function publishedTokensDue(
    expiresAt: Date | null | undefined,
    ttlSeconds: number,
    now: Date,
): boolean {
    if (!expiresAt) return true;
    return expiresAt.getTime() - now.getTime() <= (ttlSeconds * 1000) / 2;
}

/** `Cache-Control` for a pushed token: cacheable for its `ttl`. */
export function publishedTokenCacheControl(ttlSeconds: number): string {
    return `public, max-age=${Math.max(0, Math.floor(ttlSeconds))}`;
}

/** The longest failure reason kept on a list and in the register. */
const MAX_REASON_LENGTH = 500;

/** A push failure as stored: one line, bounded. */
export function publicationFailureReason(error: unknown): string {
    const text =
        error instanceof Error
            ? `${error.name === "Error" ? "" : `${error.name}: `}${error.message}`
            : String(error);
    const line = text.replaceAll(/\s+/g, " ").trim() || "unknown error";
    return line.length > MAX_REASON_LENGTH
        ? `${line.slice(0, MAX_REASON_LENGTH - 1)}…`
        : line;
}
