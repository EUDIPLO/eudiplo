import { describe, expect, it, vi } from "vitest";
import { SessionNotFound } from "../../../../../session/application/session-errors.js";
import type { SessionData } from "../../../../../session/domain/session-data.js";
import {
    NoSealedRefreshGrant,
    RevokeRefreshGrant,
} from "./revoke-refresh-grant.js";

function helper(session: Partial<SessionData> | undefined) {
    const sessions = {
        getForTenant: vi.fn(async () => {
            if (!session) throw new SessionNotFound();
            return session as SessionData;
        }),
    };
    const grants = { delete: vi.fn(async () => true) };
    const chainedSessions = { revokeRefreshToken: vi.fn(async () => false) };
    return {
        sessions,
        grants,
        chainedSessions,
        revoke: new RevokeRefreshGrant(sessions, grants, chainedSessions),
    };
}

describe("RevokeRefreshGrant", () => {
    it("stops the grant on every kind of authorization server", async () => {
        const { revoke, sessions, grants, chainedSessions } = helper({
            id: "s-1",
            refreshGrantId: "grant-1",
        });
        const limits = { issuance: ["pid"] };

        await expect(
            revoke.execute({ tenantId: "t-1", sessionId: "s-1", limits }),
        ).resolves.toBe("grant-1");

        // Only issuance sessions within the client's limits.
        expect(sessions.getForTenant).toHaveBeenCalledWith(
            "t-1",
            "s-1",
            "issuance",
            limits,
        );
        expect(grants.delete).toHaveBeenCalledWith("t-1", "grant-1");
        expect(chainedSessions.revokeRefreshToken).toHaveBeenCalledWith(
            "t-1",
            "grant-1",
        );
    });

    it("reports a grant that was stopped already", async () => {
        const { revoke, grants } = helper({
            id: "s-1",
            refreshGrantId: "grant-1",
        });
        grants.delete.mockResolvedValue(false);

        await expect(
            revoke.execute({ tenantId: "t-1", sessionId: "s-1" }),
        ).resolves.toBeUndefined();
    });

    it("refuses a session that belongs to no sealed grant", async () => {
        const { revoke, grants } = helper({ id: "s-1" });

        await expect(
            revoke.execute({ tenantId: "t-1", sessionId: "s-1" }),
        ).rejects.toBeInstanceOf(NoSealedRefreshGrant);
        expect(grants.delete).not.toHaveBeenCalled();
    });

    it("passes on a missing session", async () => {
        const { revoke } = helper(undefined);

        await expect(
            revoke.execute({ tenantId: "t-1", sessionId: "s-1" }),
        ).rejects.toBeInstanceOf(SessionNotFound);
    });
});
