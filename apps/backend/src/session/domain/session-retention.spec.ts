import { describe, expect, it } from "vitest";
import {
    retentionShortenedBy,
    SessionCleanupMode,
    type SessionRetentionSettings,
} from "./session-retention.js";

const inEffect: SessionRetentionSettings = {
    ttlSeconds: 86400,
    cleanupMode: SessionCleanupMode.Anonymize,
    evidenceRetentionSeconds: 31536000,
    logRetentionSeconds: null,
    keepIssuanceRecords: true,
};

describe("retentionShortenedBy", () => {
    it.each<[string, Partial<SessionRetentionSettings>, string[]]>([
        ["a shorter TTL", { ttlSeconds: 60 }, ["ttlSeconds"]],
        [
            "a shorter evidence retention",
            { evidenceRetentionSeconds: 86400 },
            ["evidenceRetentionSeconds"],
        ],
        [
            "a log retention where logs were kept with their session",
            { logRetentionSeconds: 100 * 365 * 24 * 3600 },
            ["logRetentionSeconds"],
        ],
        [
            "deleting sessions instead of anonymizing them",
            { cleanupMode: SessionCleanupMode.Full },
            ["cleanupMode"],
        ],
        [
            "every setting at once, in a fixed order",
            {
                logRetentionSeconds: 60,
                evidenceRetentionSeconds: 60,
                cleanupMode: SessionCleanupMode.Full,
                ttlSeconds: 60,
            },
            [
                "ttlSeconds",
                "cleanupMode",
                "evidenceRetentionSeconds",
                "logRetentionSeconds",
            ],
        ],
    ])("names %s", (_name, change, settings) => {
        expect(
            retentionShortenedBy(inEffect, { ...inEffect, ...change }),
        ).toEqual(settings);
    });

    it.each<
        [string, SessionRetentionSettings, Partial<SessionRetentionSettings>]
    >([
        ["the same settings", inEffect, {}],
        [
            "longer periods",
            inEffect,
            { ttlSeconds: 172800, evidenceRetentionSeconds: 63072000 },
        ],
        [
            "anonymizing instead of deleting",
            { ...inEffect, cleanupMode: SessionCleanupMode.Full },
            { cleanupMode: SessionCleanupMode.Anonymize },
        ],
        [
            "keeping logs with their session again",
            { ...inEffect, logRetentionSeconds: 600 },
            { logRetentionSeconds: null },
        ],
        // Decided by its own rule: any change needs the administrator.
        [
            "not keeping issuance records",
            inEffect,
            { keepIssuanceRecords: false },
        ],
    ])("names nothing for %s", (_name, before, change) => {
        expect(retentionShortenedBy(before, { ...before, ...change })).toEqual(
            [],
        );
    });
});
