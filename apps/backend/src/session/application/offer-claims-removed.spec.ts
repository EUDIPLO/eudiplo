import { describe, expect, it, vi } from "vitest";
import type { SessionData } from "../domain/session-data.js";
import type { SessionRepository } from "../ports/session.repository.js";
import { OfferClaimsRemoved } from "./offer-claims-removed.js";

const NOW = new Date("2026-06-01T12:00:00Z").getTime();

function setup(session: Partial<SessionData> | null, due: boolean) {
    const sessions = {
        findForTenant: vi
            .fn<SessionRepository["findForTenant"]>()
            .mockResolvedValue(session as SessionData | null),
        sessionsWithClaimsDue: vi
            .fn<SessionRepository["sessionsWithClaimsDue"]>()
            .mockImplementation(async (_tenant, _cutoff, ids) =>
                due ? [...ids] : [],
            ),
    };
    const retention = {
        getEffectiveConfig: vi.fn().mockResolvedValue({ ttlSeconds: 1800 }),
    };
    return {
        sessions,
        removed: new OfferClaimsRemoved(sessions, retention, () => NOW),
    };
}

const offerSession = {
    id: "session-1",
    tenantId: "tenant-1",
    credentialPayload: {
        response_type: "uri",
        flow: "authorization_code",
        credentialConfigurationIds: ["pid"],
    },
} as Partial<SessionData>;

describe("OfferClaimsRemoved", () => {
    it("keeps the claims of a session within the claim retention", async () => {
        const { removed, sessions } = setup(offerSession, false);

        await expect(removed.execute("tenant-1", "session-1")).resolves.toBe(
            false,
        );
        expect(sessions.findForTenant).toHaveBeenCalledWith(
            "tenant-1",
            "session-1",
            "issuance",
        );
        // The cutoff of the retention job: now minus the claim retention.
        expect(sessions.sessionsWithClaimsDue).toHaveBeenCalledWith(
            "tenant-1",
            new Date(NOW - 1800 * 1000),
            ["session-1"],
        );
    });

    it("reports claims that are due, before the retention job removes them", async () => {
        const { removed } = setup(offerSession, true);

        await expect(removed.execute("tenant-1", "session-1")).resolves.toBe(
            true,
        );
    });

    it("reports claims retention already removed, whatever the retention says now", async () => {
        const { removed, sessions } = setup(
            { ...offerSession, credentialPayload: undefined },
            false,
        );

        await expect(removed.execute("tenant-1", "session-1")).resolves.toBe(
            true,
        );
        expect(sessions.sessionsWithClaimsDue).not.toHaveBeenCalled();
    });

    it("reports nothing for a session the tenant does not have", async () => {
        const { removed, sessions } = setup(null, true);

        await expect(removed.execute("tenant-1", "unknown")).resolves.toBe(
            false,
        );
        expect(sessions.sessionsWithClaimsDue).not.toHaveBeenCalled();
    });
});
