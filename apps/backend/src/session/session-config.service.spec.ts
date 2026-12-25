import { describe, expect, it, vi } from "vitest";
import { SessionCleanupMode } from "./domain/session-retention.js";
import { SessionConfigService } from "./session-config.service.js";

describe("SessionConfigService", () => {
    it("uses typed global defaults without reading environment configuration", () => {
        const service = new SessionConfigService(
            { findOneByOrFail: vi.fn() } as never,
            {
                defaultTtlSeconds: 3600,
                defaultCleanupMode: SessionCleanupMode.Anonymize,
                defaultEvidenceRetentionSeconds: null,
                defaultLogRetentionSeconds: null,
                defaultKeepIssuanceRecords: true,
            },
        );

        expect(service.getDefaultTtlSeconds()).toBe(3600);
        expect(service.getDefaultCleanupMode()).toBe(
            SessionCleanupMode.Anonymize,
        );
    });

    it.each([
        [
            "the defaults without a tenant setting",
            undefined,
            {
                ttlSeconds: 3600,
                cleanupMode: SessionCleanupMode.Full,
                evidenceRetentionSeconds: 3600,
                logRetentionSeconds: 86400,
                keepIssuanceRecords: true,
            },
        ],
        [
            "the tenant setting over the defaults",
            {
                ttlSeconds: 7200,
                cleanupMode: SessionCleanupMode.Anonymize,
                evidenceRetentionSeconds: 31536000,
                logRetentionSeconds: 600,
                keepIssuanceRecords: false,
            },
            {
                ttlSeconds: 7200,
                cleanupMode: SessionCleanupMode.Anonymize,
                evidenceRetentionSeconds: 31536000,
                logRetentionSeconds: 600,
                keepIssuanceRecords: false,
            },
        ],
        [
            "the default for each field the tenant did not set, evidence following the TTL",
            { ttlSeconds: 7200, cleanupMode: SessionCleanupMode.Anonymize },
            {
                ttlSeconds: 7200,
                cleanupMode: SessionCleanupMode.Anonymize,
                evidenceRetentionSeconds: 7200,
                logRetentionSeconds: 86400,
                keepIssuanceRecords: true,
            },
        ],
    ])(
        "reports %s as effective retention",
        async (_, sessionConfig, effective) => {
            const service = new SessionConfigService(
                {
                    findOneBy: vi.fn(async () => ({ sessionConfig })),
                } as never,
                {
                    defaultTtlSeconds: 3600,
                    defaultCleanupMode: SessionCleanupMode.Full,
                    defaultEvidenceRetentionSeconds: null,
                    defaultLogRetentionSeconds: 86400,
                    defaultKeepIssuanceRecords: true,
                },
            );

            await expect(service.getEffectiveConfig("tenant")).resolves.toEqual(
                effective,
            );
        },
    );

    it("sets, keeps and resets each retention field on its own", async () => {
        const stored = {
            ttlSeconds: 3600,
            logRetentionSeconds: 600,
            keepIssuanceRecords: false,
        };
        const update = vi.fn();
        const service = new SessionConfigService(
            {
                findOneByOrFail: vi.fn(async () => ({ sessionConfig: stored })),
                update,
            } as never,
            {
                defaultTtlSeconds: 3600,
                defaultCleanupMode: SessionCleanupMode.Full,
                defaultEvidenceRetentionSeconds: null,
                defaultLogRetentionSeconds: null,
                defaultKeepIssuanceRecords: true,
            },
        );

        const change = await service.planUpdate("tenant", {
            logRetentionSeconds: null,
            evidenceRetentionSeconds: 7200,
        });
        expect(change.stored).toEqual(stored);
        expect(change.next).toEqual({
            ttlSeconds: 3600,
            evidenceRetentionSeconds: 7200,
            keepIssuanceRecords: false,
        });
        expect(
            (await service.planUpdate("tenant", { keepIssuanceRecords: null }))
                .next,
        ).toEqual({ ttlSeconds: 3600, logRetentionSeconds: 600 });
        // Planning stores nothing, applying stores what was planned.
        expect(update).not.toHaveBeenCalled();
        await service.applyChange("tenant", change);
        expect(update).toHaveBeenCalledExactlyOnceWith(
            { id: "tenant" },
            { sessionConfig: change.next },
        );
    });

    it("compares effective values: a removed override counts by its default", async () => {
        const service = new SessionConfigService(
            {
                findOneByOrFail: vi.fn(async () => ({
                    sessionConfig: { ttlSeconds: 604800 },
                })),
            } as never,
            {
                defaultTtlSeconds: 3600,
                defaultCleanupMode: SessionCleanupMode.Full,
                defaultEvidenceRetentionSeconds: null,
                defaultLogRetentionSeconds: null,
                defaultKeepIssuanceRecords: true,
            },
        );
        const kept = { ttlSeconds: 604800, evidenceRetentionSeconds: 604800 };
        const defaults = { ttlSeconds: 3600, evidenceRetentionSeconds: 3600 };

        for (const change of [
            await service.planUpdate("tenant", { ttlSeconds: null }),
            await service.planReset("tenant"),
        ]) {
            expect(change.before).toMatchObject(kept);
            expect(change.after).toMatchObject(defaults);
        }
        expect((await service.planReset("tenant")).next).toBeNull();
    });
});
