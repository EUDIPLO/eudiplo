import { describe, expect, test } from "vitest";
import {
    externalStatusListUris,
    PUBLICATION_RETRY_BASE_MS,
    PUBLICATION_RETRY_MAX_MS,
    publicationFailureReason,
    publicationRetryAt,
    publishedTokenCacheControl,
    publishedTokensDue,
    statusListObjectKey,
} from "./status-list-publication.js";

describe("status list publication rules", () => {
    test("keys and URIs name one object per format", () => {
        expect(statusListObjectKey("status-lists/", "abc", "jwt")).toBe(
            "status-lists/abc.jwt",
        );
        expect(
            externalStatusListUris("https://cdn.example", "sl/", "abc"),
        ).toEqual({
            uri: "https://cdn.example/sl/abc.jwt",
            cwtUri: "https://cdn.example/sl/abc.cwt",
        });
    });

    test("retries back off exponentially up to one hour", () => {
        const now = new Date(0);
        const noJitter = () => 0;
        expect(publicationRetryAt(now, 1, noJitter).getTime()).toBe(
            PUBLICATION_RETRY_BASE_MS,
        );
        expect(publicationRetryAt(now, 2, noJitter).getTime()).toBe(
            2 * PUBLICATION_RETRY_BASE_MS,
        );
        expect(publicationRetryAt(now, 50, noJitter).getTime()).toBe(
            PUBLICATION_RETRY_MAX_MS,
        );
        // Jitter adds at most a fifth.
        expect(publicationRetryAt(now, 1, () => 1).getTime()).toBe(
            1.2 * PUBLICATION_RETRY_BASE_MS,
        );
    });

    test("tokens are renewed once half their time to live is over", () => {
        const now = new Date("2026-01-01T00:00:00Z");
        const at = (seconds: number) =>
            new Date(now.getTime() + seconds * 1000);
        expect(publishedTokensDue(undefined, 3600, now)).toBe(true);
        expect(publishedTokensDue(at(3000), 3600, now)).toBe(false);
        expect(publishedTokensDue(at(1800), 3600, now)).toBe(true);
        expect(publishedTokensDue(at(-1), 3600, now)).toBe(true);
    });

    test("cache control follows the token's time to live", () => {
        expect(publishedTokenCacheControl(3600)).toBe("public, max-age=3600");
        expect(publishedTokenCacheControl(-5)).toBe("public, max-age=0");
        expect(publishedTokenCacheControl(12.7)).toBe("public, max-age=12");
    });

    test("failure reasons are one bounded line", () => {
        const error = new TypeError("bad\n  thing");
        expect(publicationFailureReason(error)).toBe("TypeError: bad thing");
        expect(publicationFailureReason(new Error("plain"))).toBe("plain");
        expect(publicationFailureReason("x".repeat(600))).toHaveLength(500);
    });
});
