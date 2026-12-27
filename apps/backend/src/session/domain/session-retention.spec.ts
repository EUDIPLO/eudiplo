import { describe, expect, it } from "vitest";
import {
    SessionCleanupMode,
    type SessionRetentionSettings,
    settingsNeedingTenantAdmin,
    shortenedRetention,
} from "./session-retention.js";

const BASE: SessionRetentionSettings = {
    ttlSeconds: 3600,
    cleanupMode: SessionCleanupMode.Anonymize,
    evidenceRetentionSeconds: 7200,
    logRetentionSeconds: 600,
    keepIssuanceRecords: true,
};

describe("shortenedRetention", () => {
    it.each<
        [
            string,
            Partial<SessionRetentionSettings>,
            Partial<SessionRetentionSettings>,
            string[],
        ]
    >([
        ["nothing changed", {}, {}, []],
        ["a shorter TTL", {}, { ttlSeconds: 3599 }, ["ttlSeconds"]],
        ["a longer TTL", {}, { ttlSeconds: 3601 }, []],
        [
            "shorter evidence retention",
            {},
            { evidenceRetentionSeconds: 7199 },
            ["evidenceRetentionSeconds"],
        ],
        [
            "shorter log retention",
            {},
            { logRetentionSeconds: 599 },
            ["logRetentionSeconds"],
        ],
        [
            "any log retention instead of keeping logs with their session",
            { logRetentionSeconds: null },
            { logRetentionSeconds: 3153600000 },
            ["logRetentionSeconds"],
        ],
        [
            "logs kept with their session instead of for a period",
            {},
            { logRetentionSeconds: null },
            [],
        ],
        [
            "logs kept with their session before and after",
            { logRetentionSeconds: null },
            { logRetentionSeconds: null },
            [],
        ],
        [
            "deleting instead of anonymizing",
            {},
            { cleanupMode: SessionCleanupMode.Full },
            ["cleanupMode"],
        ],
        [
            "anonymizing instead of deleting",
            { cleanupMode: SessionCleanupMode.Full },
            { cleanupMode: SessionCleanupMode.Anonymize },
            [],
        ],
        [
            "deleting before and after",
            { cleanupMode: SessionCleanupMode.Full },
            { cleanupMode: SessionCleanupMode.Full },
            [],
        ],
        [
            "one longer and one shorter period",
            {},
            { ttlSeconds: 86400, evidenceRetentionSeconds: 60 },
            ["evidenceRetentionSeconds"],
        ],
    ])("%s", (_, before, after, expected) => {
        expect(
            shortenedRetention({ ...BASE, ...before }, { ...BASE, ...after }),
        ).toEqual(expected);
    });
});

describe("settingsNeedingTenantAdmin", () => {
    it.each<[string, boolean | null | undefined, boolean | undefined, boolean]>(
        [
            ["stored with the default's value", undefined, true, true],
            ["changed", true, false, true],
            ["removed", true, undefined, true],
            ["kept", true, true, false],
            ["still not set", undefined, undefined, false],
            ["null and not set, which are the same", null, undefined, false],
        ],
    )("keepIssuanceRecords %s", (_, stored, next, restricted) => {
        expect(
            settingsNeedingTenantAdmin({
                stored: { keepIssuanceRecords: stored },
                next: { keepIssuanceRecords: next },
                before: BASE,
                after: BASE,
            }),
        ).toEqual(restricted ? ["keepIssuanceRecords"] : []);
    });

    it("names shortened settings next to it, also for a reset", () => {
        expect(
            settingsNeedingTenantAdmin({
                stored: { keepIssuanceRecords: true },
                next: null,
                before: BASE,
                after: { ...BASE, ttlSeconds: 60 },
            }),
        ).toEqual(["ttlSeconds", "keepIssuanceRecords"]);
    });
});
