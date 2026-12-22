import { describe, expect, it, vi } from "vitest";
import { SessionNotFound } from "../../../../../session/application/session-errors.js";
import { SessionStatus } from "../../../../../session/domain/session-state.js";
import {
    presentedCredentials,
    updateRedeemableIssuance,
} from "./redeem-offer.js";

const store = (updated: boolean, current?: object) => ({
    updateIfUnconsumed: vi.fn().mockResolvedValue(updated),
    getForTenant: current
        ? vi
              .fn()
              .mockResolvedValue({ status: SessionStatus.Active, ...current })
        : vi.fn().mockRejectedValue(new SessionNotFound()),
});

describe("updateRedeemableIssuance", () => {
    const update = (sessions: ReturnType<typeof store>) =>
        updateRedeemableIssuance(
            sessions,
            "tenant-1",
            "offer-1",
            { consumed: true },
            "invalid_grant",
        );

    it("writes the update only through the conditional update", async () => {
        const sessions = store(true);
        await update(sessions);
        expect(sessions.updateIfUnconsumed).toHaveBeenCalledExactlyOnceWith(
            "tenant-1",
            "offer-1",
            { consumed: true },
        );
    });

    it.each([
        [{ consumed: true }, "The credential offer has already been used"],
        [
            { status: SessionStatus.Cancelled },
            "The credential offer is no longer valid",
        ],
        [undefined, "The credential offer is no longer valid"],
        // Changed back since: still nothing was written.
        [{}, "The credential offer is no longer valid"],
    ])("says why nothing was written for %j", async (current, description) => {
        await expect(update(store(false, current))).rejects.toMatchObject({
            code: "invalid_grant",
            description,
        });
    });

    it("propagates other failures", async () => {
        const sessions = store(false);
        const failure = new Error("database unavailable");
        sessions.getForTenant.mockRejectedValue(failure);
        await expect(update(sessions)).rejects.toBe(failure);
    });
});

describe("presentedCredentials", () => {
    const presented = (sessions: ReturnType<typeof store>) =>
        presentedCredentials(
            sessions,
            "tenant-1",
            "chained-1",
            "invalid_grant",
        );

    it("reads the verifier session of this authorization", async () => {
        const credentials = [{ id: "pid" }];
        const sessions = store(true, { credentials });
        await expect(presented(sessions)).resolves.toBe(credentials);
        expect(sessions.getForTenant).toHaveBeenCalledWith(
            "tenant-1",
            "chained-1",
        );
    });

    it("refuses the code once the verifier session is deleted", async () => {
        await expect(presented(store(true))).rejects.toMatchObject({
            code: "invalid_grant",
        });
    });

    it("gives none, not those of the offer, when the verifier stored none", async () => {
        await expect(presented(store(true, {}))).resolves.toEqual([]);
    });
});
