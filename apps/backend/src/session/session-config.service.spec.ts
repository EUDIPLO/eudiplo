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

        const allow = vi.fn();

        expect(
            (
                await service.applyChange(
                    "tenant",
                    {
                        logRetentionSeconds: null,
                        evidenceRetentionSeconds: 7200,
                    },
                    allow,
                )
            ).after,
        ).toEqual({
            ttlSeconds: 3600,
            evidenceRetentionSeconds: 7200,
            keepIssuanceRecords: false,
        });
        expect(
            (
                await service.applyChange(
                    "tenant",
                    { keepIssuanceRecords: null },
                    allow,
                )
            ).after,
        ).toEqual({ ttlSeconds: 3600, logRetentionSeconds: 600 });
        expect(update).toHaveBeenCalledTimes(2);
        expect(update).toHaveBeenLastCalledWith(
            { id: "tenant" },
            { sessionConfig: { ttlSeconds: 3600, logRetentionSeconds: 600 } },
        );
    });

    it("judges a change and stores it from one read, and stores nothing when it is refused", async () => {
        // What two requests could do otherwise: each passes on the stored
        // configuration, and the second is merged into what the first wrote.
        const findOneByOrFail = vi.fn(async () => ({
            sessionConfig: { evidenceRetentionSeconds: 31536000 },
        }));
        const update = vi.fn();
        const service = new SessionConfigService(
            { findOneByOrFail, update } as never,
            {
                defaultTtlSeconds: 3600,
                defaultCleanupMode: SessionCleanupMode.Full,
                defaultEvidenceRetentionSeconds: null,
                defaultLogRetentionSeconds: null,
                defaultKeepIssuanceRecords: true,
            },
        );
        const judged: unknown[] = [];

        const change = await service.applyChange(
            "tenant",
            { ttlSeconds: 63072000 },
            (seen) => judged.push(seen),
        );

        expect(findOneByOrFail).toHaveBeenCalledTimes(1);
        expect(judged).toEqual([change]);
        expect(update).toHaveBeenCalledWith(
            { id: "tenant" },
            { sessionConfig: change.after },
        );

        const refused = new Error("refused");
        await expect(
            service.applyChange("tenant", null, (seen) => {
                expect(seen).toMatchObject({
                    after: null,
                    removesSooner: ["evidenceRetentionSeconds"],
                });
                throw refused;
            }),
        ).rejects.toBe(refused);
        expect(update).toHaveBeenCalledTimes(1);
    });

    describe("the change an update or a reset makes", () => {
        const preview = (
            stored: object | null,
            config: Parameters<SessionConfigService["applyChange"]>[1],
        ) =>
            new SessionConfigService(
                {
                    findOneByOrFail: vi
                        .fn()
                        .mockResolvedValue({ sessionConfig: stored }),
                    update: vi.fn(),
                } as never,
                {
                    defaultTtlSeconds: 3600,
                    defaultCleanupMode: SessionCleanupMode.Full,
                    defaultEvidenceRetentionSeconds: null,
                    defaultLogRetentionSeconds: null,
                    defaultKeepIssuanceRecords: true,
                },
            ).applyChange("acme", config, () => undefined);

        it("applies the update to the stored configuration", async () => {
            expect(
                await preview(
                    { ttlSeconds: 7200, logRetentionSeconds: 600 },
                    { ttlSeconds: 14400, logRetentionSeconds: null },
                ),
            ).toEqual({
                before: { ttlSeconds: 7200, logRetentionSeconds: 600 },
                after: { ttlSeconds: 14400 },
                removesSooner: [],
            });
        });

        it("compares the settings in effect: evidence follows a shorter TTL", async () => {
            expect(
                (await preview(null, { ttlSeconds: 60 })).removesSooner,
            ).toEqual(["ttlSeconds", "evidenceRetentionSeconds"]);
        });

        it("counts a removed value with the default that replaces it", async () => {
            expect(
                (await preview({ ttlSeconds: 7200 }, { ttlSeconds: null }))
                    .removesSooner,
            ).toEqual(["ttlSeconds", "evidenceRetentionSeconds"]);
            expect(
                (await preview({ ttlSeconds: 600 }, { ttlSeconds: null }))
                    .removesSooner,
            ).toEqual([]);
        });

        it("treats a reset as an update that removes every stored value", async () => {
            expect(
                await preview(
                    {
                        cleanupMode: SessionCleanupMode.Anonymize,
                        evidenceRetentionSeconds: 31536000,
                    },
                    null,
                ),
            ).toEqual({
                before: {
                    cleanupMode: SessionCleanupMode.Anonymize,
                    evidenceRetentionSeconds: 31536000,
                },
                after: null,
                removesSooner: ["cleanupMode", "evidenceRetentionSeconds"],
            });
            expect((await preview(null, null)).removesSooner).toEqual([]);
        });
    });
});
