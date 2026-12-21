import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionCleanupMode } from "../domain/session-retention.js";
import type { SessionRepository } from "../ports/session.repository.js";
import type { SessionClaimsHolder } from "../ports/session-claims-holder.js";
import type { SessionRetentionPolicies } from "../ports/session-retention-policies.js";
import { CleanupSessions } from "./cleanup-sessions.js";

function setup() {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-02-01T12:00:00Z"));
    const sessions = {
        findExpiredSessionsForMaintenance: vi
            .fn<SessionRepository["findExpiredSessionsForMaintenance"]>()
            .mockResolvedValue([]),
        deleteSessionsCreatedBefore: vi
            .fn<SessionRepository["deleteSessionsCreatedBefore"]>()
            .mockResolvedValue(0),
        removeClaimsOfSessionsCreatedBefore: vi
            .fn<SessionRepository["removeClaimsOfSessionsCreatedBefore"]>()
            .mockResolvedValue(0),
        removeClaimsExpiredBefore: vi
            .fn<SessionRepository["removeClaimsExpiredBefore"]>()
            .mockResolvedValue(0),
        sessionsWithClaimsDue: vi
            .fn<SessionRepository["sessionsWithClaimsDue"]>()
            .mockImplementation(async (_tenant, _cutoff, ids) =>
                ids.filter((id) => id.startsWith("due-")),
            ),
        removeEvidenceOfSessionsCreatedBefore: vi
            .fn<SessionRepository["removeEvidenceOfSessionsCreatedBefore"]>()
            .mockResolvedValue(0),
        deleteSessionLogsBefore: vi
            .fn<SessionRepository["deleteSessionLogsBefore"]>()
            .mockResolvedValue(0),
        deleteOrphanedSessionsCreatedBefore: vi
            .fn<SessionRepository["deleteOrphanedSessionsCreatedBefore"]>()
            .mockResolvedValue(0),
    };
    const policies = {
        listForMaintenance: vi
            .fn<SessionRetentionPolicies["listForMaintenance"]>()
            .mockResolvedValue([]),
    };
    const changeState = { executeFrom: vi.fn().mockResolvedValue(true) };
    const holder = {
        heldSessionIds: vi
            .fn<SessionClaimsHolder["heldSessionIds"]>()
            .mockResolvedValue([]),
        removeForSessions: vi
            .fn<SessionClaimsHolder["removeForSessions"]>()
            .mockResolvedValue(0),
        removeWithoutSession: vi
            .fn<NonNullable<SessionClaimsHolder["removeWithoutSession"]>>()
            .mockResolvedValue(0),
    };
    const cleanup = new CleanupSessions(
        sessions,
        policies,
        changeState,
        {
            ttlSeconds: 3600,
            cleanupMode: SessionCleanupMode.Full,
            evidenceRetentionSeconds: null,
            logRetentionSeconds: null,
            keepIssuanceRecords: true,
        },
        { all: () => [holder] },
    );
    return { sessions, policies, changeState, holder, cleanup };
}

describe("CleanupSessions", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("expires overdue presentations and unredeemed issuance offers alike", async () => {
        const { sessions, changeState, cleanup } = setup();
        const presentation = {
            id: "presentation",
            tenantId: "tenant",
            requestId: "config",
        };
        const offer = { id: "offer", tenantId: "tenant", requestId: null };
        sessions.findExpiredSessionsForMaintenance.mockResolvedValue([
            presentation,
            offer,
        ]);
        changeState.executeFrom.mockResolvedValueOnce(true);
        // The second one completed after the selection: nothing to announce.
        changeState.executeFrom.mockResolvedValueOnce(false);
        await cleanup.execute();
        expect(changeState.executeFrom.mock.calls).toEqual([
            [presentation, ["active", "fetched"], "expired"],
            [offer, ["active", "fetched"], "expired"],
        ]);
    });

    it("finishes expiry state changes before fetching retention policies and deleting data", async () => {
        const { sessions, policies, changeState, cleanup } = setup();
        const session = {
            id: "expired",
            tenantId: "tenant",
            requestId: "presentation",
        };
        sessions.findExpiredSessionsForMaintenance.mockResolvedValue([session]);
        let finish!: () => void;
        changeState.executeFrom.mockReturnValue(
            new Promise<boolean>((resolve) => {
                finish = () => resolve(true);
            }),
        );
        const pending = cleanup.execute();
        await Promise.resolve();
        // Only still-open sessions expire; a finished one keeps its state.
        expect(changeState.executeFrom).toHaveBeenCalledWith(
            session,
            ["active", "fetched"],
            "expired",
        );
        expect(policies.listForMaintenance).not.toHaveBeenCalled();
        finish();
        await pending;
        expect(policies.listForMaintenance).toHaveBeenCalledOnce();
        expect(sessions.findExpiredSessionsForMaintenance).toHaveBeenCalledWith(
            new Date("2026-02-01T12:00:00Z"),
        );
    });

    it("inherits defaults per field, applies tenant overrides, then uses default TTL for orphans", async () => {
        const { sessions, policies, cleanup } = setup();
        policies.listForMaintenance.mockResolvedValue([
            { tenantId: "default" },
            {
                tenantId: "anonymize",
                ttlSeconds: 120,
                cleanupMode: SessionCleanupMode.Anonymize,
            },
            { tenantId: "ttl-only", ttlSeconds: 600 },
            {
                tenantId: "mode-only",
                cleanupMode: SessionCleanupMode.Anonymize,
            },
            { tenantId: "nulls", ttlSeconds: null, cleanupMode: null },
        ]);
        await cleanup.execute();
        const keep = { keepIssuanceRecords: true };
        expect(sessions.deleteSessionsCreatedBefore.mock.calls).toEqual([
            ["default", new Date("2026-02-01T11:00:00Z"), keep],
            ["ttl-only", new Date("2026-02-01T11:50:00Z"), keep],
            ["nulls", new Date("2026-02-01T11:00:00Z"), keep],
        ]);
        // Claims and evidence follow the TTL in both modes by default.
        const anonymized = [
            ["default", new Date("2026-02-01T11:00:00Z")],
            ["anonymize", new Date("2026-02-01T11:58:00Z")],
            ["ttl-only", new Date("2026-02-01T11:50:00Z")],
            ["mode-only", new Date("2026-02-01T11:00:00Z")],
            ["nulls", new Date("2026-02-01T11:00:00Z")],
        ];
        expect(sessions.removeClaimsOfSessionsCreatedBefore.mock.calls).toEqual(
            anonymized,
        );
        expect(
            sessions.removeEvidenceOfSessionsCreatedBefore.mock.calls,
        ).toEqual(anonymized);
        expect(sessions.deleteSessionLogsBefore).not.toHaveBeenCalled();
        expect(
            sessions.deleteOrphanedSessionsCreatedBefore,
        ).toHaveBeenCalledWith(
            ["default", "anonymize", "ttl-only", "mode-only", "nulls"],
            new Date("2026-02-01T11:00:00Z"),
        );
    });

    it("skips all retention deletes when no tenants exist, but still checks expiry", async () => {
        const { sessions, cleanup } = setup();
        await cleanup.execute();
        expect(
            sessions.findExpiredSessionsForMaintenance,
        ).toHaveBeenCalledOnce();
        expect(sessions.deleteSessionsCreatedBefore).not.toHaveBeenCalled();
        expect(
            sessions.removeClaimsOfSessionsCreatedBefore,
        ).not.toHaveBeenCalled();
        expect(
            sessions.deleteOrphanedSessionsCreatedBefore,
        ).not.toHaveBeenCalled();
    });

    it("removes claims whose session set an earlier end, also without tenants", async () => {
        const { sessions, cleanup } = setup();
        await cleanup.execute();
        expect(sessions.removeClaimsExpiredBefore).toHaveBeenCalledWith(
            new Date("2026-02-01T12:00:00Z"),
        );
        await cleanup.removeExpiredClaims();
        expect(sessions.removeClaimsExpiredBefore).toHaveBeenCalledTimes(2);
        expect(
            sessions.findExpiredSessionsForMaintenance,
        ).toHaveBeenCalledOnce();
    });

    it("reloads tenant overrides on every run", async () => {
        const { sessions, policies, cleanup } = setup();
        policies.listForMaintenance
            .mockResolvedValueOnce([{ tenantId: "a" }])
            .mockResolvedValueOnce([
                { tenantId: "a", cleanupMode: SessionCleanupMode.Anonymize },
            ]);
        await cleanup.execute();
        await cleanup.execute();
        expect(sessions.deleteSessionsCreatedBefore).toHaveBeenCalledOnce();
        expect(
            sessions.removeClaimsOfSessionsCreatedBefore,
        ).toHaveBeenCalledTimes(2);
    });

    it("does not proceed to retention if an expiry state change fails", async () => {
        const { sessions, policies, changeState, cleanup } = setup();
        const error = new Error("write failed");
        sessions.findExpiredSessionsForMaintenance.mockResolvedValue([
            { id: "id", tenantId: "a" },
        ]);
        changeState.executeFrom.mockRejectedValue(error);
        await expect(cleanup.execute()).rejects.toBe(error);
        expect(policies.listForMaintenance).not.toHaveBeenCalled();
        expect(sessions.deleteSessionsCreatedBefore).not.toHaveBeenCalled();
        expect(
            sessions.removeClaimsOfSessionsCreatedBefore,
        ).not.toHaveBeenCalled();
        expect(
            sessions.removeEvidenceOfSessionsCreatedBefore,
        ).not.toHaveBeenCalled();
        expect(sessions.deleteSessionLogsBefore).not.toHaveBeenCalled();
        expect(
            sessions.deleteOrphanedSessionsCreatedBefore,
        ).not.toHaveBeenCalled();
    });

    it("stops after a tenant cleanup failure without deleting orphaned sessions", async () => {
        const { sessions, policies, cleanup } = setup();
        policies.listForMaintenance.mockResolvedValue([
            { tenantId: "a" },
            { tenantId: "b" },
        ]);
        const error = new Error("delete failed");
        sessions.deleteSessionsCreatedBefore.mockRejectedValue(error);
        await expect(cleanup.execute()).rejects.toBe(error);
        expect(sessions.deleteSessionsCreatedBefore).toHaveBeenCalledOnce();
        expect(
            sessions.deleteOrphanedSessionsCreatedBefore,
        ).not.toHaveBeenCalled();
    });

    it("keeps evidence longer than claims and deletes in full mode only once both are due", async () => {
        const { sessions, policies, cleanup } = setup();
        policies.listForMaintenance.mockResolvedValue([
            {
                tenantId: "evidence",
                ttlSeconds: 600,
                evidenceRetentionSeconds: 7200,
                logRetentionSeconds: 1800,
                keepIssuanceRecords: false,
            },
            {
                tenantId: "short-evidence",
                ttlSeconds: 7200,
                evidenceRetentionSeconds: 600,
            },
        ]);
        await cleanup.execute();
        expect(sessions.deleteSessionsCreatedBefore.mock.calls).toEqual([
            [
                "evidence",
                new Date("2026-02-01T10:00:00Z"),
                { keepIssuanceRecords: false },
            ],
            [
                "short-evidence",
                new Date("2026-02-01T10:00:00Z"),
                { keepIssuanceRecords: true },
            ],
        ]);
        expect(sessions.removeClaimsOfSessionsCreatedBefore.mock.calls).toEqual(
            [
                ["evidence", new Date("2026-02-01T11:50:00Z")],
                ["short-evidence", new Date("2026-02-01T10:00:00Z")],
            ],
        );
        expect(
            sessions.removeEvidenceOfSessionsCreatedBefore.mock.calls,
        ).toEqual([
            ["evidence", new Date("2026-02-01T10:00:00Z")],
            ["short-evidence", new Date("2026-02-01T11:50:00Z")],
        ]);
        expect(sessions.deleteSessionLogsBefore.mock.calls).toEqual([
            ["evidence", new Date("2026-02-01T11:30:00Z")],
        ]);
    });

    it("removes data held beside the claims of due sessions, page by page", async () => {
        const { sessions, policies, holder, cleanup } = setup();
        policies.listForMaintenance.mockResolvedValue([{ tenantId: "tenant" }]);
        const first = Array.from({ length: 500 }, (_, i) => `due-${i}`);
        const second = ["due-500", "kept"];
        holder.heldSessionIds
            .mockResolvedValueOnce(first)
            .mockResolvedValueOnce(second);
        const cutoff = new Date("2026-02-01T11:00:00Z");

        await cleanup.execute();

        // A full page asks for the next one after its last ID; a short page ends.
        expect(holder.heldSessionIds.mock.calls).toEqual([
            ["tenant", cutoff, { after: undefined, limit: 500 }],
            ["tenant", cutoff, { after: "due-499", limit: 500 }],
        ]);
        expect(sessions.sessionsWithClaimsDue.mock.calls).toEqual([
            ["tenant", cutoff, first],
            ["tenant", cutoff, second],
        ]);
        expect(holder.removeForSessions.mock.calls).toEqual([
            ["tenant", first],
            ["tenant", ["due-500"]],
        ]);
    });

    it("removes data held for no existing session once it is past the claim retention", async () => {
        const { policies, holder, cleanup } = setup();
        policies.listForMaintenance.mockResolvedValue([{ tenantId: "tenant" }]);

        await cleanup.execute();

        expect(holder.removeWithoutSession).toHaveBeenCalledWith(
            "tenant",
            new Date("2026-02-01T11:00:00Z"),
        );
    });

    it("removes held data before it deletes sessions, so that holders still find their session", async () => {
        const { sessions, policies, holder, cleanup } = setup();
        policies.listForMaintenance.mockResolvedValue([{ tenantId: "tenant" }]);
        holder.heldSessionIds.mockResolvedValueOnce(["due"]);
        sessions.sessionsWithClaimsDue.mockResolvedValueOnce(["due"]);

        await cleanup.execute();

        expect(holder.removeForSessions).toHaveBeenCalledWith("tenant", [
            "due",
        ]);
        expect(
            holder.removeForSessions.mock.invocationCallOrder[0],
        ).toBeLessThan(
            sessions.deleteSessionsCreatedBefore.mock.invocationCallOrder[0],
        );
    });

    it("works with holders that keep no data without a session", async () => {
        const { sessions, policies, holder } = setup();
        policies.listForMaintenance.mockResolvedValue([{ tenantId: "tenant" }]);
        holder.heldSessionIds.mockResolvedValueOnce(["due"]);
        sessions.sessionsWithClaimsDue.mockResolvedValueOnce(["due"]);
        const { removeWithoutSession: _, ...withoutOptional } = holder;
        const cleanup = new CleanupSessions(
            sessions,
            policies,
            { executeFrom: vi.fn().mockResolvedValue(true) },
            {
                ttlSeconds: 3600,
                cleanupMode: SessionCleanupMode.Full,
                evidenceRetentionSeconds: null,
                logRetentionSeconds: null,
                keepIssuanceRecords: true,
            },
            { all: () => [withoutOptional] },
        );

        await cleanup.execute();

        expect(holder.removeForSessions).toHaveBeenCalledWith("tenant", [
            "due",
        ]);
    });
});
